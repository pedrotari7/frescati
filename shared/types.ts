/**
 * Shared domain types. Compiled into both the frontend and the Cloud Functions,
 * so nothing here may reference a Firebase SDK type, because the two SDKs
 * disagree.
 *
 * All instants are ISO 8601 UTC strings (`2026-09-01T17:00:00.000Z`). Firestore
 * sorts and range-filters those lexicographically, which for ISO 8601 UTC is the
 * same as chronologically, so `orderBy('kickoff')` works without Timestamps.
 */

import type { DevicePlatform } from './device';

/**
 * `draft` is a season that is signing up: it has dates and a slot but no squad
 * yet, and members say yes or no to it before an admin confirms it. Confirming
 * makes it `active`. The stored value stays `draft`; the label is "Signing up".
 */
export type SeasonStatus = 'draft' | 'active' | 'archived';

/**
 * `played` is set by the finalise functions once a game has been rated, and is
 * read by exactly one thing: the hourly sweep that looks for games still owed
 * a rating. It is a marker that the game is *done with*, not a description of
 * whether it happened. `getGameLifecycle` answers that from `endsAt`, so a
 * game reads as finished on the screen whether or not anybody scored it.
 *
 * Which is why a replay that finds every score cleared puts the status back to
 * `scheduled`: the game is owed a rating again. Neither write touches a
 * `cancelled` game, an admin's cancellation outlasts any replay.
 */
export type GameStatus = 'scheduled' | 'cancelled' | 'played';
export type ResponseStatus = 'in' | 'out';
export type PlayerRole = 'member' | 'extra';

/**
 * What one write did to somebody's availability for a game.
 *
 * `withdrawn` is the response document going away, the third state spelled
 * out, because "no answer" is something a watcher wants told about in the same
 * breath as the other two, and `undefined` is not something copy can be written
 * against.
 */
export type AvailabilityChange = ResponseStatus | 'withdrawn';

/** 0 = Sunday … 6 = Saturday, matching `Date#getDay`. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface Venue {
	name: string;
	address?: string;
	mapsUrl?: string;
}

export interface SeasonSlot {
	weekday: Weekday;
	/** Local wall-clock time in `timezone`, `HH:mm`. */
	time: string;
	durationMinutes: number;
	/** IANA zone, e.g. `Europe/Stockholm`. */
	timezone: string;
}

/**
 * What we know about how somebody reaches the app, written on every sign-in.
 *
 * Exists for one question an admin cannot otherwise answer: why isn't this
 * person getting notifications? On iPhone the answer is usually "they never
 * added it to the home screen", and nothing else in the database records that.
 *
 * Coarse on purpose: a platform and a timestamp, no user agent string and no
 * device identifier. Every signed-in user can read this document, and a profile
 * here is a name, an avatar and a badge; this is as far towards a device
 * fingerprint as it goes.
 */
export interface ClientInfo {
	/** The device they last signed in on. */
	platform: DevicePlatform;
	/**
	 * The last time they opened Frescati installed rather than in a browser tab.
	 * Only ever moved forward, so a member who normally uses the home screen app
	 * still reads as installed on the day they happen to open a link in Safari.
	 *
	 * Absent means we have never seen them run it installed. There is no way to
	 * observe an uninstall, which is why this is a "last seen" rather than a
	 * flag. A date going stale is visible, a stuck `true` is not.
	 */
	lastStandaloneAt?: string;
}

export interface NotificationPrefs {
	reminders: boolean;
	gameChanges: boolean;
	/**
	 * Somebody signing into the app for the first time. Only app admins are ever
	 * sent one, so this preference is only worth showing to them. But it lives
	 * on every profile like the others, because the badge can be granted and
	 * revoked and a preference that vanished with it would forget its setting.
	 */
	newPlayers: boolean;
	/**
	 * The one-tap vote that opens when a game is confirmed, and the result when
	 * it closes.
	 *
	 * A switch of its own rather than borrowing `reminders`, which covers the
	 * nudge to say whether you're playing: somebody who has muted being chased
	 * for an answer has said nothing about whether they want to be asked who was
	 * best on the pitch. It needs *a* switch because the audience is everybody
	 * who played, which nobody signed up for. That is the same test `availability`
	 * fails, and why that one has none.
	 *
	 * One switch for both halves because they are one exchange: being asked and
	 * being told how it went are not two things anybody wants separately. See
	 * `NOTIFICATION_PREF`.
	 */
	motm: boolean;
	/**
	 * Somebody answering a season that is signing up: a yes, a no, or taking
	 * their answer back. App admins only, for the reason `newPlayers` is, and on
	 * by default like every other kind, so an admin who would rather check the
	 * season's page than hear about every answer turns it off.
	 */
	signupReplies: boolean;
	/**
	 * Whether to fall back to email when a push can't be delivered.
	 *
	 * Not a kind, unlike the three above. It picks the *channel* for kinds
	 * already switched on. Nothing is ever sent by email that wouldn't have been
	 * sent as a push, so turning `reminders` off silences the reminder on both.
	 *
	 * On by default, and worth having a switch for at all because the people it
	 * exists for are exactly the people who never turned push on: without this,
	 * the only way to stop hearing from Frescati would be to switch off all three
	 * kinds individually.
	 */
	emailFallback: boolean;
}

/**
 * The publicly readable half of a person. Every signed-in user can read these,
 * because rosters and the member picker render names and avatars for uids they
 * only ever see as strings.
 *
 * Deliberately holds no contact details. Email lives in Firebase Auth, which is
 * not readable from the client at all. See `frontend/lib/auth.tsx`. The email
 * fallback reads it there with the Admin SDK rather than mirroring it here; a
 * copy on this document would be a group-wide address book.
 */
export interface AppUser {
	uid: string;
	displayName: string;
	photoURL: string | null;
	createdAt: string;
	/**
	 * @deprecated The visit stamp lives in `presence/{uid}` now, see `Presence`.
	 * Only an installed copy of the app from before the move still writes it
	 * here, and `backfill-presence` moves whatever it left across. Nothing reads
	 * it.
	 */
	lastSeenAt?: string;
	/**
	 * Display mirror of the `admin` custom claim. NOT the source of truth.
	 * Security rules read `request.auth.token.admin`.
	 */
	isAppAdmin: boolean;
	notificationPrefs: NotificationPrefs;
	/** Absent on anybody who hasn't signed in since this was added. */
	client?: ClientInfo;
	/**
	 * Absent until they've played a rated game. An absent rating is rated at 50
	 * rather than carrying a stored placeholder, the same reasoning as a missing
	 * response document.
	 */
	rating?: PlayerRating;
	/**
	 * Season ids whose recap this player has watched to the last slide. A
	 * season in here no longer takes over their home screen. Absent until the
	 * first one.
	 */
	recapsWatched?: string[];
}

/**
 * The last time somebody opened the app and could actually see it, at
 * `presence/{uid}`.
 *
 * Moved on arrival only, on a foreground load and on every return from the
 * background afterwards, never on a timer, so a suspended installed app or a
 * tab left open behind forty others cannot keep somebody looking active long
 * after they stopped turning up. `shared/visit.ts` holds the rule.
 *
 * Off the profile because every client listens to the whole of `users`, so a
 * stamp there re-sent the profile to every phone in the group on each visit.
 * Readable by its owner and app admins only. `uid` repeats the document id.
 */
export interface Presence {
	uid: string;
	lastSeenAt: string;
}

export interface PushToken {
	token: string;
	createdAt: string;
	userAgent: string;
}

/**
 * One registered device, as the admin notification screen sees it.
 *
 * Pointedly **not** a `PushToken`. The token itself is a capability to push to
 * that device, which is why security rules keep the collection private to its
 * owner; this is what `getPushDevices` hands an admin instead, enough to tell
 * a phone from a laptop and to see whether a registration is recent, with
 * nothing in it that could be used to send anything.
 */
export interface PushDevice {
	platform: DevicePlatform;
	/** Browser family, or an empty string when the user agent didn't parse. */
	browser: string;
	/** When this device registered. Empty on tokens written before it was stored. */
	registeredAt: string;
}

/**
 * A player's standing, carried across every season they ever play.
 *
 * Stored as Elo rather than the 0–100 people see, because a bounded scale
 * clamps: once two players both sit at the ceiling the balancer can no longer
 * tell them apart, and the clamp quietly breaks the zero-sum property the
 * update relies on. `toDisplayRating` in `rating.ts` does the mapping.
 *
 * Written only by the rating functions; security rules freeze it against
 * client writes the same way `isAppAdmin` is frozen.
 */
export interface PlayerRating {
	elo: number;
	/**
	 * Rated games played. Drives the provisional K-factor and, at zero, marks a
	 * stored rating nobody earned, which only data from before the reset to 50
	 * can hold. See `hasPlayed` in `rating.ts`.
	 */
	games: number;
	updatedAt: string;
}

/**
 * The levers an admin has over team selection. Defaults live on the season and
 * a game may override any of them; whatever was in force gets snapshotted onto
 * the teams document so a lineup stays explicable after the levers move.
 */
export interface BalanceSettings {
	/**
	 * How far from the most balanced split the optimizer may wander, 0–1. At 0
	 * it always returns the flattest teams it found, which means the same
	 * headcount produces the same teams every week.
	 */
	randomness: number;
	/**
	 * How hard to avoid putting recent teammates together, 0–1. Weighed against
	 * balance rather than absolute. At 0 history is ignored entirely.
	 */
	repeatPenalty: number;
	/** How many previous games the repeat penalty looks back over. */
	repeatLookback: number;
	/** Minutes per match, used to size the game against the season's slot. */
	matchMinutes: number;
}

export const DEFAULT_BALANCE_SETTINGS: BalanceSettings = {
	randomness: 0.3,
	repeatPenalty: 0.4,
	repeatLookback: 4,
	matchMinutes: 5,
};

export interface Payee {
	/** Set when the payee is an admin. The published number then follows theirs. */
	uid?: string;
	/** The number payers see. Typed in for a custom payee, written by a function for an admin. */
	swish?: string;
}

/** One admin in the payee picker. Whether they have a number, never the number. */
export interface PayeeOption {
	uid: string;
	displayName: string;
	hasNumber: boolean;
}

/**
 * What it costs to play a season, and where the money goes.
 *
 * `total` is the bill: the pitch for the whole season, one number an admin can
 * read straight off the booking. A member's entry fee is that split between the
 * squad rather than a figure typed in separately, because the two would drift
 * apart the moment somebody joined in October, and the one that matters is the
 * bill. `entryShare` in `finances.ts` does the division.
 *
 * Members and extras are charged on different clocks, which is why there are two
 * numbers and not one: a member pays a share of the season, an extra pays for
 * each game they turn up to. `swish` is the number that collects, held here
 * rather than on a player so that handing the books to a new admin is one field.
 */
export interface SeasonFees {
	/** SEK the season costs to run. Split between the members as their entry fee. */
	total: number;
	/** SEK an extra pays for each game they play. */
	perGame: number;
	/** The Swish number that collects, local form, e.g. '0701234567'. */
	swish?: string;
	/** Who collects each pot. A pot with no payee here falls back to `swish`. */
	payees?: { entry?: Payee; extras?: Payee };
}

export const DEFAULT_FEES: SeasonFees = {
	total: 0,
	perGame: 70,
};

export interface Season {
	id: string;
	name: string;
	status: SeasonStatus;
	/** Civil date, `YYYY-MM-DD`. */
	startDate: string;
	/** Civil date, `YYYY-MM-DD`, inclusive. */
	endDate: string;
	venue: Venue;
	slot: SeasonSlot;
	/** Below this many confirmed players the game is flagged at risk. */
	minPlayers: number;
	/** Responses lock this many hours before kickoff. */
	responseDeadlineHours: number;
	/** Hours before kickoff at which to nudge members who haven't responded. */
	reminderHours: number[];
	/** Team-selection levers. Absent on seasons created before teams existed. */
	balance?: BalanceSettings;
	/** What it costs to play. Absent on seasons created before finances existed. */
	fees?: SeasonFees;
	memberUids: string[];
	adminUids: string[];
	createdAt: string;
	createdBy: string;
	/** The season this one was copied from. Absent on a season made from scratch. */
	copiedFrom?: string;
	/** Civil date, `YYYY-MM-DD`, on which sign-up closes. Absent means no closing date. */
	signupClosesOn?: string;
	/** ISO 8601 UTC, when an admin confirmed the squad. */
	confirmedAt?: string;
	/** Uid of the admin who confirmed it. */
	confirmedBy?: string;
	/** A quiet season sends none of the three sign-up notifications. Everything else goes out as usual. */
	quiet?: boolean;
	/**
	 * ISO 8601 UTC, when the last game was settled and the recap opened.
	 * Function-owned: written once by `announceRecapIfReady`, which also sends
	 * the notification, and by `backfill-recap-ready` for older seasons.
	 */
	recapReadyAt?: string;
}

export type SignupStatus = 'yes' | 'no';

/** What an answer to a season moved to: a yes, a no, or no answer any more. */
export type SignupReply = SignupStatus | 'withdrawn';

/**
 * One player's answer to a season that is signing up, at
 * `seasons/{seasonId}/signups/{uid}`. `uid` is the document id, as for
 * `GameResponse`. A missing document means no answer yet. Never write a
 * placeholder.
 */
export interface Signup {
	uid: string;
	status: SignupStatus;
	/** ISO 8601 UTC, when the first answer was given. */
	answeredAt: string;
	/** ISO 8601 UTC, when the answer last changed. */
	updatedAt: string;
	/** Set when a season admin answered for the player. */
	answeredBy?: string;
}

/**
 * What a piece of kit is, as far as "can we actually play?" is concerned.
 *
 * A small closed set rather than a free-text label, because the whole point of
 * a kind is that it *groups*: a game needs **a** ball, not every ball, so two
 * items have to be interchangeable before either can count as cover. A typed
 * label would never group: "Ball", "ball" and "Match ball" are three kinds.
 *
 * `other` is the escape hatch for things worth keeping track of but never worth
 * warning about: a pump, the gate key, the first-aid bag. It is deliberately
 * outside `REQUIRED_KIT_KINDS`: a register that cried wolf about the pump is one
 * people stop reading in the week it matters.
 */
export type KitKind = 'ball' | 'vests' | 'other';

/**
 * Something the group owns and somebody has to remember to bring, at
 * `seasons/{seasonId}/kit/{itemId}`.
 *
 * A register rather than an inventory: the only question it answers is *who has
 * it*, which is why `holderUid` is required and there is no "in the cupboard"
 * state. Kit in a cupboard is still somebody's to fetch, and an item nobody
 * holds is precisely the situation the register exists to prevent. Making it a
 * state you could save would legitimise it, and would give every screen a
 * second empty case to render for nothing.
 *
 * The holder is always on `season.memberUids`, checked by the security rules on
 * every handover. Extras come and go by definition; the squad is the list of
 * people who will still be around next week to hand it on.
 *
 * There is no id field on the document. `id` here is the document id, the way
 * a response's is the uid. Nothing needs to query kit by anything but its
 * season.
 */
export interface KitItem {
	id: string;
	/** What it gets called out loud: "Match ball", "Blue vests". */
	name: string;
	kind: KitKind;
	/** Who has it right now. Always somebody on the season's roster. */
	holderUid: string;
	/**
	 * Who recorded the handover. Signed for the same reason a scoreline is:
	 * anybody in the squad can move an item, so a wrong one needs a face on it.
	 */
	updatedBy: string;
	updatedAt: string;
}

/**
 * A member's share of the season's cost, an extra's fee for one game, or what
 * somebody who joined partway through pays for the games that were left.
 *
 * `late` is its own kind rather than an `entry` with a smaller amount, because
 * it goes into the other pot. The bill was split over the squad that started
 * the season, so a late joiner's money is on top of it and goes where the
 * extras' does.
 */
export type DueKind = 'entry' | 'game' | 'late';

export type DueStatus = 'owing' | 'paid' | 'waived';

/**
 * The part of a due that does not depend on whether it has been settled.
 *
 * `amount` is frozen when the due is raised rather than read off the season,
 * which is the whole reason a due is a document instead of a calculation:
 * changing the fee in March must not re-price February, and an extra who is
 * later added to `memberUids` still owes for the games they played as an extra.
 */
export interface DueBase {
	id: string;
	uid: string;
	kind: DueKind;
	/** SEK, whole. Frozen at the moment the due was raised. */
	amount: number;
	/** Set on a `game` due, absent on an `entry` one. */
	gameId?: string;
	/** Why an admin raised or waived this one by hand. */
	note?: string;
	createdAt: string;
}

/** Nobody has marked it yet, so there is nothing to sign. */
export interface DueOwing {
	status: 'owing';
}

export interface DueSettled {
	status: 'paid' | 'waived';
	/** Who marked it, and when. Present exactly when it is settled. */
	settledAt: string;
	settledBy: string;
}

/**
 * A charge against one player, settled or not.
 *
 * A union rather than a `status` beside two optional fields, because that shape
 * admits a due marked paid that nobody signed and an owing due carrying a
 * settlement. `toDue` is the one place the stored document is narrowed into this.
 */
export type Due = DueBase & (DueOwing | DueSettled);

/**
 * What one player still owes a season, denormalised so a security rule can read
 * it. Function-owned: written only by `onDueWrite`, and the rules refuse every
 * client write.
 *
 * The document exists if and only if the player owes something. Existence is the
 * whole test, so the rule is an `exists()` and never has to parse a field, and a
 * settled-up player leaves no zero-valued document behind to go stale.
 */
export interface Debtor {
	uid: string;
	/**
	 * What they owe, and how many charges it is spread across. No screen reads
	 * either: the notice and the held button are drawn from the player's own
	 * charges, which land a trigger's round trip sooner. They are here so
	 * `onDueWrite` can tell a redelivery from a real change, and so somebody
	 * reading the collection can see what a mark is about without joining it
	 * back to the book.
	 */
	outstanding: number;
	charges: number;
	/**
	 * When the debt last moved, not when the trigger last ran. `onDueWrite`
	 * skips the write when the numbers come out the same, so a retried delivery
	 * leaves this alone.
	 */
	updatedAt: string;
	/**
	 * When a chase for this money last *reached* them, absent until one has.
	 *
	 * Written by `remindDebtors` and carried forward by `onDueWrite`, which
	 * otherwise overwrites the whole document. Reached rather than sent. It is
	 * stamped only when a push or an email got there, because the books show it
	 * as "chased two days ago" beside their name, and that has to be a claim
	 * about the player rather than about the admin's finger. A send that reached
	 * nobody is reported to the admin who pressed the button instead, while they
	 * are still looking at the screen.
	 *
	 * It goes with the mark. Settling up deletes the document, so nothing here
	 * survives into a debt somebody has not been chased about yet.
	 */
	remindedAt?: string;
}

/**
 * Something the group bought with the extras' money.
 *
 * There is no field saying which pot it came out of, because there is only one
 * pot it can come out of. The entry fees pay the season's bill and nothing else;
 * the extras' fees are the equipment money. An expense is therefore always
 * against the extras, and a field that can only hold one value is a field that
 * will eventually hold the wrong one.
 */
export interface Expense {
	id: string;
	/** What it bought: "Match ball", "Vests, set of 8". */
	description: string;
	/** SEK, whole. */
	amount: number;
	/** Civil date, `YYYY-MM-DD`. When the money left, not when it was recorded. */
	date: string;
	/**
	 * Who recorded it. Signed for the same reason a kit handover is: it is a
	 * claim about money, so a wrong one needs a face on it.
	 */
	createdBy: string;
	createdAt: string;
}

/**
 * One piece of the season's paperwork, kept so a player can claim the money
 * back from their employer.
 *
 * The document is the index and the bytes are somewhere else: the file sits in
 * Cloud Storage at `receiptObjectPath(seasonId, id)`, derived from the two ids
 * and nothing else, so there is no stored path here that could point at the
 * wrong object or at none. What is here is what a list has to draw without
 * fetching ten megabytes to do it.
 *
 * Readable by the season's squad and nobody else, the same audience as the
 * books, and written only by a season admin. Both halves are enforced twice,
 * once in `firestore.rules` for this document and once in `storage.rules` for
 * the object, which reads this season out of Firestore to decide.
 */
export interface Receipt {
	id: string;
	/** What it is, as an admin typed it: "Pitch invoice, spring 2026". */
	name: string;
	/** The stored object's type, one of `RECEIPT_CONTENT_TYPES`. Decides the extension a download lands with. */
	contentType: string;
	/** Bytes, as the upload reported them. Shown, never trusted for anything. */
	size: number;
	/**
	 * Who uploaded it. Signed for the same reason an expense is: a receipt is a
	 * claim about money, so a wrong one needs a face on it.
	 */
	uploadedBy: string;
	uploadedAt: string;
}

export interface GameCounts {
	membersIn: number;
	membersOut: number;
	extrasIn: number;
	extrasOut: number;
	/** Extras with `status: 'in'` that hold a confirmed spot. */
	extrasConfirmed: number;
	/** `membersIn + extrasConfirmed`, the headcount that actually matters. */
	playing: number;
}

export interface Game {
	id: string;
	seasonId: string;
	/** ISO 8601 UTC. */
	kickoff: string;
	/**
	 * `kickoff` as epoch milliseconds. Redundant on purpose: security rules have
	 * no way to parse an ISO 8601 string into an instant, so without a numeric
	 * mirror they cannot compare `request.time` against kickoff and the response
	 * deadline is unenforceable outside the UI. Kept in step by whoever writes
	 * `kickoff`.
	 */
	kickoffMillis: number;
	/** ISO 8601 UTC. */
	endsAt: string;
	venue: Venue;
	status: GameStatus;
	/** Overrides `Season.minPlayers` for this game only. */
	minPlayers?: number;
	/** Overrides any of `Season.balance` for this game only. */
	balance?: Partial<BalanceSettings>;
	/**
	 * Bumped by `onResponseWrite` every time the playing pool could have moved.
	 * The debounced team rebuild carries the generation it was queued for and
	 * drops itself if this has moved on, so a burst of answers collapses into a
	 * single run instead of one per response.
	 *
	 * Written only by the functions; client writes are rejected.
	 */
	teamsGeneration?: number;
	/**
	 * When the game's results were confirmed and the ratings applied. Set, the
	 * scoreboard is closed to everyone but a season admin, whose correction
	 * replays every rated game from here forward.
	 *
	 * Written only by the functions; client writes are rejected.
	 */
	resultFinalisedAt?: string;
	/**
	 * When the man-of-the-match vote closes, as epoch milliseconds. Set by the
	 * confirmation that opened it; **deleted** by the sweep that counts the
	 * votes, which is what takes the game out of that sweep's query for good.
	 *
	 * Milliseconds, and no ISO twin, for the reason `kickoffMillis` has one: a
	 * security rule cannot parse an instant, and the deadline is what the rule
	 * enforces. Nothing sorts on it, so the string half would be dead weight.
	 *
	 * Absent means the vote is shut. A game not yet confirmed and a game
	 * already decided are both closed, and the decision document says which.
	 *
	 * Written only by the functions; client writes are rejected.
	 */
	motmVotingUntilMillis?: number;
	/**
	 * Bumped by an admin tapping Reshuffle. Feeds the optimizer's seed, so the
	 * same pool re-rolls into a different, equally balanced, split. Admin
	 * writable, unlike `teamsGeneration`.
	 */
	reshuffleCount?: number;
	isOneOff: boolean;
	note?: string;
	cancelledReason?: string;
	/** Written only by the `onResponseWrite` function; client writes are rejected. */
	counts: GameCounts;
	/** Written only by the `onResponseWrite` function; client writes are rejected. */
	atRisk: boolean;
	/**
	 * Which `reminderHours` windows have already been pushed for this game, so a
	 * scheduled function that runs hourly doesn't nag people every hour.
	 * Written only by `sendReminders`; client writes are rejected.
	 */
	remindersSent?: number[];
	createdAt: string;
	createdBy: string;
}

/**
 * One player's answer for one game. The **absence** of this document is the
 * third state, "no response". Never write a placeholder.
 */
export interface GameResponse {
	uid: string;
	status: ResponseStatus;
	/** Snapshotted at write time; security rules check it against real membership. */
	role: PlayerRole;
	/**
	 * The season this answer is filed under, so a collection-group query can
	 * read a season's answers (or one player's) without a listener per game.
	 * Optional because answers written before it existed, and by an older
	 * bundle of the app, lack it. The rules refuse any other season's id.
	 */
	seasonId?: string;
	/**
	 * A season admin's decision on whether this extra holds a spot. Absent means
	 * undecided, which counts as *not* holding one. See `isConfirmed`.
	 * Confirmation stays derived rather than stored so no trigger has to write
	 * back to the document it fires on. Writable only by season admins.
	 */
	confirmOverride?: boolean;
	/**
	 * A season admin's report that they said they were coming and didn't turn
	 * up. Absent means nothing of the sort has been said, which is the ordinary
	 * case. This is never written `false`, it is deleted.
	 *
	 * Deliberately a mark *beside* the answer rather than a change to it. The
	 * whole point is that both facts stay legible at once: `status` still says
	 * In, because they said In, and this says the pitch disagreed. Rewriting
	 * them to `out` would file a no-show under the same heading as somebody who
	 * had the courtesy to say so.
	 *
	 * Only meaningful with `status: 'in'`, and only knowable from kick-off. See
	 * `canReportAbsence`. It moves nothing else: `counts` describes what people
	 * answered, the lineup is what the admin decides it is, and neither is a
	 * question anybody is still asking by the time this can be written.
	 *
	 * Unsigned, like `confirmOverride` beside it and unlike a scoreline or a kit
	 * handover. Those are writable by anybody who turned up, so a wrong one
	 * needs a face; this one is writable only by the season's admins, whom the
	 * season document already names.
	 */
	absent?: boolean;
	respondedAt: string;
	updatedAt: string;
	note?: string;
}

/**
 * Somebody following one game, at `seasons/{id}/games/{id}/watchers/{uid}`.
 *
 * The document id is the uid and its **presence** is the whole subscription,
 * the same third state responses and match scores use. Nothing writes a
 * `watching: false`; unfollowing deletes the document.
 *
 * Private to its owner the way a push token is, and for a softer version of the
 * same reason: no screen needs to know who is quietly keeping an eye on a game,
 * so nothing is gained by letting the group read it.
 */
export interface GameWatcher {
	uid: string;
	createdAt: string;
}

/**
 * One player's vote for man of the match, at
 * `seasons/{id}/games/{id}/motmVotes/{uid}`.
 *
 * The document id is the voter, so nobody holds two votes for one game and
 * changing your mind overwrites rather than stuffs the ballot. Absence is "has
 * not voted", the same third state a response uses, and withdrawing a vote
 * deletes the document.
 *
 * **Private to its owner**, like a watcher and for a firmer version of the same
 * reason: a running count visible while the vote is open turns an early lead
 * into a bandwagon. Nobody but the voter can read one until the sweep counts
 * them and publishes the totals on `TournamentMotm`.
 *
 * Voting for yourself is allowed. The group can be trusted to have an opinion
 * about that, and a rule against it is one more thing that can go wrong for a
 * player who genuinely was the best one out there.
 */
export interface MotmVote {
	uid: string;
	/** Who they picked. Always somebody in this game's lineup. */
	votedFor: string;
	votedAt: string;
}

/**
 * Who has voted so far, at `seasons/{id}/games/{id}/tournament/motmVoters`.
 *
 * Turnout, and deliberately nothing more: it says Anders has answered, never
 * who he answered with. That is what makes it publishable while the vote is
 * still running. The reason the votes themselves are sealed is that a visible
 * lead is a lead people fall in behind, and a list of names with no picks
 * attached offers nothing to fall in behind.
 *
 * Function-owned, like `counts` on the game and for the same reason: a client
 * cannot read anybody else's vote, so it cannot work this out for itself. The
 * absence of the document means nobody has voted yet, and `closeMotmVote`
 * deletes it as it publishes the totals, after which the turnout is the sum of
 * `TournamentMotm.counts` and this would be a second copy to keep in step.
 */
export interface TournamentMotmVoters {
	/** Every voter, by uid, sorted. Never who any of them picked. */
	uids: string[];
	updatedAt: string;
}

/**
 * The counted vote, at `seasons/{id}/games/{id}/tournament/motm`.
 *
 * Written only by the sweep that closes the vote, and its **existence** is what
 * says the counting has happened, which is why one is written even when nobody
 * voted, with no winners in it. "Nobody voted" is a decision; "not counted yet"
 * is not, and the two would otherwise look identical.
 *
 * Stored rather than re-tallied on demand because the ratings hang off it: a
 * replay reads this back exactly as a rewind reads `before` back, so the ladder
 * cannot quietly settle on a different answer than the one the app announced.
 */
export interface TournamentMotm {
	/** Everybody level on the most votes; empty when nobody voted. */
	winners: string[];
	/** Every player who got a vote, most first. Sums to the turnout. */
	counts: { uid: string; votes: number }[];
	/**
	 * Who voted, by uid, sorted. Never who any of them picked.
	 *
	 * The same list `TournamentMotmVoters` publishes while the vote runs, moved
	 * onto the record when the vote is counted, which is what lets the panel go
	 * on answering "who still hasn't voted" after the door shuts. That question
	 * does not stop being asked at the deadline: the group asks it about the
	 * week that just happened, and the counts alone say four people answered
	 * without saying which four.
	 *
	 * There is never a second copy of it. The live document is deleted as this
	 * one is written, so at any moment the list sits on whichever document
	 * describes the state the vote is in.
	 *
	 * The privacy line is the one the turnout has always held. Names with no
	 * picks attached give nobody a lead to fall in behind, which is the only
	 * reason the votes are sealed at all, and the tally this sits beside was
	 * published on purpose. The tail case is unchanged and still accepted. On a
	 * game where one person voted, knowing who voted and reading the totals
	 * identifies their pick.
	 *
	 * Optional because every game decided before this shipped has none. Absent
	 * means "not recorded", and the panel draws that as no turnout at all rather
	 * than as a lineup nobody in it voted. `backfill-motm-turnout` fills them
	 * in from the votes, which counting does not consume.
	 */
	voterUids?: string[];
	decidedAt: string;
}

/**
 * One squad for one game. `uids` is the whole squad; how many of them are on
 * the pitch at once depends on who they're playing. See `getSideSize`.
 */
export interface TournamentTeam {
	/** 0 = A, 1 = B … Stable for the life of the document. */
	index: number;
	uids: string[];
}

/**
 * Who last changed a lineup by hand, and when.
 *
 * Its **presence is the pin**: past this point the debounced rebuild leaves the
 * sheet alone, because an admin standing at the pitch moving people about knows
 * something the optimizer does not, and having the next person to tap Out undo
 * it is the whole failure this prevents. Reshuffle is the way back, since that
 * button already means "re-pick these teams", so it is allowed to.
 *
 * Signed for the same reason a scoreline and a kit handover are: a lineup
 * nobody recognises needs a face on it.
 */
export interface LineupEdit {
	by: string;
	at: string;
}

/**
 * The generated lineup, at `seasons/{id}/games/{id}/tournament/teams`.
 *
 * Written only by the `rebuildTeams` function and the callables that edit it by
 * hand, never by a client. It lives in a subcollection rather than on the game
 * document because it is rewritten on every response and the game document is
 * what the whole calendar subscribes to.
 */
export interface TournamentTeams {
	teams: TournamentTeam[];
	/** Ratings as they stood when this was built, for display and for replay. */
	elos: Record<string, number>;
	seed: number;
	/** The levers in force at build time, so an old lineup stays explicable. */
	settings: BalanceSettings;
	/** The `Game.teamsGeneration` this was built from. */
	generation: number;
	builtAt: string;
	/**
	 * Absent on a lineup the optimizer picked and nobody has touched, which is
	 * almost all of them. A rebuild writes the whole document, so it clears
	 * itself the moment the teams are picked again.
	 */
	edited?: LineupEdit;
}

/**
 * One played match, at `seasons/{id}/games/{id}/matches/{order}`.
 *
 * The document id **is** the fixture's position in the running order, so there
 * is nothing to generate and two people scoring the same match cannot create
 * two documents for it.
 *
 * **No match document at all means "not played yet"**, the same third state
 * responses use, and for the same reason: an unplayed match and a 0–0 draw are
 * different things, and a placeholder would make the standings claim a game
 * had been played before anybody kicked off.
 *
 * `teamA` and `teamB` are stored rather than re-derived from the fixture list,
 * so a lineup rebuilt after a score was entered can never silently reinterpret
 * it as a different match.
 */
export interface TournamentMatch {
	order: number;
	teamA: number;
	teamB: number;
	scoreA: number;
	scoreB: number;
	/** Who last touched it. Shown on the scoreboard so corrections have a face. */
	updatedBy: string;
	updatedAt: string;
}

/** What one game did to one player's rating. */
export interface RatingDelta {
	uid: string;
	before: number;
	after: number;
	delta: number;
	/**
	 * What the movement was actually read off: how much of its matches this
	 * player's team took, and how much it was expected to take.
	 *
	 * A match is scored half on the result and half on the share of the goals, as
	 * `getMatchScore` does it, so this is not a count of wins, and a 1-0 and a 5-0
	 * are different numbers.
	 *
	 * Here so a delta stays explicable after the fact without re-deriving the
	 * whole evening from the match list. "Your team took 70% and was expected to
	 * take 50%" is the entire answer to why two teams level on points moved
	 * together.
	 *
	 * Optional because a result confirmed before the rating read a rate has
	 * neither, and the number genuinely isn't recoverable for one: it was rated
	 * on finishing position. A replay writes them.
	 */
	rate?: number;
	expected?: number;
}

/**
 * A confirmed game, at `seasons/{id}/games/{id}/tournament/result`.
 *
 * Written only by the finalise functions. Holds the table and the rating
 * movement as they stood when confirmed, so the screen never has to recompute
 * a past game from ratings that have since moved on.
 */
export interface TournamentResult {
	standings: TeamStanding[];
	changes: RatingDelta[];
	finalisedAt: string;
	/** The admin who confirmed it, or `null` when the 24-hour sweep did. */
	finalisedBy: string | null;
}

/**
 * One game's rating movement, at `ratingLedger/{gameId}`.
 *
 * Top-level rather than under the season, because ratings are global and a
 * replay has to walk every rated game in kickoff order regardless of which
 * season it belonged to, because there is nothing season-scoped to iterate.
 *
 * `before` holds the exact rating each player carried into the game, `null`
 * where they had none at all. That is what makes a rewind exact: restoring a
 * stored document beats recomputing what a rating "must have been".
 */
export interface RatingLedgerEntry {
	seasonId: string;
	gameId: string;
	kickoff: string;
	kickoffMillis: number;
	finalisedAt: string;
	before: Record<string, PlayerRating | null>;
	after: Record<string, PlayerRating>;
	/**
	 * The Elo an unrated player was rated off for this game. `BASE_ELO` on
	 * anything rated since unrated meant 50; older entries hold the season
	 * average they were rated off at the time.
	 *
	 * Stored because `before: null` answers a different question. That field
	 * exists so a rewind can restore *nothing*, which is what somebody with no
	 * rating had, and it must keep meaning exactly that. But the game itself did
	 * not treat them as having nothing: it rated them from this number, and the
	 * result document's `changes` records the movement that produced. Without the
	 * seed here, every screen aggregating the ledger has to score a first
	 * appearance as no movement at all, and disagrees with the team sheet beside
	 * it, with a player and their teammates showing different numbers for the same
	 * ninety minutes.
	 *
	 * One number per entry rather than one per player, because it is one number:
	 * everybody unrated in a game seeds at the same average, and a per-player copy
	 * would be a second thing to keep in step for no extra fidelity.
	 *
	 * Absent on every entry written before it existed, and left off entirely when
	 * nobody in the game was unrated, since there is no seed to record when it was
	 * never reached for. `backfill-ledger-seed` fills in the historic entries that
	 * need one, from the result document the game was rated into.
	 */
	seedElo?: number;
	/**
	 * Where each player's team finished, 0-indexed and sharing on a tie.
	 *
	 * Here as well as in the result document so a season table is one query
	 * against this collection rather than two reads per game across the whole
	 * calendar, and it is genuinely part of what the game did to a player,
	 * which is what this entry records.
	 */
	positions: Record<string, number>;
	/**
	 * Which team each player was on, by the team's 0-indexed place in the lineup.
	 *
	 * Not derivable from `positions`, which is the whole reason it is here: that
	 * records where a team *finished*, shared on a tie, so two players level on 0
	 * may have been on the same team or on two teams that drew, and in a
	 * two-team game that ends level, everybody looks like a teammate. Anything
	 * asking who somebody actually played *with* needs this.
	 *
	 * Absent on every entry written before it existed. `backfill-ledger-teams`
	 * fills those in from the team sheet, which is safe because a confirmed
	 * game's lineup is never rebuilt.
	 */
	teams?: Record<string, number>;
	/**
	 * What each player's team took and was expected to take, per match played.
	 *
	 * A match is scored half on the result and half on the share of the goals, as
	 * `getMatchScore` does it, so a team that won everything 1-0 and one that won
	 * everything 5-0 are not the same number.
	 *
	 * Per player rather than per team for the same reason `positions` is: a
	 * career screen reads this collection and nothing else, and pairing these
	 * with `teams` to find your own would make that two lookups and a field that
	 * old entries may not have.
	 *
	 * Absent on every entry written before the rating read a rate, where the
	 * movement came from finishing position and there is no share to record.
	 * A replay writes them, so they arrive on history the first time the ladder
	 * is replayed rather than needing a backfill of their own.
	 */
	rate?: Record<string, number>;
	expected?: Record<string, number>;
	/**
	 * Who the group voted man of the match, if the vote had closed by the time
	 * this entry was written. Shared on a tie, like `positions`.
	 *
	 * Recorded here for the same reason positions are. It is part of what the
	 * game did to these players, and a career screen reads this collection and
	 * nothing else. The ratings do not come from it: they come from the decision
	 * document, which a replay re-reads. Absent on every entry written before a
	 * vote existed, and on any game confirmed while its vote was still open.
	 */
	motm?: string[];
}

/**
 * How one fixture ended. Which of its two sides took it, or neither.
 *
 * `'a'` and `'b'` are the fixture's own two sides, not team indices, so this
 * says nothing on its own about which bib played where. The names are picked to
 * make that obvious, since `scoreA` and `teamA` sit next to each other on the
 * match document and only one of them is a team.
 */
export type MatchOutcome = 'a' | 'b' | 'draw';

/** One row of the table. */
export interface TeamStanding {
	team: number;
	played: number;
	won: number;
	drawn: number;
	lost: number;
	goalsFor: number;
	goalsAgainst: number;
	goalDifference: number;
	points: number;
	/**
	 * 0-indexed finishing place. Teams that cannot be separated by any
	 * tie-break share a position, and `getActualWins` splits the rating between
	 * the places that tie covers rather than inventing a winner.
	 */
	position: number;
}

export const EMPTY_COUNTS: GameCounts = {
	membersIn: 0,
	membersOut: 0,
	extrasIn: 0,
	extrasOut: 0,
	extrasConfirmed: 0,
	playing: 0,
};

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
	reminders: true,
	gameChanges: true,
	newPlayers: true,
	motm: true,
	signupReplies: true,
	emailFallback: true,
};
