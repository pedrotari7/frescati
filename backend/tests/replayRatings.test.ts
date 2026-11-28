import { main as replayRatings } from '../scripts/replayRatings';
import { UsageError } from '../scripts/lib/script';
import type { ScriptContext } from '../scripts/lib/script';
import * as finalise from '../src/lib/finalise';
import {
	clearFirestore,
	getDb,
	readGame,
	readRatingLedger,
	readTeams,
	readUser,
	writeGame,
	writeMatch,
	writeResponse,
	writeSeason,
	writeTeams,
	writeUser,
} from './helpers';
import type { Mock } from 'vitest';

/**
 * The only way to say "re-rate everything" from outside a trigger.
 *
 * Worth its own suite for a reason none of the other scripts have: this one is
 * run once, against the real ladder, after the formula it replays under has
 * already changed. There is no second run to notice a mistake with, a wrong
 * window or a rewind that didn't happen leaves every rating in the group wrong
 * and nothing to compare against, because the code that produced the old
 * numbers is gone by then.
 *
 * So these check the two things a caller has to be able to trust: that it hands
 * the work to `requestRatingReplay` and the ratings actually move, and that
 * `--dry-run` genuinely reads. The replay itself is covered in
 * `finaliseTournament.test.ts`. What is new here is who starts it and from when.
 */

const SEASON_ID = 'season-1';
const TEAM_A = ['p1', 'p2', 'p3', 'p4'];
const TEAM_B = ['p5', 'p6', 'p7', 'p8'];
const EVERYBODY = [...TEAM_A, ...TEAM_B];

const context = ({ args = [] as string[], dryRun = false, flags = [] as string[] } = {}): ScriptContext => ({
	db: getDb(),
	projectId: 'demo-frescati',
	dryRun,
	args,
	flags: new Set(flags),
});

const output = (): string => (console.log as Mock).mock.calls.map(call => call.map(String).join(' ')).join('\n');

const rating = (elo: number) => ({ elo, games: 10, updatedAt: '2026-08-01T00:00:00.000Z' });

/**
 * A confirmed game, and the ledger entry it left behind, with an `after` that
 * the current formula disagrees with, which is exactly the situation a retune
 * creates. Everyone starts the game level, so a replay owes team A the same
 * movement either way and only the size of it is in question.
 */
const ratedGame = async (gameId: string, kickoff: string, paid: number) => {
	await writeGame(SEASON_ID, gameId, {
		kickoff,
		status: 'played',
		resultFinalisedAt: kickoff,
	});
	await writeTeams(SEASON_ID, gameId, [TEAM_A, TEAM_B]);
	await writeMatch(SEASON_ID, gameId, { order: 0, teamA: 0, teamB: 1, scoreA: 2, scoreB: 1 });

	await getDb()
		.doc(`ratingLedger/${gameId}`)
		.set({
			seasonId: SEASON_ID,
			gameId,
			kickoff,
			kickoffMillis: Date.parse(kickoff),
			finalisedAt: kickoff,
			before: Object.fromEntries(EVERYBODY.map(uid => [uid, rating(1000)])),
			after: Object.fromEntries(
				EVERYBODY.map(uid => [uid, rating(1000 + (TEAM_A.includes(uid) ? paid : -paid))])
			),
			positions: Object.fromEntries(EVERYBODY.map(uid => [uid, TEAM_A.includes(uid) ? 0 : 1])),
		});

	// The ladder as that entry left it, which is what the rewind has to undo.
	for (const uid of EVERYBODY) {
		await writeUser(uid, { rating: rating(1000 + (TEAM_A.includes(uid) ? paid : -paid)) });
	}
};

/**
 * What the current formula pays a settled winner of a level two-team game, the
 * 2-1 above, so a scoreline the rate reads as four fifths rather than a whole
 * win. `0.8 x (0.8 - 0.5) + 0.2 x 0.5`, at K = 20.
 */
const NOW_PAYS = 6.8;

/** What the old one paid, still sitting in the ledger. */
const USED_TO_PAY = 25;

beforeEach(async () => {
	await clearFirestore();
	await writeSeason(SEASON_ID, { memberUids: EVERYBODY });
});

describe('replay-ratings', () => {
	it('says so and stops when nothing has been rated yet', async () => {
		await replayRatings(context());

		expect(output()).toContain('0 rated games to replay');
		expect(output()).toContain('Nothing to do');
	});

	it('re-rates the whole ledger under the formula the code ships today', async () => {
		await ratedGame('game-1', '2026-09-01T17:00:00.000Z', USED_TO_PAY);

		await replayRatings(context());

		expect((await readUser('p1'))?.rating?.elo).toBe(1000 + NOW_PAYS);
		expect((await readUser('p5'))?.rating?.elo).toBe(1000 - NOW_PAYS);
		expect((await readRatingLedger('game-1'))?.after['p1'].elo).toBe(1000 + NOW_PAYS);
		expect(output()).toContain('1 game re-rated');
	});

	it('names the window and the people it touches before touching them', async () => {
		await ratedGame('game-1', '2026-09-01T17:00:00.000Z', USED_TO_PAY);
		await ratedGame('game-2', '2026-09-08T17:00:00.000Z', USED_TO_PAY);

		await replayRatings(context());

		expect(output()).toContain('2 rated games to replay: the whole ledger');
		expect(output()).toContain('2026-09-01 to 2026-09-08');
		expect(output()).toContain('8 players');
	});

	it('leaves everything exactly as it was on a dry run', async () => {
		await ratedGame('game-1', '2026-09-01T17:00:00.000Z', USED_TO_PAY);

		await replayRatings(context({ dryRun: true }));

		expect((await readUser('p1'))?.rating?.elo).toBe(1000 + USED_TO_PAY);
		expect((await readRatingLedger('game-1'))?.after['p1'].elo).toBe(1000 + USED_TO_PAY);
		expect(output()).toContain('Dry run, nothing written');
	});

	// The narrower call the script also has to support, a formula change wants
	// the whole ledger, but a scoreline corrected by hand in the database wants
	// everything from that game onwards and nothing before it.
	it('replays from a date, leaving the games before it alone', async () => {
		await ratedGame('game-1', '2026-09-01T17:00:00.000Z', USED_TO_PAY);
		await ratedGame('game-2', '2026-09-08T17:00:00.000Z', USED_TO_PAY);

		await replayRatings(context({ args: ['2026-09-05'] }));

		// The window it was asked for, then the games actually in it.
		expect(output()).toContain('1 rated game to replay: from 2026-09-05');
		expect(output()).toContain('2026-09-08 to 2026-09-08');
		expect((await readRatingLedger('game-1'))?.after['p1'].elo).toBe(1000 + USED_TO_PAY);
		expect((await readRatingLedger('game-2'))?.after['p1'].elo).toBe(1000 + NOW_PAYS);
	});

	it('refuses a date it cannot read rather than replaying the whole ledger', async () => {
		await expect(replayRatings(context({ args: ['last tuesday'] }))).rejects.toThrow('Not a date');
		await expect(replayRatings(context({ args: ['2026-09-01', '2026-09-08'] }))).rejects.toThrow(
			'One date at most'
		);
	});

	describe('--from-scratch', () => {
		const FROM_SCRATCH = ['--from-scratch'];
		const DAY = 24 * 60 * 60 * 1000;

		/** A game still to be played, eight players in, and a lineup that is a generation behind the game. */
		const upcomingGame = async (gameId: string, overrides: Record<string, unknown> = {}, lineup = {}) => {
			const kickoff = new Date(Date.now() + 3 * DAY).toISOString();

			await writeGame(SEASON_ID, gameId, { kickoff, teamsGeneration: 5, ...overrides });
			await writeTeams(SEASON_ID, gameId, [TEAM_A, TEAM_B], { generation: 5, ...lineup });

			for (const uid of EVERYBODY) await writeResponse(SEASON_ID, gameId, uid);
		};

		it('resets from scratch when asked', async () => {
			await ratedGame('game-1', '2026-09-01T17:00:00.000Z', USED_TO_PAY);
			await getDb()
				.doc('ratingLedger/game-1')
				.update({ 'before.p1': rating(1200) });
			await writeUser('p9', { rating: rating(1300) });

			await replayRatings(context({ flags: FROM_SCRATCH }));

			// Nobody carries the 1200 in, and a first game moves a player twice as far.
			expect((await readUser('p1'))?.rating?.elo).toBe(1000 + 2 * NOW_PAYS);
			expect((await readUser('p5'))?.rating?.elo).toBe(1000 - 2 * NOW_PAYS);
			expect(await readUser('p9')).not.toHaveProperty('rating');
			expect(output()).toContain('1 game re-rated');
		});

		it('refuses a date with --from-scratch', async () => {
			await expect(replayRatings(context({ args: ['2026-09-01'], flags: FROM_SCRATCH }))).rejects.toBeInstanceOf(
				UsageError
			);
		});

		// A typo here used to run a plain replay, which keeps every rating the reset was meant to clear.
		it('refuses a flag it does not know, naming it, and writes nothing', async () => {
			await ratedGame('game-1', '2026-09-01T17:00:00.000Z', USED_TO_PAY);
			const before = await readRatingLedger('game-1');

			const run = replayRatings(context({ flags: ['--fromscratch'] }));

			await expect(run).rejects.toBeInstanceOf(UsageError);
			await expect(run).rejects.toThrow('--fromscratch');
			expect(await readRatingLedger('game-1')).toEqual(before);
		});

		it('writes nothing on a dry run', async () => {
			await ratedGame('game-1', '2026-09-01T17:00:00.000Z', USED_TO_PAY);
			await upcomingGame('game-2');

			await replayRatings(context({ dryRun: true, flags: FROM_SCRATCH }));

			expect((await readUser('p1'))?.rating?.elo).toBe(1000 + USED_TO_PAY);
			expect((await readGame(SEASON_ID, 'game-2'))?.teamsGeneration).toBe(5);
			expect(output()).toContain('and clears every stored rating first');
			expect(output()).toContain('Dry run, nothing written');
		});

		it('re-picks an upcoming lineup, and leaves a confirmed or hand-edited one alone', async () => {
			await ratedGame('game-1', '2026-09-01T17:00:00.000Z', USED_TO_PAY);
			await upcomingGame('upcoming');
			await upcomingGame('edited', {}, { edited: true });
			await upcomingGame('confirmed', { resultFinalisedAt: '2026-08-01T00:00:00.000Z' });

			await replayRatings(context({ flags: FROM_SCRATCH }));

			expect((await readTeams(SEASON_ID, 'upcoming'))?.generation).toBe(6);
			expect((await readTeams(SEASON_ID, 'edited'))?.generation).toBe(5);
			expect((await readTeams(SEASON_ID, 'confirmed'))?.generation).toBe(5);
			expect((await readGame(SEASON_ID, 'confirmed'))?.teamsGeneration).toBe(5);
			expect(output()).toContain('2 upcoming games re-picked');
		});

		it('skips a cancelled game and one already played', async () => {
			await upcomingGame('cancelled', { status: 'cancelled' });
			await upcomingGame('past', { kickoff: '2026-01-01T17:00:00.000Z' });

			await replayRatings(context({ flags: FROM_SCRATCH }));

			expect((await readGame(SEASON_ID, 'cancelled'))?.teamsGeneration).toBe(5);
			expect((await readGame(SEASON_ID, 'past'))?.teamsGeneration).toBe(5);
		});

		it('says to run it again when the reset stops partway, and rethrows', async () => {
			const failure = new Error('lease lost');
			vi.spyOn(finalise, 'resetRatingsFromScratch').mockRejectedValueOnce(failure);
			const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

			await expect(replayRatings(context({ flags: FROM_SCRATCH }))).rejects.toBe(failure);

			expect(errors.mock.calls.flat().join('\n')).toContain(
				'The reset stopped partway. Run replay-ratings --from-scratch again; a plain replay will not repair it.'
			);
		});

		it('says the ladder is busy when the lock never came free', async () => {
			vi.spyOn(finalise, 'resetRatingsFromScratch').mockResolvedValueOnce(null);

			await replayRatings(context({ flags: FROM_SCRATCH }));

			expect(output()).toContain('The ladder is busy, try again in a minute.');
		});
	});
});
