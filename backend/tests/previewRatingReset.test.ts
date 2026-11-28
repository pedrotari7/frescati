import { toDisplayRating } from '../../shared/rating';
import { main as previewMain, previewRatingReset } from '../scripts/previewRatingReset';
import type { ScriptContext } from '../scripts/lib/script';
import { resetRatingsFromScratch } from '../src/lib/finalise';
import { clearFirestore, getDb, readUser, writeGame, writeMatch, writeSeason, writeTeams, writeUser } from './helpers';
import type { Mock } from 'vitest';

/**
 * The reset to 50 is run once, against the real ladder, and a person approves
 * the table this prints before running it. So the one property that matters is
 * that the table is not an estimate: what it says everybody ends on is what the
 * reset then writes. The first test runs both and compares.
 */

const SEASON_ID = 'season-1';
const TEAM_A = ['p1', 'p2', 'p3', 'p4'];
const TEAM_B = ['p5', 'p6', 'p7', 'p8'];
const EVERYBODY = [...TEAM_A, ...TEAM_B];

const rating = (elo: number, games = 10) => ({ elo, games, updatedAt: '2026-08-01T00:00:00.000Z' });

const context = (): ScriptContext => ({ db: getDb(), projectId: 'demo-frescati', dryRun: false, args: [] });

const output = (): string => (console.log as Mock).mock.calls.map(call => call.map(String).join(' ')).join('\n');

/** A game that exists, with a scoreline, and the ledger entry its confirmation left. */
const ratedGame = async (gameId: string, kickoff: string, scoreA: number, scoreB: number) => {
	await writeGame(SEASON_ID, gameId, { kickoff, status: 'played', resultFinalisedAt: kickoff });
	await writeTeams(SEASON_ID, gameId, [TEAM_A, TEAM_B]);
	await writeMatch(SEASON_ID, gameId, { order: 0, teamA: 0, teamB: 1, scoreA, scoreB });
	await ledgerEntry(gameId, kickoff, EVERYBODY);
};

const ledgerEntry = (gameId: string, kickoff: string, uids: string[]) =>
	getDb()
		.doc(`ratingLedger/${gameId}`)
		.set({
			seasonId: SEASON_ID,
			gameId,
			kickoff,
			kickoffMillis: Date.parse(kickoff),
			finalisedAt: kickoff,
			before: Object.fromEntries(uids.map(uid => [uid, rating(1000)])),
			after: Object.fromEntries(uids.map(uid => [uid, rating(1000)])),
			positions: Object.fromEntries(uids.map(uid => [uid, 0])),
		});

const snapshot = async () => {
	const [users, ledger] = await Promise.all([
		getDb().collection('users').get(),
		getDb().collection('ratingLedger').get(),
	]);

	return { users: users.docs.map(doc => [doc.id, doc.data()]), ledger: ledger.docs.map(doc => [doc.id, doc.data()]) };
};

beforeEach(async () => {
	await clearFirestore();
	await writeSeason(SEASON_ID, { memberUids: EVERYBODY });
});

describe('previewRatingReset', () => {
	it('predicts exactly what the reset writes', async () => {
		// Mixed starting points: settled, provisional, an admin-set one and a
		// player who is in no game at all.
		for (const [i, uid] of EVERYBODY.entries()) {
			await writeUser(uid, { displayName: `Player ${i + 1}`, rating: rating(900 + i * 60, i < 4 ? 12 : 3) });
		}
		await writeUser('p9', { displayName: 'Ghost', rating: rating(1100, 5) });

		await ledgerEntry('deleted-game', '2026-08-25T17:00:00.000Z', ['p9', 'p1']);
		await ratedGame('game-1', '2026-09-01T17:00:00.000Z', 2, 1);
		await ratedGame('game-2', '2026-09-08T17:00:00.000Z', 0, 3);
		await ratedGame('game-3', '2026-09-15T17:00:00.000Z', 1, 1);

		const { rows, skipped } = await previewRatingReset(getDb());

		expect(skipped).toBe(1);

		await resetRatingsFromScratch();

		for (const row of rows) {
			const stored = (await readUser(row.uid))?.rating;

			expect(row.after).toBe(stored ? toDisplayRating(stored.elo) : null);
			expect(row.diff).toBe(row.now !== null && row.after !== null ? row.after - row.now : null);
		}

		expect(rows.map(row => row.uid).sort()).toEqual([...EVERYBODY, 'p9'].sort());
		expect(rows.find(row => row.uid === 'p9')).toMatchObject({ name: 'Ghost', games: 5, after: null, diff: null });
		expect(rows.find(row => row.uid === 'p1')?.games).toBe(3);

		// Sorted by diff, biggest rise first, so the table reads top-down.
		const diffs = rows.map(row => row.diff).filter((diff): diff is number => diff !== null);
		expect(diffs).toEqual([...diffs].sort((a, b) => b - a));
	});

	it('writes nothing', async () => {
		await writeUser('p1', { displayName: 'One', rating: rating(1100) });
		await ratedGame('game-1', '2026-09-01T17:00:00.000Z', 2, 1);

		const before = await snapshot();

		await previewRatingReset(getDb());
		await previewMain(context());

		expect(await snapshot()).toEqual(before);
		expect(output()).toContain('One');
	});

	it('names a rating the ledger cannot account for', async () => {
		await writeUser('p1', { displayName: 'Orphan', rating: rating(1100, 4) });
		await writeUser('p2', { displayName: 'Fresh', rating: rating(1000, 0) });

		const { anomalies } = await previewRatingReset(getDb());

		expect(anomalies).toHaveLength(1);
		expect(anomalies[0]).toContain('p1');
	});

	it('lists the games the reset will un-confirm, as the reset does', async () => {
		await writeUser('p1', { displayName: 'One', rating: rating(1100, 1) });
		await ratedGame('game-1', '2026-09-01T17:00:00.000Z', 2, 1);
		await ratedGame('game-2', '2026-09-08T17:00:00.000Z', 2, 1);
		await getDb().collection(`seasons/${SEASON_ID}/games/game-2/matches`).doc('0').delete();

		const { cleared } = await previewRatingReset(getDb());

		expect(cleared).toEqual([`${SEASON_ID}/game-2`]);

		await resetRatingsFromScratch();

		expect((await getDb().doc('ratingLedger/game-2').get()).exists).toBe(false);
		expect((await getDb().doc('ratingLedger/game-1').get()).exists).toBe(true);
		expect((await getDb().doc(`seasons/${SEASON_ID}/games/game-2`).get()).get('status')).toBe('scheduled');
	});

	it('flags a player whose only ledger entry is a deleted game', async () => {
		await writeUser('p9', { displayName: 'Ghost', rating: rating(1100, 5) });
		await ledgerEntry('deleted-game', '2026-08-25T17:00:00.000Z', ['p9']);

		const { anomalies, skipped } = await previewRatingReset(getDb());

		expect(skipped).toBe(1);
		expect(anomalies).toHaveLength(1);
		expect(anomalies[0]).toContain('p9');
	});
});
