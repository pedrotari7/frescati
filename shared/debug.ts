import type { AnyNotification, PushPayload } from './notifications';
import { buildRecapReadyPush, buildSeasonConfirmedPush, buildSignupPush, buildSignupReplyPush } from './notifications';

/**
 * The deliberate failures an app admin can fire from the debug screen.
 *
 * Shared because the callable and its client wrapper both name them, and a
 * union that drifted would fail as an `invalid-argument` at the worst possible
 * moment, while somebody is trying to work out whether error reporting works.
 *
 * Frontend-only kinds are *not* here: the backend never sees them, so they live
 * next to the buttons that raise them.
 */

/**
 * Each of these exercises a different path through `backend/src/lib/sentry.ts`,
 * and the three together are what proves the wiring rather than just one lucky
 * case.
 */
export type BackendErrorKind =
	/** Thrown out of the handler. `instrument` reports it, then rethrows. */
	| 'throw'
	/**
	 * Also thrown, and deliberately **not** reported. An `HttpsError` is a
	 * decision the code made, not a fault. This is the only way to check that
	 * filter is working, and it is the one worth checking: if it broke, the
	 * inbox would fill with the authorization layer behaving correctly and stop
	 * being read.
	 */
	| 'httpsError'
	/**
	 * Reported via `reportError` and then swallowed, exactly as the sweeps do.
	 * The call returns successfully. The whole point is that a failure
	 * reaches Sentry from a request that looked completely fine.
	 */
	| 'swallowed';

export const BACKEND_ERROR_KINDS: BackendErrorKind[] = ['throw', 'httpsError', 'swallowed'];

/**
 * What a test chase claims somebody owes.
 *
 * Invented, the way the debug screen's vote count is, and for the same reason.
 * The real figures come off a `debtors` mark, an admin trying the copy out on
 * themselves rarely has one, and reading theirs back would test the read rather
 * than the wording. A member's share of a five-figure season across a couple of
 * charges, which is the shape of a real one.
 *
 * Shared because two places need the same numbers. `buildTestPayload` sends
 * with them, and `duesReminder` is the first kind whose *title* interpolates,
 * so the debug screen's unsent row has to build its placeholder from them too
 * or the row would relabel itself the moment the send came back.
 */
export const SAMPLE_DEBT = { outstanding: 1735, charges: 2 };

/**
 * What a test bill claims somebody has just been charged.
 *
 * Invented for the reason `SAMPLE_DEBT` is, and the date as well as the amount,
 * because this title interpolates both. The season's real `perGame` was the
 * tempting alternative and is the wrong one: the debug screen labels an unsent
 * row from here, so a figure read off the season would make the row relabel
 * itself the moment the send came back. `when` is the same stand-in date
 * `buildTestContext` uses for a game nobody picked.
 */
export const SAMPLE_CHARGE = { amount: 70, when: 'Tue 1 Sep' };

/**
 * The kinds about a season starting or ending rather than a game or the books.
 * The name is from before the recap joined them; what they share is that a test
 * send needs a season and no game.
 */
export type SignupNotification = 'signupOpen' | 'signupReminder' | 'signupReply' | 'seasonConfirmed' | 'recapReady';

export const isSignupNotification = (kind: AnyNotification): kind is SignupNotification =>
	kind === 'signupOpen' ||
	kind === 'signupReminder' ||
	kind === 'signupReply' ||
	kind === 'seasonConfirmed' ||
	kind === 'recapReady';

/**
 * What a test send of a sign-up kind says, with invented figures for the reason
 * `SAMPLE_DEBT` is invented: the debug screen labels an unsent row from the same
 * builder, and a real season's fee would make the row relabel itself the moment
 * a send came back.
 */
export const buildSignupSample = (
	kind: SignupNotification,
	seasonId: string,
	seasonName: string,
	sender: { uid: string; displayName: string } = { uid: '', displayName: '' }
): PushPayload => {
	if (kind === 'recapReady') return buildRecapReadyPush({ seasonId, seasonName });

	// Sent as if the sender had just said yes, the way `newPlayer` sends as if
	// they had just joined, with made-up totals.
	if (kind === 'signupReply') {
		return buildSignupReplyPush({ seasonId, seasonName, ...sender, reply: 'yes', yes: 14, no: 3 });
	}

	return kind === 'seasonConfirmed'
		? buildSeasonConfirmedPush({ seasonId, seasonName, share: 1736, swish: '0701234567', blocked: true })
		: buildSignupPush(kind, { seasonId, seasonName, closesOn: '1 Dec' });
};
