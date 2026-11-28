import { FieldValue } from 'firebase-admin/firestore';
import type { WriteBatch } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type {
	PlayerRating,
	RatingLedgerEntry,
	Game,
	GameStatus,
	Season,
	TournamentMatch,
	TournamentResult,
	TournamentTeams,
} from '../../../shared/types';
import type { RatingInput } from '../../../shared/rating';
import {
	applyMotmBonus,
	applyRatingChange,
	BASE_ELO,
	getLedgerBreakdown,
	getRatingChanges,
} from '../../../shared/rating';
import { getPositions, getStandings } from '../../../shared/standings';
import { selectPlayedMatches } from '../../../shared/tournament';
import { db } from './firebase';
import { commitInBatches } from './batch';
import { getGame, getProfiles, getSeason } from './data';
import { clearPendingIfUnmoved, readPendingFrom, withDrainedLadderLock, withLadderLock } from './ladderLock';
import { getMotmDecision, openMotmVoting } from './motm';
import { raiseGameDues } from './dues';
import { announceRecapIfReady } from './recap';
import { reportError } from './sentry';

/**
 * Turning a scoreboard into ratings.
 *
 * Everything a game does to the ladder happens here, and leaves behind a
 * ledger entry precise enough to undo. That last part is the whole design: a
 * correction to a confirmed result cannot be applied forward, because every
 * game after it was rated against the ratings that game produced. The only
 * correct fix is to rewind and replay, and a rewind is exact only if the state
 * before each game was written down rather than inferred afterwards.
 */

export interface GameRatings {
	standings: TournamentResult['standings'];
	changes: TournamentResult['changes'];
	before: Record<string, PlayerRating | null>;
	after: Record<string, PlayerRating>;
	/**
	 * What the unrated were seeded at, or `null` when everybody arrived rated and
	 * the seed was never reached for.
	 */
	seedElo: number | null;
	positions: Record<string, number>;
	/** Which team each player was on, by its place in the lineup. */
	teams: Record<string, number>;
	/** The share of its matches each player's team won, counting a draw as half. */
	rate: Record<string, number>;
	/** The share it was expected to win, off the squads it actually faced. */
	expected: Record<string, number>;
	/** Who the group voted for, once its vote has been counted. */
	motm: string[];
}

/** Run a pile of writes as however many batches it takes. */
const commitAll = (writes: ((batch: WriteBatch) => void)[]): Promise<void> => commitInBatches(db, writes);

/** What a game's rating is built from, read once and independent of any ladder. */
export interface RatedGameInputs {
	lineup: TournamentTeams;
	/** Only the matches that count, see `selectPlayedMatches`. */
	matches: TournamentMatch[];
	/** Who the group voted for, once its vote has been counted. */
	motm: string[];
}

/**
 * Read what a game is rated from: the lineup, the matches that were played and
 * the counted vote. `null` when there is nothing to rate.
 */
export const loadRatedGame = async (
	seasonId: string,
	gameId: string,
	season: Season
): Promise<RatedGameInputs | null> => {
	const gameRef = db.doc(`seasons/${seasonId}/games/${gameId}`);

	const [teamsSnap, matchesSnap, decision] = await Promise.all([
		gameRef.collection('tournament').doc('teams').get(),
		gameRef.collection('matches').get(),
		// The counted vote, or nothing while it is still open. Read here rather
		// than tallied here on purpose: a replay must land on the same winner the
		// app announced, and re-counting is a different operation from reading
		// back what was counted.
		getMotmDecision(seasonId, gameId),
	]);

	if (!teamsSnap.exists) return null;

	const lineup = teamsSnap.data() as TournamentTeams;

	// Filtered rather than taken as read: anybody holding a response on the game
	// may write here, so the collection is not by itself a description of what
	// was played. Everything below, the table, the positions, every rating
	// change and the ledger entry that has to be able to undo them, is built
	// from whatever survives this.
	const matches = selectPlayedMatches(
		lineup.teams.length,
		lineup.settings.matchMinutes,
		season.slot.durationMinutes,
		matchesSnap.docs.map(doc => doc.data() as TournamentMatch)
	);

	// A game with no scores is not a nil-all draw for everybody, it is a game
	// that produced no information, so it moves nothing, rather than paying
	// every team a joint first.
	if (matches.length === 0) return null;

	return { lineup, matches, motm: decision?.winners ?? [] };
};

/**
 * What a game does to a ladder, given a way to look a rating up. Pure: it
 * touches no database, so a preview can rate games off an in-memory ladder with
 * exactly the arithmetic the app uses.
 */
export const rateGame = (
	{ lineup, matches, motm }: RatedGameInputs,
	ratingOf: (uid: string) => PlayerRating | undefined,
	at: string
): GameRatings => {
	const standings = getStandings(lineup.teams.length, matches);

	const players: RatingInput[] = lineup.teams.flatMap(team =>
		team.uids.map(uid => ({ uid, rating: ratingOf(uid), team: team.index }))
	);

	const positions = getPositions(standings);

	// The football first, then the vote, two separate statements about the
	// evening, added together into the one movement a player sees. A game
	// confirmed while its vote is still open simply skips the second, and picks
	// it up when the count closes and asks for a replay.
	const changes = applyMotmBonus(getRatingChanges(players, matches, positions), motm);

	const before = Object.fromEntries(changes.map(change => [change.uid, ratingOf(change.uid) ?? null]));

	return {
		standings,
		changes,
		motm,
		before,
		// Only when somebody actually arrived unrated. Recording it on every game
		// would store a number the game never used, and one that looks like an
		// answer to a question nobody asked of it.
		seedElo: Object.values(before).some(rating => rating === null) ? BASE_ELO : null,
		after: Object.fromEntries(
			changes.map(change => [change.uid, applyRatingChange(ratingOf(change.uid), change, at)])
		),
		// Where each player finished, who they were actually alongside, and the
		// two halves of the swing. The seeder writes the same four, which is why
		// they are built in one place.
		...getLedgerBreakdown(players, positions, changes),
	};
};

/**
 * What one game would do to the ladder, given the ratings as they stand right
 * now. `null` when there is nothing to rate.
 */
export const computeGameRatings = async (
	seasonId: string,
	gameId: string,
	season: Season,
	at: string
): Promise<GameRatings | null> => {
	const inputs = await loadRatedGame(seasonId, gameId, season);

	if (!inputs) return null;

	const profiles = await getProfiles([...new Set(inputs.lineup.teams.flatMap(team => team.uids))]);

	return rateGame(inputs, uid => profiles.get(uid)?.rating, at);
};

/**
 * The status a rating write leaves a game on, or none for a cancelled one.
 *
 * An admin can cancel a game after it was confirmed, and a replay that marked
 * it `played` or `scheduled` would undo that. Each change of status reaches
 * `onGameWrite`, so the players would be told it was back on, and a restore
 * that put `cancelled` back would tell them again that it was off.
 */
const statusAfter = (game: Pick<Game, 'status'>, next: GameStatus): { status?: GameStatus } =>
	game.status === 'cancelled' ? {} : { status: next };

/**
 * Write a game's ratings: every affected profile, the result, the ledger entry
 * and the marker that closes the scoreboard.
 *
 * Batched so a half-applied game can't exist. A profile updated without a
 * ledger entry would be unrewindable, which is a worse state than not having
 * applied the game at all.
 */
const commitGameRatings = async (
	seasonId: string,
	gameId: string,
	ratings: GameRatings,
	game: Pick<Game, 'kickoff' | 'status'>,
	finalisedAt: string,
	finalisedBy: string | null
): Promise<void> => {
	const gameRef = db.doc(`seasons/${seasonId}/games/${gameId}`);

	const result: TournamentResult = {
		standings: ratings.standings,
		changes: ratings.changes,
		finalisedAt,
		finalisedBy,
	};

	const entry: RatingLedgerEntry = {
		seasonId,
		gameId,
		kickoff: game.kickoff,
		kickoffMillis: Date.parse(game.kickoff),
		finalisedAt,
		before: ratings.before,
		after: ratings.after,
		positions: ratings.positions,
		teams: ratings.teams,
		rate: ratings.rate,
		expected: ratings.expected,
		// Left off when nobody was unrated, for the same reason `motm` is left off
		// while a vote is open: absent says the game never needed one, where a
		// stored number would claim it did.
		...(ratings.seedElo !== null ? { seedElo: ratings.seedElo } : {}),
		// Left off entirely while the vote is open, rather than written as an
		// empty list: a career screen reads this collection and nothing else, and
		// "nobody won it" and "it hadn't been counted yet" are different things
		// that would otherwise look identical.
		...(ratings.motm.length > 0 ? { motm: ratings.motm } : {}),
	};

	await commitAll([
		...Object.entries(ratings.after).map(
			([uid, rating]) =>
				(batch: WriteBatch) =>
					batch.set(db.doc(`users/${uid}`), { rating }, { merge: true })
		),
		batch => batch.set(gameRef.collection('tournament').doc('result'), result),
		batch => batch.set(db.doc(`ratingLedger/${gameId}`), entry),
		// `played` is what retires the game from the hourly sweep's query, which
		// is what lets that query drop its lower bound and stop being a race
		// against a seven-day window. Nothing in the app reads the status to
		// decide how a past game renders. `getGameLifecycle` derives that from
		// `endsAt`, so this is a marker for the sweep rather than a state
		// change anybody sees.
		batch => batch.update(gameRef, { resultFinalisedAt: finalisedAt, ...statusAfter(game, 'played') }),
	]);
};

/** Undo a game entirely. Used when a replay finds every score has been cleared. */
const clearGameRatings = async (seasonId: string, gameId: string, game: Pick<Game, 'status'>): Promise<void> => {
	const gameRef = db.doc(`seasons/${seasonId}/games/${gameId}`);

	await commitAll([
		batch => batch.delete(db.doc(`ratingLedger/${gameId}`)),
		batch => batch.delete(gameRef.collection('tournament').doc('result')),
		// Back to `scheduled` as well, or the game would be unrated and yet
		// invisible to the sweep that exists to rate it. The one state this
		// pair of fields must never be left in together. A cancelled game stays
		// cancelled, the sweep has no business rating it.
		batch => batch.update(gameRef, { resultFinalisedAt: FieldValue.delete(), ...statusAfter(game, 'scheduled') }),
	]);
};

export type FinaliseOutcome = 'finalised' | 'nothing-to-rate' | 'already-finalised' | 'missing' | 'busy';

/**
 * Confirm a game.
 *
 * Refuses an already-confirmed game rather than applying it twice. A second
 * application would rate the same result against the ratings the first one
 * produced, which is exactly the double-counting the replay exists to avoid.
 *
 * Held under the ladder lock, for two reasons. It reads every player's current
 * rating and writes it back, so a replay rewinding underneath it would have it
 * rate the game against ratings that were never real, and it writes a *new*
 * ledger entry, which a replay already in flight never queried and so will not
 * repair. And the read of `resultFinalisedAt` and the write that sets it are
 * now one critical section, which is what stops two admins tapping Confirm at
 * the same moment from both finding it unconfirmed and both applying it.
 *
 * `busy` rather than a throw when the lock never comes free: the callable turns
 * it into something an admin can act on, and the hourly sweep simply leaves the
 * game for next time.
 */
export const finaliseGame = async (
	seasonId: string,
	gameId: string,
	finalisedBy: string | null
): Promise<FinaliseOutcome> => {
	const outcome = await withLadderLock<FinaliseOutcome>(async () => {
		const [game, season] = await Promise.all([getGame(seasonId, gameId), getSeason(seasonId)]);

		if (!game || !season) return 'missing';
		if (game.resultFinalisedAt) return 'already-finalised';

		const at = new Date().toISOString();
		const ratings = await computeGameRatings(seasonId, gameId, season, at);

		if (!ratings) return 'nothing-to-rate';

		await commitGameRatings(seasonId, gameId, ratings, game, at, finalisedBy);

		logger.info('Finalised a game', { seasonId, gameId, players: ratings.changes.length, finalisedBy });

		return 'finalised';
	});

	// Outside the lock, and only for a confirmation that actually applied.
	//
	// Outside because both of these end in a notification and one of them writes
	// money onto the books, and the ladder has nothing to do with either. Holding
	// a global lock open for the length of a multicast would block every
	// correction in the app behind a push. Only for a real confirmation because
	// `already-finalised` is the answer a second attempt gets, and a Tuesday six
	// weeks ago must not ask the squad to vote on it again, or send anybody a
	// bill they paid in September.
	//
	// The season is read again rather than carried out of the closure: this
	// happens once in a game's life, and one extra read beats a captured
	// variable that only holds a season on one of five paths.
	if (outcome === 'finalised') {
		const season = await getSeason(seasonId);

		if (season) {
			// The charges first, so an extra who taps through from either
			// notification lands on books that already agree with it, and so
			// the vote is the one left on top of the lock screen, since it is
			// the one with a clock on it. Somebody who played as a guest gets
			// both, which is right: they are two different things to do.
			//
			// Swallowed, because the game is confirmed either way and a throw
			// here would cost the vote as well. Nothing retries it: a second
			// attempt gets `already-finalised` and never reaches this line. What
			// it falls back to is the finances screen's sweep, which is one
			// press and plans the same charges. Reported rather than logged,
			// because otherwise a season that had stopped charging its extras
			// would say so nowhere. The notification has a catch of its own, so
			// this one is only ever about the writing.
			await raiseGameDues(seasonId, gameId, season).catch(error =>
				reportError('Could not charge the extras for a confirmed game', { seasonId, gameId }, error)
			);

			await openMotmVoting(seasonId, gameId, season);

			// Last, so a player who played the final game hears about the vote
			// before the send-off. Swallowed like the charges above: the game is
			// confirmed either way, and the next confirmation or cancellation in
			// this season asks again.
			await announceRecapIfReady(seasonId).catch(error =>
				reportError('Could not announce the season recap', { seasonId }, error)
			);
		}
	}

	return outcome ?? 'busy';
};

/**
 * Ask for a replay from `fromMillis`, and run it unless somebody is already
 * running one.
 *
 * **This is what triggers should call, not `replayRatingsFrom`.** A replay is
 * background repair with nobody watching, and every caller wants the same work
 * done, so one that finds the ladder busy records how far back it needs and
 * leaves, and the holder drains that before letting go. The request is
 * honoured; just not by the invocation that made it.
 *
 * Draining is a loop rather than a single pass because a request can arrive
 * while the replay it would have made is already running, and it may need an
 * earlier kickoff than the one being covered.
 */
export const requestRatingReplay = async (fromMillis: number): Promise<number> =>
	withDrainedLadderLock(fromMillis, drainRatingReplays);

/**
 * Pick up a floor whose holder died before draining it.
 *
 * The lease frees itself after a crash, but nothing re-reads what the dead
 * holder was asked to do. Without this a correction could be recorded and
 * then quietly never applied until somebody happened to make another one. Run
 * from the hourly sweep, which is already the app's answer to "what got
 * missed".
 */
export const drainAbandonedReplays = async (): Promise<number> =>
	(await readPendingFrom()) === null ? 0 : withDrainedLadderLock(undefined, drainRatingReplays);

/**
 * Rebuild the whole ladder from nothing, so everybody starts their first game
 * at 50 whatever they were rated before it.
 *
 * Waits for the lease rather than deferring, because a person is running this
 * and wants to know it happened. Drains before letting go, so a correction that
 * arrived meanwhile is replayed from the new numbers rather than left for the
 * next one. `null` when the lease never came free.
 */
export const resetRatingsFromScratch = async (): Promise<number | null> =>
	withLadderLock(async () => (await replayRatingsFrom(0, { fromScratch: true })) + (await drainRatingReplays()));

/** Replay whatever floor is outstanding, until none is. Assumes the lock is held. */
const drainRatingReplays = async (): Promise<number> => {
	let replayed = 0;

	for (;;) {
		const from = await readPendingFrom();
		if (from === null) return replayed;

		replayed += await replayRatingsFrom(from);

		await clearPendingIfUnmoved(from);
	}
};

/**
 * Rewind and replay every rated game from `fromMillis` onwards.
 *
 * The rewind runs latest-first, so each restore lands on the state its entry
 * was applied to and everyone ends up exactly as they were before the window.
 * The replay then runs in kickoff order, each game rated against the ratings
 * the game before it produced, which is the point, and the reason adjusting
 * only the corrected game would leave every later one wrong.
 *
 * A game that has since been deleted is rewound like any other and then
 * simply not replayed, and its ledger entry is retired on the way past. That is
 * what makes this the whole answer to a deleted game as well as a corrected
 * one: the rewind needs the entry to still be there to be exact, so nothing may
 * remove it beforehand.
 *
 * `fromScratch` swaps the rewind for taking the rating off every profile, so
 * the first game anybody played rates them at 50 whatever they were rated
 * before it. Only from 0: a scratch replay of a window would throw away
 * everything before the window as well.
 *
 * **Does no locking of its own.** Between the rewind and the end of the replay
 * the ladder is deliberately in a state nobody should read or write, so callers
 * go through `requestRatingReplay`; this is left exported for the tests, which
 * exercise the replay itself rather than who is allowed to start one.
 */
export const replayRatingsFrom = async (
	fromMillis: number,
	{ fromScratch = false }: { fromScratch?: boolean } = {}
): Promise<number> => {
	if (fromScratch && fromMillis !== 0) throw new Error(`A replay from scratch starts at 0, not ${fromMillis}`);

	const entriesSnap = await db
		.collection('ratingLedger')
		.where('kickoffMillis', '>=', fromMillis)
		.orderBy('kickoffMillis', 'asc')
		.get();

	const entries = entriesSnap.docs.map(doc => doc.data() as RatingLedgerEntry);

	// From scratch, everybody goes back to unrated rather than to what the
	// ledger says they carried in. That has to happen even with an empty ledger,
	// because a rating stored on no games has no entry to be rewound from.
	let cleared = 0;

	if (fromScratch) cleared = await clearEveryRating();
	else if (entries.length === 0) return 0;
	else await rewindLedger(entries);

	let replayed = 0;
	let retired = 0;

	for (const entry of entries) {
		const [game, season] = await Promise.all([getGame(entry.seasonId, entry.gameId), getSeason(entry.seasonId)]);

		// The game, or its whole season, has been deleted. The rewind above has
		// already undone everything this game did, and there is nothing left to
		// rate it from, so the entry goes too. Otherwise it sits in the ledger
		// forever, still carrying its `seasonId`, and the season table keeps
		// counting a game nobody can open as an appearance and a win.
		//
		// Retired here rather than at the deletion, so there is one place that
		// knows how to unwind a rated game, and so a ledger already holding
		// orphans from before anything cleaned up after a deletion heals itself
		// the next time a replay walks over them.
		//
		// Deleted directly rather than through `clearGameRatings`, which updates
		// the game document to drop `resultFinalisedAt` and would fail the whole
		// batch against a document that no longer exists.
		if (!game || !season) {
			await db.doc(`ratingLedger/${entry.gameId}`).delete();
			retired++;

			logger.info('Retired a ledger entry whose game has gone', {
				seasonId: entry.seasonId,
				gameId: entry.gameId,
			});
			continue;
		}

		const ratings = await computeGameRatings(entry.seasonId, entry.gameId, season, entry.finalisedAt);

		if (!ratings) {
			await clearGameRatings(entry.seasonId, entry.gameId, game);
			continue;
		}

		// The original confirmation stands. A correction doesn't re-confirm the
		// game, so who confirmed it and when are carried through untouched.
		const previous = await db.doc(`seasons/${entry.seasonId}/games/${entry.gameId}/tournament/result`).get();

		await commitGameRatings(
			entry.seasonId,
			entry.gameId,
			ratings,
			game,
			entry.finalisedAt,
			(previous.data() as TournamentResult | undefined)?.finalisedBy ?? null
		);
		replayed++;
	}

	if (fromScratch) {
		logger.info('Reset the ladder from scratch', { cleared, entries: entries.length, replayed, retired });
	} else {
		logger.info('Replayed ratings', { fromMillis, entries: entries.length, replayed, retired });
	}

	return replayed;
};

/**
 * Put everybody back to where they were before the earliest of `entries`.
 *
 * Latest-first, so each restore lands on the state its entry was applied to.
 */
const rewindLedger = (entries: RatingLedgerEntry[]): Promise<void> =>
	commitAll(
		[...entries].reverse().flatMap(entry =>
			Object.entries(entry.before).map(([uid, rating]) => (batch: WriteBatch) => {
				// A player who carried no rating into the game had none at all,
				// so the field goes rather than being restored to a stand-in
				// that would read as a real, settled rating.
				batch.set(db.doc(`users/${uid}`), { rating: rating ?? FieldValue.delete() }, { merge: true });
			})
		)
	);

/**
 * Take the rating off every profile that has one, and say how many that was.
 *
 * Every profile rather than every player the ledger names, because a starting
 * rating an admin set, or one left behind by a game since deleted, has no entry
 * to find it by. The whole collection in one read, the group is small.
 */
const clearEveryRating = async (): Promise<number> => {
	const rated = (await db.collection('users').get()).docs.filter(doc => doc.get('rating') !== undefined);

	await commitAll(rated.map(doc => (batch: WriteBatch) => batch.update(doc.ref, { rating: FieldValue.delete() })));

	return rated.length;
};
