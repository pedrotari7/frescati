import { homedir } from 'os';
import { join } from 'path';
import type { Firestore } from 'firebase-admin/firestore';
import { counted } from '../../../shared/format';
import type { PlayerRating, RatingLedgerEntry, TournamentResult } from '../../../shared/types';
import { chunksOf } from '../../src/lib/batch';

/**
 * The two fields on a game document that say whether it is confirmed.
 *
 * Saved as they were rather than inferred from the result, because they need
 * not agree with it: an admin can cancel a game after it was confirmed, which
 * leaves `status: 'cancelled'` beside a `resultFinalisedAt`, and a reset
 * re-rating that game writes `played` over it.
 */
export interface GameState {
	/** `null` on a game with no status at all, which a restore puts back as none. */
	status: string | null;
	resultFinalisedAt: string | null;
}

/**
 * Every piece of rating data in the project, as plain JSON.
 *
 * What `backup-ratings` writes and `restore-ratings` puts back. Three things
 * hold a rating: the profile, the ledger entry that can rewind it, and the
 * result document a game screen shows. All three, because a restore that put
 * back the profiles and not the ledger would leave the next replay rewinding
 * to numbers from after the reset.
 */
export interface RatingSnapshot {
	/** When the read started, by the clock of the machine that ran it. For people; nothing compares it. */
	takenAt: string;
	projectId: string;
	/** Every user document, `null` for one with no rating, which a restore puts back as no rating. */
	users: Record<string, PlayerRating | null>;
	/** Keyed by game id, which is the document id. */
	ledger: Record<string, RatingLedgerEntry>;
	/** Keyed by the full document path, since a game id alone does not say which season. */
	results: Record<string, TournamentResult>;
	/** Every game with a result or a ledger entry, keyed by the game's path. A deleted game is not here. */
	games: Record<string, GameState>;
	counts: { users: number; rated: number; ledger: number; results: number; games: number };
}

const isPlainObject = (value: object): boolean => {
	const prototype = Object.getPrototypeOf(value);

	return prototype === Object.prototype || prototype === null;
};

/**
 * Throw unless `value` survives `JSON.stringify` and `JSON.parse` unchanged.
 *
 * A Firestore `Timestamp` stringifies to `{ _seconds, _nanoseconds }` and comes
 * back as a map, so a backup holding one would restore a different type
 * without a word. Nothing in the rating data should hold one today; this is
 * here so the day something does, the backup stops instead.
 */
const assertPlainJson = (value: unknown, path: string, field: string): void => {
	const where = () => `${path}${field ? ` at ${field}` : ''}`;

	if (value === null || typeof value === 'boolean' || typeof value === 'string') return;

	if (typeof value === 'number') {
		if (!Number.isFinite(value)) throw new Error(`${where()} holds ${value}, which JSON cannot carry.`);
		return;
	}

	if (Array.isArray(value)) {
		value.forEach((item, index) => assertPlainJson(item, path, `${field}[${index}]`));
		return;
	}

	if (typeof value === 'object' && isPlainObject(value)) {
		for (const [key, item] of Object.entries(value)) assertPlainJson(item, path, field ? `${field}.${key}` : key);
		return;
	}

	const kind = typeof value === 'object' ? (value.constructor?.name ?? 'object') : typeof value;

	throw new Error(`${where()} holds a ${kind}, which JSON cannot carry.`);
};

/** Read a document's data, refusing anything a JSON file would change. */
const plain = <T>(path: string, data: unknown): T => {
	assertPlainJson(data, path, '');

	return data as T;
};

/**
 * The three places a rating lives, each a whole collection in one read. The
 * group is small, and a page boundary is a place for a document to fall
 * between two reads. Shared with the restore, which has to see the same
 * documents the backup did to know what to delete.
 */
export const readRatingDocs = async (db: Firestore) => {
	const [users, ledger, tournament] = await Promise.all([
		db.collection('users').select('rating').get(),
		db.collection('ratingLedger').get(),
		db.collectionGroup('tournament').get(),
	]);

	return { users: users.docs, ledger: ledger.docs, results: tournament.docs.filter(doc => doc.id === 'result') };
};

/** The game a result document belongs to: `seasons/s/games/g/tournament/result`. */
export const gameOfResult = (resultPath: string): string => resultPath.replace(/\/tournament\/result$/, '');

/** Where a ledger entry's game lives. */
const gameOfEntry = ({ seasonId, gameId }: RatingLedgerEntry): string => `seasons/${seasonId}/games/${gameId}`;

/** The confirmation state of each game that still exists, keyed by its path. */
export const readGameStates = async (db: Firestore, paths: Iterable<string>): Promise<Map<string, GameState>> => {
	const states = new Map<string, GameState>();

	for (const chunk of chunksOf([...new Set(paths)], 30)) {
		for (const doc of await db.getAll(...chunk.map(path => db.doc(path)))) {
			if (!doc.exists) continue;

			states.set(
				doc.ref.path,
				plain<GameState>(doc.ref.path, {
					status: doc.get('status') ?? null,
					resultFinalisedAt: doc.get('resultFinalisedAt') ?? null,
				})
			);
		}
	}

	return states;
};

export const readRatingSnapshot = async (db: Firestore, projectId: string): Promise<RatingSnapshot> => {
	const takenAt = new Date().toISOString();
	const { users, ledger, results } = await readRatingDocs(db);

	const snapshot: RatingSnapshot = {
		takenAt,
		projectId,
		users: Object.fromEntries(
			users.map(doc => [doc.id, plain<{ rating?: PlayerRating }>(doc.ref.path, doc.data()).rating ?? null])
		),
		ledger: Object.fromEntries(ledger.map(doc => [doc.id, plain<RatingLedgerEntry>(doc.ref.path, doc.data())])),
		results: Object.fromEntries(
			results.map(doc => [doc.ref.path, plain<TournamentResult>(doc.ref.path, doc.data())])
		),
		games: {},
		counts: { users: 0, rated: 0, ledger: 0, results: 0, games: 0 },
	};

	const games = await readGameStates(db, [
		...Object.keys(snapshot.results).map(gameOfResult),
		...Object.values(snapshot.ledger).map(gameOfEntry),
	]);

	snapshot.games = Object.fromEntries([...games].sort(([a], [b]) => a.localeCompare(b)));

	snapshot.counts = countSnapshot(snapshot);

	return snapshot;
};

/** What a snapshot holds, worked out from its contents rather than read from its `counts`. */
export const countSnapshot = ({
	users,
	ledger,
	results,
	games,
}: Omit<RatingSnapshot, 'counts'>): RatingSnapshot['counts'] => ({
	users: Object.keys(users).length,
	rated: Object.values(users).filter(rating => rating !== null).length,
	ledger: Object.keys(ledger).length,
	results: Object.keys(results).length,
	games: Object.keys(games).length,
});

export const sameCounts = (a: RatingSnapshot['counts'], b: RatingSnapshot['counts']): boolean =>
	a.users === b.users &&
	a.rated === b.rated &&
	a.ledger === b.ledger &&
	a.results === b.results &&
	a.games === b.games;

/** How a snapshot's counts read, in the backup's summary and the restore's. */
export const describeCounts = ({ users, rated, ledger, results, games }: RatingSnapshot['counts']): string[] => [
	`${counted(users, 'user')}, ${rated} rated`,
	counted(ledger, 'ledger entry', 'ledger entries'),
	counted(results, 'result'),
	`${counted(games, 'game')} with a confirmation state`,
];

/** `~` is the shell's to expand, and a quoted one reaches a script as written. */
export const expandHome = (path: string): string =>
	path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
