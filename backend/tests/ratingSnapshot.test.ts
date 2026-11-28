import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Timestamp } from 'firebase-admin/firestore';
import { main as backupRatings } from '../scripts/backupRatings';
import { main as restoreRatings } from '../scripts/restoreRatings';
import { readRatingSnapshot } from '../scripts/lib/ratingSnapshot';
import type { RatingSnapshot } from '../scripts/lib/ratingSnapshot';
import { UsageError } from '../scripts/lib/script';
import type { ScriptContext } from '../scripts/lib/script';
import * as finalise from '../src/lib/finalise';
import * as ladderLock from '../src/lib/ladderLock';
import { clearFirestore, getDb, readGame, writeGame, writeMatch, writeSeason, writeTeams, writeUser } from './helpers';
import type { Mock } from 'vitest';

/**
 * The undo for the reset to 50.
 *
 * `replay-ratings --from-scratch` throws away every rating the group has and
 * builds new ones, and nothing in the app can get the old ones back. These
 * check that the snapshot taken first really is a way back: that a restore
 * lands on the same data the backup read, removes what arrived since, and
 * refuses to quietly undo a game somebody confirmed after the backup.
 */

const PROJECT_ID = 'demo-frescati';
const SEASON_ID = 'season-1';
const TEAM_A = ['p1', 'p2', 'p3', 'p4'];
const TEAM_B = ['p5', 'p6', 'p7', 'p8'];
const EVERYBODY = [...TEAM_A, ...TEAM_B];

const context = ({ args = [] as string[], dryRun = false, flags = [] as string[] } = {}): ScriptContext => ({
	db: getDb(),
	projectId: PROJECT_ID,
	dryRun,
	args,
	flags: new Set(flags),
});

const output = (): string => (console.log as Mock).mock.calls.map(call => call.map(String).join(' ')).join('\n');

const rating = (elo: number, games = 10) => ({ elo, games, updatedAt: '2026-08-01T00:00:00.000Z' });

/**
 * A confirmed game as the app leaves one: the game marked played, its lineup,
 * a scoreline unless `scored` is false, the result and the ledger entry, with
 * ratings the current formula would not have produced, so a reset moves them.
 */
const ratedGame = async (gameId: string, kickoff: string, { scored = true, finalisedAt = kickoff } = {}) => {
	await writeGame(SEASON_ID, gameId, { kickoff, status: 'played', resultFinalisedAt: finalisedAt });
	await writeTeams(SEASON_ID, gameId, [TEAM_A, TEAM_B]);

	if (scored) await writeMatch(SEASON_ID, gameId, { order: 0, teamA: 0, teamB: 1, scoreA: 2, scoreB: 1 });

	await getDb()
		.doc(`seasons/${SEASON_ID}/games/${gameId}/tournament/result`)
		.set({ standings: [], changes: [], finalisedAt, finalisedBy: 'p1' });

	await getDb()
		.doc(`ratingLedger/${gameId}`)
		.set({
			seasonId: SEASON_ID,
			gameId,
			kickoff,
			kickoffMillis: Date.parse(kickoff),
			finalisedAt,
			before: Object.fromEntries(EVERYBODY.map(uid => [uid, uid === 'p8' ? null : rating(1100)])),
			after: Object.fromEntries(EVERYBODY.map(uid => [uid, rating(TEAM_A.includes(uid) ? 1125 : 1075)])),
			positions: Object.fromEntries(EVERYBODY.map(uid => [uid, TEAM_A.includes(uid) ? 0 : 1])),
			seedElo: 1000,
		});
};

/** The ladder before the reset: earned ratings, a starting one, and somebody with none. */
const seedLadder = async () => {
	await ratedGame('game-1', '2026-09-01T17:00:00.000Z');
	// No scoreline, so the reset un-confirms it, which is the case a restore
	// has to put back on the game document as well as in the ledger.
	await ratedGame('game-2', '2026-09-08T17:00:00.000Z', { scored: false });

	for (const uid of EVERYBODY) await writeUser(uid, { rating: rating(TEAM_A.includes(uid) ? 1125 : 1075) });

	await writeUser('p9', { rating: rating(1300, 0) });
	await writeUser('p10');
};

let backups: string;

/** Back up into this test's directory and say where the file went. */
const backUp = async (): Promise<string> => {
	await backupRatings(context({ args: [backups] }));

	const [file] = readdirSync(backups);

	return join(backups, file);
};

const withoutTakenAt = ({ takenAt, ...rest }: RatingSnapshot) => rest; // eslint-disable-line @typescript-eslint/no-unused-vars

beforeEach(async () => {
	await clearFirestore();
	await writeSeason(SEASON_ID, { memberUids: EVERYBODY });
	backups = mkdtempSync(join(tmpdir(), 'frescati-backups-'));
});

afterEach(() => {
	rmSync(backups, { recursive: true, force: true });
});

describe('readRatingSnapshot', () => {
	it('reads every user, every ledger entry and every result', async () => {
		await seedLadder();

		const snapshot = await readRatingSnapshot(getDb(), PROJECT_ID);

		expect(snapshot.projectId).toBe(PROJECT_ID);
		expect(snapshot.users.p9).toEqual(rating(1300, 0));
		expect(snapshot.users.p10).toBeNull();
		expect(Object.keys(snapshot.ledger).sort()).toEqual(['game-1', 'game-2']);
		expect(Object.keys(snapshot.results).sort()).toEqual([
			`seasons/${SEASON_ID}/games/game-1/tournament/result`,
			`seasons/${SEASON_ID}/games/game-2/tournament/result`,
		]);
		expect(snapshot.games).toEqual({
			[`seasons/${SEASON_ID}/games/game-1`]: { status: 'played', resultFinalisedAt: '2026-09-01T17:00:00.000Z' },
			[`seasons/${SEASON_ID}/games/game-2`]: { status: 'played', resultFinalisedAt: '2026-09-08T17:00:00.000Z' },
		});
		expect(snapshot.counts).toEqual({ users: 10, rated: 9, ledger: 2, results: 2, games: 2 });
	});

	it('refuses a value JSON cannot carry, naming where it is', async () => {
		await writeUser('p1', { rating: { elo: 1000, games: 1, updatedAt: Timestamp.now() as unknown as string } });

		await expect(readRatingSnapshot(getDb(), PROJECT_ID)).rejects.toThrow(/users\/p1.*rating\.updatedAt/);
	});
});

describe('backup-ratings', () => {
	it('writes the snapshot to a file, checks it back and prints the counts', async () => {
		await seedLadder();

		const file = await backUp();
		const written = JSON.parse(readFileSync(file, 'utf8')) as RatingSnapshot;

		expect(file).toMatch(/ratings-demo-frescati-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/);
		expect(written.counts).toEqual({ users: 10, rated: 9, ledger: 2, results: 2, games: 2 });
		expect(output()).toContain(file);
		expect(output()).toContain('2 ledger entries');
	});

	it('refuses to write a backup inside the repo', async () => {
		const inside = resolve(__dirname, '..', 'rating-backups');

		await expect(backupRatings(context({ args: [inside] }))).rejects.toBeInstanceOf(UsageError);
		expect(existsSync(inside)).toBe(false);
	});
});

describe('restore-ratings', () => {
	it('restores exactly what it backed up', async () => {
		await seedLadder();
		const before = await readRatingSnapshot(getDb(), PROJECT_ID);
		const file = await backUp();

		expect(await finalise.resetRatingsFromScratch()).toBe(1);
		expect((await readGame(SEASON_ID, 'game-2'))?.resultFinalisedAt).toBeUndefined();

		await restoreRatings(context({ args: [file] }));

		expect(withoutTakenAt(await readRatingSnapshot(getDb(), PROJECT_ID))).toEqual(withoutTakenAt(before));

		// The game the reset un-confirmed is confirmed again, or the hourly sweep
		// would find a scheduled game holding a result and rate it a second time.
		const game = await readGame(SEASON_ID, 'game-2');
		expect(game?.resultFinalisedAt).toBe('2026-09-08T17:00:00.000Z');
		expect(game?.status).toBe('played');
	});

	it('keeps a confirmed game an admin cancelled afterwards cancelled', async () => {
		await seedLadder();
		await getDb().doc(`seasons/${SEASON_ID}/games/game-1`).update({ status: 'cancelled' });
		const file = await backUp();

		await finalise.resetRatingsFromScratch();
		expect((await readGame(SEASON_ID, 'game-1'))?.status).toBe('cancelled');

		await restoreRatings(context({ args: [file] }));

		const game = await readGame(SEASON_ID, 'game-1');
		expect(game?.status).toBe('cancelled');
		expect(game?.resultFinalisedAt).toBe('2026-09-01T17:00:00.000Z');
	});

	it('takes the rating off a player who signed up after the backup', async () => {
		await seedLadder();
		const file = await backUp();

		await writeUser('p11', { rating: rating(1050, 1) });

		await restoreRatings(context({ args: [file] }));

		expect((await readRatingSnapshot(getDb(), PROJECT_ID)).users.p11).toBeNull();
	});

	it('removes a ledger entry and a result the snapshot did not have', async () => {
		await seedLadder();
		const file = await backUp();

		await ratedGame('game-3', '2026-09-15T17:00:00.000Z', { finalisedAt: '2026-09-15T19:00:00.000Z' });

		await restoreRatings(context({ args: [file], flags: ['--force'] }));

		expect((await getDb().doc('ratingLedger/game-3').get()).exists).toBe(false);
		expect((await getDb().doc(`seasons/${SEASON_ID}/games/game-3/tournament/result`).get()).exists).toBe(false);

		// Back to unconfirmed, so the sweep rates it afresh off the restored ladder.
		const game = await readGame(SEASON_ID, 'game-3');
		expect(game?.resultFinalisedAt).toBeUndefined();
		expect(game?.status).toBe('scheduled');
		expect(output()).toContain('1 ledger entry deleted');
	});

	it('refuses a game confirmed after the backup unless forced', async () => {
		await seedLadder();
		const file = await backUp();

		// Earlier than the backup by the clock, which is not what decides it.
		await ratedGame('late', '2026-09-22T17:00:00.000Z', { finalisedAt: '2026-09-22T19:00:00.000Z' });

		await expect(restoreRatings(context({ args: [file] }))).rejects.toThrow(
			`${SEASON_ID}/late, kicked off 2026-09-22`
		);
		expect((await getDb().doc('ratingLedger/late').get()).exists).toBe(true);

		await restoreRatings(context({ args: [file], flags: ['--force'] }));

		expect((await getDb().doc('ratingLedger/late').get()).exists).toBe(false);
	});

	it('refuses a game confirmed again since the backup', async () => {
		await seedLadder();
		const file = await backUp();

		await getDb().doc('ratingLedger/game-1').update({ finalisedAt: '2026-09-02T09:00:00.000Z' });

		await expect(restoreRatings(context({ args: [file] }))).rejects.toThrow(
			`${SEASON_ID}/game-1, kicked off 2026-09-01`
		);
	});

	it('is not fooled by a server clock ahead of the one that took the backup', async () => {
		await seedLadder();
		await getDb().doc('ratingLedger/game-1').update({ finalisedAt: '2099-01-01T00:00:00.000Z' });
		const file = await backUp();

		await finalise.resetRatingsFromScratch();
		await restoreRatings(context({ args: [file] }));

		expect(output()).toContain('Done.');
	});

	it.each([
		['a result', 'results', `seasons/${SEASON_ID}/games/game-1/tournament/teams`],
		['a game', 'games', `seasons/${SEASON_ID}/games/game-1/matches/0`],
		['a ledger entry for another game', 'ledger', 'game-9'],
	])('refuses %s under a key that is not its path', async (_, collection, key) => {
		await seedLadder();
		const file = await backUp();
		const snapshot = JSON.parse(readFileSync(file, 'utf8')) as RatingSnapshot;
		const section = snapshot[collection as 'results'] as Record<string, unknown>;
		const [first] = Object.keys(section);

		section[key] = section[first];
		delete section[first];
		writeFileSync(file, JSON.stringify(snapshot));
		await writeUser('p9', { rating: rating(1400, 0) });

		await expect(restoreRatings(context({ args: [file] }))).rejects.toThrow(key);
		expect((await readRatingSnapshot(getDb(), PROJECT_ID)).users.p9).toEqual(rating(1400, 0));
	});

	it('refuses a snapshot from another project', async () => {
		await seedLadder();
		const file = await backUp();
		const snapshot = JSON.parse(readFileSync(file, 'utf8')) as RatingSnapshot;

		writeFileSync(file, JSON.stringify({ ...snapshot, projectId: 'frescati-prod' }));
		await writeUser('p9', { rating: rating(1400, 0) });

		await expect(restoreRatings(context({ args: [file] }))).rejects.toThrow('frescati-prod');
		expect((await readRatingSnapshot(getDb(), PROJECT_ID)).users.p9).toEqual(rating(1400, 0));
	});

	it('writes nothing on a dry run, and says what it would do', async () => {
		await seedLadder();
		const file = await backUp();

		await finalise.resetRatingsFromScratch();
		const reset = await readRatingSnapshot(getDb(), PROJECT_ID);

		await restoreRatings(context({ args: [file], dryRun: true }));

		expect(withoutTakenAt(await readRatingSnapshot(getDb(), PROJECT_ID))).toEqual(withoutTakenAt(reset));
		expect(output()).toContain('2 ledger entries to write');
		expect(output()).toContain('Dry run, nothing written');
	});

	it('says the ladder is busy when the lock never came free', async () => {
		await seedLadder();
		const file = await backUp();
		vi.spyOn(ladderLock, 'withLadderLock').mockResolvedValueOnce(null);

		await expect(restoreRatings(context({ args: [file] }))).rejects.toThrow(
			'The ladder is busy, try again in a minute.'
		);
	});

	it('refuses a flag it does not know, naming it', async () => {
		await seedLadder();
		const file = await backUp();

		const run = restoreRatings(context({ args: [file], flags: ['--forse'] }));

		await expect(run).rejects.toBeInstanceOf(UsageError);
		await expect(run).rejects.toThrow('--forse');
	});

	it('wants the file to restore from', async () => {
		await expect(restoreRatings(context())).rejects.toBeInstanceOf(UsageError);
	});
});
