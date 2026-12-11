'use client';

import { useContext, useMemo } from 'react';
import type {
	AppUser,
	Debtor,
	Due,
	Expense,
	Game,
	GameResponse,
	KitItem,
	MotmVote,
	Receipt,
	Season,
	RatingLedgerEntry,
	TournamentMatch,
	TournamentMotm,
	TournamentResult,
	TournamentTeams,
} from '@shared/types';
import { subscribeToSeason, subscribeToSeasons } from '../lib/db/seasons';
import { subscribeToGame, subscribeToGames } from '../lib/db/games';
import { subscribeToResponses } from '../lib/db/responses';
import { subscribeToKit } from '../lib/db/kit';
import { subscribeToSignups } from '../lib/db/signups';
import type { SeenSignup } from '../lib/db/signups';
import {
	subscribeToDebtors,
	subscribeToDues,
	subscribeToExpenses,
	subscribeToMyDues,
	subscribeToMySeasonDebts,
} from '../lib/db/finances';
import type { SeasonDebt } from '../lib/db/finances';
import {
	subscribeToMatches,
	subscribeToPlayerLedger,
	subscribeToResult,
	subscribeToLedger,
	subscribeToSeasonLedger,
	subscribeToTeams,
} from '../lib/db/tournament';
import { subscribeToMotm, subscribeToMotmVoters, subscribeToMyMotmVote } from '../lib/db/motm';
import { subscribeToReceipts } from '../lib/db/receipts';
import { subscribeToPayment } from '../lib/db/payment';
import { subscribeToUser, subscribeToUsers } from '../lib/db/users';
import { AppDataContext } from '../components/AppDataProvider';
import { useFirestoreSubscription } from './useFirestoreSubscription';

const NO_SEASONS: Season[] = [];
const NO_GAMES: Game[] = [];
const NO_RESPONSES: GameResponse[] = [];
const NO_USERS: AppUser[] = [];
const NO_MATCHES: TournamentMatch[] = [];
const NO_LEDGER: RatingLedgerEntry[] = [];
const NO_KIT: KitItem[] = [];
const NO_SIGNUPS: SeenSignup[] = [];
const NO_VOTERS: string[] = [];
const NO_DUES: Due[] = [];
const NO_DEBTORS: Debtor[] = [];
const NO_EXPENSES: Expense[] = [];
const NO_RECEIPTS: Receipt[] = [];
const NO_SEASON_DEBTS: SeasonDebt[] = [];

/**
 * Every season. Inside `AppDataProvider` this reads the app's one copy and
 * passes `null` to its own subscription, since hooks cannot be conditional.
 */
export const useSeasons = () => {
	const shared = useContext(AppDataContext);
	const { data, loading, error } = useFirestoreSubscription<Season[]>(
		NO_SEASONS,
		shared ? null : (onChange, onError) => subscribeToSeasons(onChange, onError),
		[Boolean(shared)],
		'seasons'
	);

	if (shared) return { seasons: shared.seasons, loading: shared.seasonsLoading, error: shared.seasonsError };

	return { seasons: data, loading, error };
};

/** Every season still signing up, newest first. */
export const useDraftSeasons = (): Season[] => {
	const { seasons } = useSeasons();

	return useMemo(
		() =>
			seasons.filter(season => season.status === 'draft').sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
		[seasons]
	);
};

export const useSeason = (seasonId: string | null) => {
	const { data, loading, error, retry } = useFirestoreSubscription<Season | null>(
		null,
		seasonId ? (onChange, onError) => subscribeToSeason(seasonId, onChange, onError) : null,
		[seasonId],
		'season'
	);

	return { season: data, loading, error, retry };
};

export const useGames = (seasonId: string | null) => {
	const { data, loading, error, retry } = useFirestoreSubscription<Game[]>(
		NO_GAMES,
		seasonId ? (onChange, onError) => subscribeToGames(seasonId, onChange, onError) : null,
		[seasonId],
		'games'
	);

	return { games: data, loading, error, retry };
};

export const useGame = (seasonId: string | null, gameId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<Game | null>(
		null,
		seasonId && gameId ? (onChange, onError) => subscribeToGame(seasonId, gameId, onChange, onError) : null,
		[seasonId, gameId],
		'game'
	);

	return { game: data, loading, error };
};

export const useResponses = (seasonId: string | null, gameId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<GameResponse[]>(
		NO_RESPONSES,
		seasonId && gameId ? (onChange, onError) => subscribeToResponses(seasonId, gameId, onChange, onError) : null,
		[seasonId, gameId],
		'responses'
	);

	return { responses: data, loading, error };
};

/** Everybody's answer to a season that is signing up. Nobody who has not answered has a document. */
export const useSignups = (seasonId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<SeenSignup[]>(
		NO_SIGNUPS,
		seasonId ? (onChange, onError) => subscribeToSignups(seasonId, onChange, onError) : null,
		[seasonId],
		'signups'
	);

	return { signups: data, loading, error };
};

/**
 * What the season owns and who has it.
 *
 * Subscribed where it's needed rather than hoisted into `SeasonProvider`, on
 * the same reasoning `NextGameHero` subscribes to its own responses: the
 * provider holds what every screen under /s/ reads to draw its chrome, and only
 * three of them ever ask about kit. A register is a handful of documents, so a
 * listener that comes and goes with the screen costs less than one every screen
 * carries whether or not it looks at it.
 */
export const useKit = (seasonId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<KitItem[]>(
		NO_KIT,
		seasonId ? (onChange, onError) => subscribeToKit(seasonId, onChange, onError) : null,
		[seasonId],
		'kit'
	);

	return { kit: data, loading, error };
};

/**
 * The season's charges, or just yours.
 *
 * Which one is not a preference, it is what the rules allow. An unconstrained
 * list needs squad membership; anybody else has to ask for their own by uid and
 * gets a permission error for anything wider. So the caller passes what it knows
 * about the reader and this picks the query that will actually run, rather than
 * letting the finances screen discover the answer as a red error card.
 *
 * Subscribed per screen rather than hoisted into `SeasonProvider`, same as
 * `useKit`: one screen reads it, and a season's book is a few dozen documents.
 */
export const useDues = (seasonId: string | null, uid: string | null, squad: boolean) => {
	const { data, loading, error, retry } = useFirestoreSubscription<Due[]>(
		NO_DUES,
		seasonId && (squad || uid)
			? (onChange, onError) =>
					squad
						? subscribeToDues(seasonId, onChange, onError)
						: subscribeToMyDues(seasonId, uid as string, onChange, onError)
			: null,
		[seasonId, uid, squad],
		'dues'
	);

	return { dues: data, loading, error, retry };
};

/**
 * The marks behind the debt lock, for the one thing only they know, which is
 * when somebody was last chased.
 *
 * `squad` for the same reason `useDues` takes it. The rule allows a squad member
 * the whole collection and everybody else only their own document, and a list is
 * refused outright for the second sort, so the caller says which reader this is
 * rather than letting the screen find out as an error card. Unlike dues there is
 * no narrowed query to fall back to, because this exists for the admin's chase
 * button and nobody outside the squad has one.
 */
export const useDebtors = (seasonId: string | null, squad: boolean) => {
	const { data, loading, error } = useFirestoreSubscription<Debtor[]>(
		NO_DEBTORS,
		seasonId && squad ? (onChange, onError) => subscribeToDebtors(seasonId, onChange, onError) : null,
		[seasonId, squad],
		'debtors'
	);

	return { debtors: data, loading, error };
};

/** Every season the player still owes money to, whichever season is open. */
export const useMySeasonDebts = (uid: string | null) => {
	const { data, loading } = useFirestoreSubscription<SeasonDebt[]>(
		NO_SEASON_DEBTS,
		uid ? (onChange, onError) => subscribeToMySeasonDebts(uid, onChange, onError) : null,
		[uid],
		'seasonDebts'
	);

	return { debts: data, loading };
};

export const useExpenses = (seasonId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<Expense[]>(
		NO_EXPENSES,
		seasonId ? (onChange, onError) => subscribeToExpenses(seasonId, onChange, onError) : null,
		[seasonId],
		'expenses'
	);

	return { expenses: data, loading, error };
};

/**
 * The season's paperwork, for anybody claiming it back from an employer.
 *
 * `squad` for the same reason `useDebtors` takes it: the rule hands the
 * collection to a member or an admin and refuses everybody else outright, so
 * the caller says which reader this is rather than letting an extra find out as
 * an error card on a screen they can otherwise use.
 */
export const useReceipts = (seasonId: string | null, squad: boolean) => {
	const { data, loading, error } = useFirestoreSubscription<Receipt[]>(
		NO_RECEIPTS,
		seasonId && squad ? (onChange, onError) => subscribeToReceipts(seasonId, onChange, onError) : null,
		[seasonId, squad],
		'receipts'
	);

	return { receipts: data, loading, error };
};

/** Every profile. Reads the provider's copy when there is one, like `useSeasons`. */
export const useUsers = () => {
	const shared = useContext(AppDataContext);
	const { data, loading, error } = useFirestoreSubscription<AppUser[]>(
		NO_USERS,
		shared ? null : (onChange, onError) => subscribeToUsers(onChange, onError),
		[Boolean(shared)],
		'users'
	);

	if (shared) return { users: shared.users, loading: shared.usersLoading, error: shared.usersError };

	return { users: data, loading, error };
};

/**
 * The same profiles, keyed by uid.
 *
 * Seven screens built this map by hand off `useUsers`, because almost nothing
 * in the app stores a name: seasons hold `memberUids`, responses hold a uid,
 * a lineup holds uids, and every one of those has to be turned into a face and
 * a name to draw. Sharing the memo also means the map identity is stable per
 * render for the six components that take it as a prop.
 *
 * Returns `loading` too, unlike a bare `useMemo` over `useUsers().users`,
 * three of the callers gate a skeleton on it.
 */
export const useUsersByUid = () => {
	const shared = useContext(AppDataContext);
	const { users, loading, error } = useUsers();

	// Under the provider the map already exists, so building another per reader would
	// be the work the provider is there to remove.
	const usersByUid = useMemo(
		() => (shared ? shared.usersByUid : new Map(users.map(person => [person.uid, person]))),
		[shared, users]
	);

	return { users, usersByUid, loading, error };
};

export const useTournamentTeams = (seasonId: string | null, gameId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<TournamentTeams | null>(
		null,
		seasonId && gameId ? (onChange, onError) => subscribeToTeams(seasonId, gameId, onChange, onError) : null,
		[seasonId, gameId],
		'tournamentTeams'
	);

	return { teams: data, loading, error };
};

export const useMatches = (seasonId: string | null, gameId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<TournamentMatch[]>(
		NO_MATCHES,
		seasonId && gameId ? (onChange, onError) => subscribeToMatches(seasonId, gameId, onChange, onError) : null,
		[seasonId, gameId],
		'tournamentMatches'
	);

	return { matches: data, loading, error };
};

export const useTournamentResult = (seasonId: string | null, gameId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<TournamentResult | null>(
		null,
		seasonId && gameId ? (onChange, onError) => subscribeToResult(seasonId, gameId, onChange, onError) : null,
		[seasonId, gameId],
		'tournamentResult'
	);

	return { result: data, loading, error };
};

/**
 * The counted man-of-the-match vote, or `null` while it is still open.
 *
 * `null` covers a game nobody has confirmed as well as one still being voted
 * on; the window on the game document is what tells those apart.
 */
export const useMotm = (seasonId: string | null, gameId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<TournamentMotm | null>(
		null,
		seasonId && gameId ? (onChange, onError) => subscribeToMotm(seasonId, gameId, onChange, onError) : null,
		[seasonId, gameId],
		'motm'
	);

	return { motm: data, loading, error };
};

/**
 * Who has voted, while the vote is open. Never who they voted for, that is the
 * one thing about it nobody may see until it closes.
 *
 * Empty covers both ends of it: nobody has answered yet, and a vote that has
 * been counted, whose turnout is in the published totals instead.
 */
export const useMotmVoters = (seasonId: string | null, gameId: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<string[]>(
		NO_VOTERS,
		seasonId && gameId ? (onChange, onError) => subscribeToMotmVoters(seasonId, gameId, onChange, onError) : null,
		[seasonId, gameId],
		'motmVoters'
	);

	return { voterUids: data, loading, error };
};

/** Your own vote. Nobody else's is readable, deliberately. */
export const useMyMotmVote = (seasonId: string | null, gameId: string | null, uid: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<MotmVote | null>(
		null,
		seasonId && gameId && uid
			? (onChange, onError) => subscribeToMyMotmVote(seasonId, gameId, uid, onChange, onError)
			: null,
		[seasonId, gameId, uid],
		'motmVote'
	);

	return { vote: data, loading, error };
};

export const useSeasonLedger = (seasonId: string | null) => {
	const { data, loading, error, retry } = useFirestoreSubscription<RatingLedgerEntry[]>(
		NO_LEDGER,
		seasonId ? (onChange, onError) => subscribeToSeasonLedger(seasonId, onChange, onError) : null,
		[seasonId],
		'seasonLedger'
	);

	return { entries: data, loading, error, retry };
};

/** Every rated game there is. Only listened to while `enabled`, since it is the biggest read in the app. */
export const useLedger = (enabled: boolean) => {
	const { data, loading, error, retry } = useFirestoreSubscription<RatingLedgerEntry[]>(
		NO_LEDGER,
		enabled ? (onChange, onError) => subscribeToLedger(onChange, onError) : null,
		[enabled],
		'ledger'
	);

	return { entries: data, loading, error, retry };
};

/** Every rated game one player has appeared in, whatever season it was in. */
export const usePlayerLedger = (uid: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<RatingLedgerEntry[]>(
		NO_LEDGER,
		uid ? (onChange, onError) => subscribeToPlayerLedger(uid, onChange, onError) : null,
		[uid],
		'playerLedger'
	);

	return { entries: data, loading, error };
};

/** The Swish number an admin has saved, or `null` when there is none. Readable by its owner and app admins. */
export const usePayment = (uid: string | null | undefined): string | null => {
	const { data } = useFirestoreSubscription<string | null>(
		null,
		uid ? (onChange, onError) => subscribeToPayment(uid, onChange, onError) : null,
		[uid],
		'payment'
	);

	return data;
};

export const useUser = (uid: string | null) => {
	const { data, loading, error } = useFirestoreSubscription<AppUser | null>(
		null,
		uid ? (onChange, onError) => subscribeToUser(uid, onChange, onError) : null,
		[uid],
		'user'
	);

	return { user: data, loading, error };
};

/**
 * What both profile screens open with.
 *
 * A profile and the head-to-head behind one of its rows read the same three
 * things: the squad, to find whose screen this is and to name anybody else on
 * it; the seasons, only ever as a map from id, for the timezone a game's date
 * is written in; and one player's rating ledger, which is where everything
 * below the name is worked out from.
 *
 * Shared because the two prologues were identical to the line, and two screens
 * about the same career drifting apart on how they read it is the one thing
 * neither of them can afford.
 */
export const usePlayerScreen = (uid: string) => {
	const { users, usersByUid, loading: usersLoading } = useUsersByUid();
	const { seasons } = useSeasons();
	const { entries, loading: ledgerLoading } = usePlayerLedger(uid);

	const seasonsById = useMemo(() => new Map(seasons.map(season => [season.id, season])), [seasons]);

	return {
		users,
		usersByUid,
		player: users.find(candidate => candidate.uid === uid) ?? null,
		entries,
		seasonsById,
		loading: usersLoading || ledgerLoading,
	};
};
