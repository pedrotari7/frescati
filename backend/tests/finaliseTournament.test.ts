import * as finalise from '../src/lib/finalise';
import * as data from '../src/lib/data';
import { finaliseDueTournaments, finaliseTournament, onMatchWrite } from '../src/finaliseTournament';
import {
	callRequest,
	clearAuth,
	clearFirestore,
	getDb,
	paramsEvent,
	readGame,
	readRatingLedger,
	readUser,
	writeGame,
	writeMatch,
	writeResponse,
	writeSeason,
	writeTeams,
	writeUser,
} from './helpers';

const SEASON_ID = 'season-1';
const GAME_ID = 'game-1';
const ADMIN = 'season-admin-1';
const OUTSIDER = 'outsider-1';

const TEAM_A = ['p1', 'p2', 'p3', 'p4'];
const TEAM_B = ['p5', 'p6', 'p7', 'p8'];

const hoursFromNow = (hours: number): string => new Date(Date.now() + hours * 3_600_000).toISOString();

/** The one match two teams play in a game, nobody else to rotate through. */
const writeGameMatches = async (scores: [number, number][]): Promise<void> => {
	for (const [order, [scoreA, scoreB]] of scores.entries()) {
		await writeMatch(SEASON_ID, GAME_ID, { order, teamA: 0, teamB: 1, scoreA, scoreB });
	}
};

const setUpGame = async (overrides: Parameters<typeof writeGame>[2] = {}) => {
	await writeSeason(SEASON_ID, { memberUids: [...TEAM_A, ...TEAM_B], adminUids: [ADMIN] });
	await writeGame(SEASON_ID, GAME_ID, overrides);
	await writeTeams(SEASON_ID, GAME_ID, [TEAM_A, TEAM_B]);
};

/**
 * What the ladder pays a provisional player for the one match these tests score.
 *
 * Two numbers rather than one because a rating reads the scoreline as well as
 * the result, see `getMatchScore`. `0.8 x (rate - 0.5) + 0.2 x 0.5` at the
 * provisional K of 40, off a rate of 0.8 for the 2-1 and 0.9 for the 3-0.
 */
const WON_2_1 = 13.6;
const WON_3_0 = 16.8;

/** A rating, to the sixth decimal, the arithmetic above is not exact in binary. */
const elo = (movement: number) => expect.closeTo(1000 + movement, 6);

beforeEach(async () => {
	await clearFirestore();
	await clearAuth();
});

// `vi.spyOn` reuses the same mock across calls on an already-spied method, so
// without this its call count would keep accumulating across tests in this file.
afterEach(() => vi.restoreAllMocks());

describe('finaliseTournament', () => {
	it('rejects when nobody is signed in', async () => {
		await expect(
			finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }))
		).rejects.toMatchObject({ code: 'unauthenticated' });
	});

	it('rejects a request that does not say which game to confirm', async () => {
		await expect(finaliseTournament.run(callRequest({}, { uid: ADMIN }))).rejects.toMatchObject({
			code: 'invalid-argument',
		});
	});

	it('rejects a caller who is not a season admin', async () => {
		await setUpGame();
		await writeGameMatches([[2, 1]]);

		await expect(
			finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: OUTSIDER }))
		).rejects.toMatchObject({ code: 'permission-denied' });
	});

	it('reports a game that no longer exists as not found', async () => {
		await writeSeason(SEASON_ID, { adminUids: [ADMIN] });

		await expect(
			finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: 'ghost-game' }, { uid: ADMIN }))
		).rejects.toMatchObject({ code: 'not-found' });
	});

	it('refuses to confirm a game with no scores entered', async () => {
		await setUpGame();

		await expect(
			finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }))
		).rejects.toMatchObject({ code: 'failed-precondition' });
	});

	it('lets a season admin confirm a played game and applies the ratings', async () => {
		await setUpGame();
		await writeGameMatches([[2, 1]]);

		const result = await finaliseTournament.run(
			callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN })
		);

		expect(result).toEqual({ ok: true });

		const game = await readGame(SEASON_ID, GAME_ID);
		expect(game?.resultFinalisedAt).toBeTruthy();

		// Team A won its one match against an evenly-seeded field. First place, but
		// only a 2-1, so four fifths of the rate rather than all of it, and short
		// of the 20 Elo a two-team game pays at the provisional K for a rout.
		for (const uid of TEAM_A) expect((await readUser(uid))?.rating).toMatchObject({ elo: elo(WON_2_1), games: 1 });
		for (const uid of TEAM_B) expect((await readUser(uid))?.rating).toMatchObject({ elo: elo(-WON_2_1), games: 1 });

		const ledger = await readRatingLedger(GAME_ID);
		expect(ledger?.positions).toMatchObject({ p1: 0, p5: 1 });
	});

	it('records who was on which team, which the finishing places cannot say', async () => {
		await setUpGame();
		// Level, so both teams share first place and `positions` says the same
		// thing about all eight, the case that needs the team map.
		await writeGameMatches([[1, 1]]);

		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));

		const ledger = await readRatingLedger(GAME_ID);

		expect(ledger?.positions).toMatchObject({ p1: 0, p5: 0 });
		expect(ledger?.teams).toEqual({ p1: 0, p2: 0, p3: 0, p4: 0, p5: 1, p6: 1, p7: 1, p8: 1 });
	});

	// `before: null` says they carried nothing in, which is what a rewind needs.
	// It cannot also say what the game rated them off, so the seed is recorded
	// beside it, without which a first appearance reads as no movement at all
	// on every screen aggregating this collection.
	it("rates an unrated player at 50 however the season's members are rated", async () => {
		await setUpGame();
		await writeUser('p1', { rating: { elo: 1100, games: 3, updatedAt: hoursFromNow(-48) } });
		await writeGameMatches([[2, 1]]);

		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));

		const ledger = await readRatingLedger(GAME_ID);

		// p1 is rated 1100, and it makes no difference to p2.
		expect(ledger?.seedElo).toBe(1000);
		expect(ledger?.before.p2).toBeNull();
	});

	// Nothing reached for the seed, so storing one would claim the game used a
	// number it never saw, the same reason `motm` is left off while a vote runs.
	it('leaves the seed off a game where everybody arrived rated', async () => {
		await setUpGame();
		for (const uid of [...TEAM_A, ...TEAM_B]) {
			await writeUser(uid, { rating: { elo: 1000, games: 6, updatedAt: hoursFromNow(-48) } });
		}
		await writeGameMatches([[2, 1]]);

		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));

		expect(await readRatingLedger(GAME_ID)).not.toHaveProperty('seedElo');
	});

	it('rates the same game the same way from an in-memory ladder', async () => {
		await setUpGame();
		const rating = { elo: 1100, games: 3, updatedAt: hoursFromNow(-48) };
		await writeUser('p1', { rating });
		await writeGameMatches([[2, 1]]);

		const season = (await data.getSeason(SEASON_ID))!;
		const at = new Date().toISOString();
		const inputs = await finalise.loadRatedGame(SEASON_ID, GAME_ID, season);
		const ladder = new Map([['p1', rating]]);

		expect(inputs).not.toBeNull();
		expect(finalise.rateGame(inputs!, uid => ladder.get(uid), at)).toEqual(
			await finalise.computeGameRatings(SEASON_ID, GAME_ID, season, at)
		);
	});

	it('lets an app admin confirm even without season adminUids', async () => {
		await writeSeason(SEASON_ID, { memberUids: [...TEAM_A, ...TEAM_B], adminUids: [] });
		await writeGame(SEASON_ID, GAME_ID);
		await writeTeams(SEASON_ID, GAME_ID, [TEAM_A, TEAM_B]);
		await writeGameMatches([[2, 1]]);

		const result = await finaliseTournament.run(
			callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: 'app-admin-1', admin: true })
		);

		expect(result).toEqual({ ok: true });
	});

	it('rejects confirming a game that is already confirmed', async () => {
		await setUpGame();
		await writeGameMatches([[2, 1]]);
		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));

		await expect(
			finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }))
		).rejects.toMatchObject({ code: 'failed-precondition' });
	});

	/**
	 * Confirming a game with extras in it puts their fees on the books.
	 *
	 * `dues.test.ts` proves what gets charged and what does not. What is proved
	 * here is only that the confirmation reaches it at all, which is the half
	 * neither suite would catch on its own: the charges are raised outside the
	 * ladder lock, on the one branch that means a confirmation actually applied.
	 */
	it('charges the extras who played', async () => {
		await setUpGame();
		await writeGameMatches([[2, 1]]);
		// On a squad of eight, all of them members. `p1` played as a guest of
		// somebody else's season, which is what the role on the response says.
		await writeResponse(SEASON_ID, GAME_ID, 'p1', { role: 'extra', status: 'in', confirmOverride: true });

		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));

		const due = await getDb().doc(`seasons/${SEASON_ID}/dues/game_${GAME_ID}_p1`).get();

		expect(due.exists, 'confirming the game left the extra uncharged').toBe(true);
		expect(due.data()).toMatchObject({ uid: 'p1', kind: 'game', gameId: GAME_ID, status: 'owing' });
	});

	// The whole squad were members, so there is nobody to charge and the books
	// stay empty. A confirmation is not by itself a reason to open one.
	it('leaves the books alone for a game nobody guested in', async () => {
		await setUpGame();
		await writeGameMatches([[2, 1]]);

		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));

		expect((await getDb().collection(`seasons/${SEASON_ID}/dues`).get()).empty).toBe(true);
	});
});

describe('finaliseDueTournaments', () => {
	it('auto-confirms a played game once it is past the auto-finalise window', async () => {
		await setUpGame({ kickoff: hoursFromNow(-30), status: 'scheduled' });
		await writeGameMatches([[2, 1]]);

		await finaliseDueTournaments.run(undefined as never);

		const game = await readGame(SEASON_ID, GAME_ID);
		expect(game?.resultFinalisedAt).toBeTruthy();
		expect((await readRatingLedger(GAME_ID))?.gameId).toBe(GAME_ID);
	});

	it('leaves a game with no scores unconfirmed', async () => {
		await setUpGame({ kickoff: hoursFromNow(-30), status: 'scheduled' });

		await finaliseDueTournaments.run(undefined as never);

		const game = await readGame(SEASON_ID, GAME_ID);
		expect(game?.resultFinalisedAt).toBeUndefined();
	});

	it('leaves a game still inside its window alone', async () => {
		await setUpGame({ kickoff: hoursFromNow(-10), status: 'scheduled' });
		await writeGameMatches([[2, 1]]);

		await finaliseDueTournaments.run(undefined as never);

		const game = await readGame(SEASON_ID, GAME_ID);
		expect(game?.resultFinalisedAt).toBeUndefined();
	});

	// Marking it retires the game from this query, which is what lets the query
	// have no lower bound, and so what stops a late-scored game falling out
	// of a window and never being rated at all.
	it('marks a game it confirms as played', async () => {
		await setUpGame({ kickoff: hoursFromNow(-30), status: 'scheduled' });
		await writeGameMatches([[2, 1]]);

		await finaliseDueTournaments.run(undefined as never);

		expect((await readGame(SEASON_ID, GAME_ID))?.status).toBe('played');
	});

	// The failure this whole change is about: scores entered a week and a half
	// after the game, which the old seven-day floor put permanently out of reach.
	it('still rates a game whose scores arrived long after it was played', async () => {
		await setUpGame({ kickoff: hoursFromNow(-24 * 10), status: 'scheduled' });

		// The sweep sees it with nothing to rate, repeatedly, and leaves it.
		await finaliseDueTournaments.run(undefined as never);
		expect((await readGame(SEASON_ID, GAME_ID))?.resultFinalisedAt).toBeUndefined();

		// Somebody finally fills in the scoreboard.
		await writeGameMatches([[2, 1]]);
		await finaliseDueTournaments.run(undefined as never);

		expect((await readGame(SEASON_ID, GAME_ID))?.resultFinalisedAt).toBeTruthy();
		expect((await readUser('p1'))?.rating).toMatchObject({ elo: elo(WON_2_1), games: 1 });
	});

	// Rated before confirming began marking the status, so still answering the
	// query. Retired in place rather than by a migration script.
	it('retires a game that was rated before the status was ever set', async () => {
		await setUpGame({ kickoff: hoursFromNow(-30), status: 'scheduled' });
		await writeGameMatches([[2, 1]]);
		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));

		// Put it back the way a pre-existing game looks: rated, still scheduled.
		await writeGame(SEASON_ID, GAME_ID, {
			kickoff: hoursFromNow(-30),
			status: 'scheduled',
			resultFinalisedAt: '2026-01-01T00:00:00.000Z',
		});

		await finaliseDueTournaments.run(undefined as never);

		const game = await readGame(SEASON_ID, GAME_ID);
		expect(game?.status).toBe('played');
		// Retired, not re-rated. A second application would double-count it.
		expect(game?.resultFinalisedAt).toBe('2026-01-01T00:00:00.000Z');
		expect((await readUser('p1'))?.rating).toMatchObject({ games: 1 });
	});
});

describe('onMatchWrite', () => {
	it('replays ratings when a confirmed score is corrected', async () => {
		await setUpGame();
		await writeGameMatches([[2, 1]]);
		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));
		expect((await readUser('p1'))?.rating).toMatchObject({ elo: elo(WON_2_1) });

		// Reverse the outcome entirely: team B now wins the game instead of team A.
		await writeGameMatches([[0, 3]]);
		await onMatchWrite.run(paramsEvent({ seasonId: SEASON_ID, gameId: GAME_ID, order: '0' }));

		for (const uid of TEAM_A) expect((await readUser(uid))?.rating).toMatchObject({ elo: elo(-WON_3_0), games: 1 });
		for (const uid of TEAM_B) expect((await readUser(uid))?.rating).toMatchObject({ elo: elo(WON_3_0), games: 1 });

		const game = await readGame(SEASON_ID, GAME_ID);
		// A replay doesn't re-confirm the game. Who confirmed it stands.
		const result = await readRatingLedger(GAME_ID);
		expect(result?.positions).toMatchObject({ p1: 1, p5: 0 });
		expect(game?.resultFinalisedAt).toBeTruthy();
	});

	// Spied on `requestRatingReplay` rather than `replayRatingsFrom`: that is
	// what the trigger calls, and the drain reaches the replay through a local
	// binding a module spy would never see, so spying there would pass here
	// whether or not the trigger had asked for anything.
	it('does nothing for a match under a game that is not yet confirmed', async () => {
		await setUpGame();
		await writeGameMatches([[2, 1]]);
		const replaySpy = vi.spyOn(finalise, 'requestRatingReplay');

		await onMatchWrite.run(paramsEvent({ seasonId: SEASON_ID, gameId: GAME_ID, order: '0' }));

		expect(replaySpy).not.toHaveBeenCalled();
	});

	// A burst of `onMatchWrite` firings for the same game, however many
	// documents actually changed. Before the ladder lock each ran its own
	// rewind-and-replay, and they interleaved.
	it('collapses a burst of corrections into a single replay', async () => {
		await setUpGame();
		await writeGameMatches([[2, 1]]);
		await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId: GAME_ID }, { uid: ADMIN }));

		await writeGameMatches([[0, 3]]);

		await Promise.all(
			['0', '1', '2'].map(order => onMatchWrite.run(paramsEvent({ seasonId: SEASON_ID, gameId: GAME_ID, order })))
		);

		// Whatever order they landed in, the ladder agrees with the scoreboard.
		// Each player moved exactly one game's worth, not three.
		for (const uid of TEAM_A) expect((await readUser(uid))?.rating).toMatchObject({ elo: elo(-WON_3_0), games: 1 });
		for (const uid of TEAM_B) expect((await readUser(uid))?.rating).toMatchObject({ elo: elo(WON_3_0), games: 1 });
	});
});

describe('resetRatingsFromScratch', () => {
	const KICKOFF = '2026-09-01T17:00:00.000Z';
	const NEXT_KICKOFF = '2026-09-08T17:00:00.000Z';
	const EVERYBODY = [...TEAM_A, ...TEAM_B];

	/**
	 * Two games in a row, the second reshuffled, so where anybody ends up
	 * depends on what the first one left them on.
	 */
	const writeTwoGames = async (): Promise<void> => {
		await writeSeason(SEASON_ID, { memberUids: EVERYBODY, adminUids: [ADMIN] });

		await writeGame(SEASON_ID, 'game-1', { kickoff: KICKOFF });
		await writeTeams(SEASON_ID, 'game-1', [TEAM_A, TEAM_B]);
		await writeMatch(SEASON_ID, 'game-1', { order: 0, teamA: 0, teamB: 1, scoreA: 2, scoreB: 1 });

		await writeGame(SEASON_ID, 'game-2', { kickoff: NEXT_KICKOFF });
		await writeTeams(SEASON_ID, 'game-2', [
			['p1', 'p5', 'p2', 'p6'],
			['p3', 'p7', 'p4', 'p8'],
		]);
		await writeMatch(SEASON_ID, 'game-2', { order: 0, teamA: 0, teamB: 1, scoreA: 0, scoreB: 4 });
	};

	const confirmTwoGames = async (): Promise<void> => {
		for (const gameId of ['game-1', 'game-2']) {
			await finaliseTournament.run(callRequest({ seasonId: SEASON_ID, gameId }, { uid: ADMIN }));
		}
	};

	/** Where everybody stands, without the timestamp, which says when a game was confirmed. */
	const readLadder = async () =>
		Object.fromEntries(
			await Promise.all(
				EVERYBODY.map(async uid => {
					const rating = (await readUser(uid))?.rating;

					return [uid, rating && { elo: rating.elo, games: rating.games }];
				})
			)
		);

	/** What the two games come to for a group that arrived with no ratings at all. */
	const controlLadder = async () => {
		await writeTwoGames();
		await confirmTwoGames();

		const ladder = await readLadder();

		await clearFirestore();

		return ladder;
	};

	/**
	 * The same two games confirmed on top of three different ways of arriving:
	 * a starting rating an admin set, nothing at all, and a starting rating the
	 * ledger recorded as `before` on the first game.
	 */
	const confirmOnStartingRatings = async (): Promise<void> => {
		await writeTwoGames();
		await writeUser('p1', { rating: { elo: 1200, games: 0, updatedAt: hoursFromNow(-48) } });
		await writeUser('p5', { rating: { elo: 900, games: 0, updatedAt: hoursFromNow(-48) } });
		await confirmTwoGames();
	};

	const readCollection = async (path: string) =>
		Object.fromEntries((await getDb().collection(path).get()).docs.map(doc => [doc.id, doc.data()]));

	it('starts everybody at 50 whatever they started on', async () => {
		const control = await controlLadder();

		await confirmOnStartingRatings();
		expect((await readRatingLedger('game-1'))?.before.p5).toMatchObject({ elo: 900, games: 0 });
		expect(await readLadder()).not.toEqual(control);

		expect(await finalise.resetRatingsFromScratch()).toBe(2);

		expect(await readLadder()).toEqual(control);
	});

	it('clears a starting rating nobody has played on', async () => {
		await writeUser('p9', { rating: { elo: 1300, games: 0, updatedAt: hoursFromNow(-48) } });

		expect(await finalise.resetRatingsFromScratch()).toBe(0);

		const user = await readUser('p9');
		expect(user).toBeDefined();
		expect(user).not.toHaveProperty('rating');
	});

	it('clears a rating the ledger cannot account for', async () => {
		await confirmOnStartingRatings();
		await writeUser('p9', { rating: { elo: 1300, games: 4, updatedAt: hoursFromNow(-48) } });

		await finalise.resetRatingsFromScratch();

		expect(await readUser('p9')).not.toHaveProperty('rating');
	});

	it('lands on the same ladder run twice, and a plain replay moves nothing', async () => {
		await confirmOnStartingRatings();
		await finalise.resetRatingsFromScratch();

		const users = await readCollection('users');
		const ledger = await readCollection('ratingLedger');

		await finalise.resetRatingsFromScratch();
		expect(await readCollection('users')).toEqual(users);
		expect(await readCollection('ratingLedger')).toEqual(ledger);

		await finalise.requestRatingReplay(0);
		expect(await readCollection('users')).toEqual(users);
		expect(await readCollection('ratingLedger')).toEqual(ledger);
	});

	// The request arrives once the reset holds the lease, from inside its forward
	// pass, so it defers and leaves a floor. The reset has to drain it before it
	// lets go, or a correction made during it would never be applied.
	it('drains a replay requested while it runs, from the new numbers', async () => {
		const control = await controlLadder();
		await confirmOnStartingRatings();

		const getSeason = data.getSeason;
		let deferred: number | undefined;

		vi.spyOn(data, 'getSeason').mockImplementationOnce(async seasonId => {
			deferred = await finalise.requestRatingReplay(Date.parse(KICKOFF));

			return getSeason(seasonId);
		});

		// Both games from scratch, then both again for the floor it found.
		expect(await finalise.resetRatingsFromScratch()).toBe(4);
		expect(deferred).toBe(0);

		expect((await getDb().doc('meta/ladder').get()).get('pendingFrom')).toBeUndefined();
		expect(await readLadder()).toEqual(control);
	});

	// A replay that wrote `played` over it would have a restore write `cancelled`
	// back, and `onGameWrite` would tell everybody who answered it was cancelled.
	it('leaves a confirmed game an admin cancelled afterwards cancelled', async () => {
		await writeTwoGames();
		await confirmTwoGames();
		await getDb().doc(`seasons/${SEASON_ID}/games/game-1`).update({ status: 'cancelled' });
		const confirmedAt = (await readGame(SEASON_ID, 'game-1'))?.resultFinalisedAt;

		expect(await finalise.resetRatingsFromScratch()).toBe(2);

		const game = await readGame(SEASON_ID, 'game-1');
		expect(game?.status).toBe('cancelled');
		expect(game?.resultFinalisedAt).toBe(confirmedAt);
	});

	it('leaves a cancelled game cancelled when a replay finds its scores all cleared', async () => {
		await writeTwoGames();
		await confirmTwoGames();
		await getDb().doc(`seasons/${SEASON_ID}/games/game-1`).update({ status: 'cancelled' });
		await getDb().doc(`seasons/${SEASON_ID}/games/game-1/matches/0`).delete();

		await finalise.requestRatingReplay(0);

		const game = await readGame(SEASON_ID, 'game-1');
		expect(game?.status).toBe('cancelled');
		expect(game).not.toHaveProperty('resultFinalisedAt');
		expect(await readRatingLedger('game-1')).toBeUndefined();
	});

	it('refuses a scratch replay from anywhere but the start', async () => {
		await expect(finalise.replayRatingsFrom(5, { fromScratch: true })).rejects.toThrow();
	});
});
