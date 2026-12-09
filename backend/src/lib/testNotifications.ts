import { HttpsError } from 'firebase-functions/v2/https';
import type { AnyNotification, GameNotificationContext, PushPayload } from '../../../shared/notifications';
import { buildDueRaisedPush, buildDuesPush, buildGamePush, buildNewPlayerPush } from '../../../shared/notifications';
import { formatGameWhen } from '../../../shared/format';
import type { SignupNotification } from '../../../shared/debug';
import { SAMPLE_CHARGE, SAMPLE_DEBT, buildSignupSample, isSignupNotification } from '../../../shared/debug';
import { getGame, getMostRecentActiveSeasonId, getSeason } from './data';
import { requireId } from './ids';

/**
 * Builds the payload for a debug send. Shared by `sendTestPush` and
 * `sendTestEmail` so a hand-triggered notification is built exactly the same
 * way regardless of which channel it goes out on, and there is one place that
 * decides what a test send looks like rather than two that could drift.
 *
 * `newPlayer` stands `sender` in as the newcomer, sending it as if they had
 * just signed up themselves is the only honest way to see what an admin gets,
 * short of creating an account to throw away. `availability` borrows them the
 * same way, as the player whose answer moved, and `motmResult` as the player
 * the group picked.
 *
 * Those live here rather than in `buildTestContext` because they describe the
 * sender, not the game: that one answers "which game is this about", and
 * folding a name into it would make it answer two questions.
 *
 * `newPlayer` resolves its own deep link through `getMostRecentActiveSeasonId`
 * rather than the caller's `seasonId`. The debug screen's season picker is
 * for the game kinds, and a test send is only honest if it deep-links exactly
 * where the real trigger would.
 *
 * `duesReminder`, `dueRaised` and the sign-up kinds need the picker, since
 * all are about a named season rather than a game, and all invent their
 * figures rather than borrowing the sender's. An admin testing the copy is
 * rarely somebody the books say owes anything.
 */
/** The kinds whose deep link is the team sheet rather than the game page. */
const ON_THE_TEAM_SHEET: AnyNotification[] = ['motm', 'motmResult'];

type SeasonBound = 'duesReminder' | 'dueRaised' | SignupNotification;

const isSeasonBound = (kind: AnyNotification): kind is SeasonBound =>
	kind === 'duesReminder' || kind === 'dueRaised' || isSignupNotification(kind);

/**
 * The kinds with no stand-in for a missing season. The game kinds all have one,
 * and theirs links to `/seasons` and still reads. These are entirely *about* a
 * named season, and both halves worth testing, the name in the body and the
 * deep link, need a real one to point at.
 */
const buildSeasonBoundPayload = async (
	kind: SeasonBound,
	sender: { uid: string; displayName: string },
	seasonId?: string,
	gameId?: string
): Promise<PushPayload> => {
	const season = seasonId ? await getSeason(seasonId) : null;

	if (!season) throw new HttpsError('not-found', 'Pick a season to test this notification.');

	if (isSignupNotification(kind)) return buildSignupSample(kind, season.id, season.name, sender);

	if (kind === 'duesReminder') {
		return buildDuesPush({ seasonId: season.id, seasonName: season.name, ...SAMPLE_DEBT, blocked: true });
	}

	// The picked game only for the tag, since that is all the real send uses
	// it for. The same stand-in id `buildTestContext` uses stands in here, so
	// two test sends still replace each other rather than stacking up.
	return buildDueRaisedPush({
		seasonId: season.id,
		seasonName: season.name,
		gameId: gameId ?? 'sample',
		...SAMPLE_CHARGE,
		blocked: true,
	});
};

export const buildTestPayload = async (
	kind: AnyNotification,
	{ sender, seasonId, gameId }: { sender: { uid: string; displayName: string }; seasonId?: string; gameId?: string }
): Promise<PushPayload> => {
	// Both optional, a test send without a season is a real case, but either one
	// that arrives is about to become part of a path.
	if (seasonId) requireId(seasonId, 'That is not a season id.');
	if (gameId) requireId(gameId, 'That is not a game id.');

	if (kind === 'newPlayer') return buildNewPlayerPush({ ...sender, seasonId: await getMostRecentActiveSeasonId() });

	if (isSeasonBound(kind)) return buildSeasonBoundPayload(kind, sender, seasonId, gameId);

	const context = await buildTestContext(seasonId, gameId);

	return buildGamePush(kind, {
		...context,
		// The vote and its result both live on the team sheet rather than the
		// game page, so a test send has to land there too. Same reasoning as
		// `newPlayer` resolving its own deep link: a test that opens somewhere
		// else is a test of something else. Only when a real game was named; the
		// stand-in context has no team sheet to point at.
		...(ON_THE_TEAM_SHEET.includes(kind) && seasonId && gameId ? { url: `${context.url}/tournament` } : {}),
		who: sender.displayName,
		winners: [sender.displayName],
		// Stated rather than left to the builder's default, so a test send
		// goes down the same path a real one does. The vote count has nothing
		// real to derive from. A game that has not been voted on has no totals,
		// and reading a decision back would test the read rather than the copy,
		// so it is a plausible number, chosen odd enough to be recognisable as
		// the stand-in it is.
		availability: 'in',
		votes: 5,
	});
};

/**
 * Real game if one was named, a plausible stand-in otherwise.
 *
 * Worth the two reads: a payload carrying a real deep link is the only way to
 * test what the notification does when tapped, including the service worker's
 * "I'm in" action handing `?respond=in` back to the app.
 */
const buildTestContext = async (seasonId?: string, gameId?: string): Promise<GameNotificationContext> => {
	if (!seasonId || !gameId) {
		return { when: 'Tue 1 Sep · 19:00', url: '/seasons', gameId: 'sample', shortBy: 2, playing: 6 };
	}

	const [season, game] = await Promise.all([getSeason(seasonId), getGame(seasonId, gameId)]);

	if (!season || !game) throw new HttpsError('not-found', 'That game no longer exists.');

	const minimum = game.minPlayers ?? season.minPlayers;

	return {
		when: formatGameWhen(game.kickoff, season.slot.timezone),
		url: `/s/${seasonId}/g/${gameId}`,
		gameId,
		cancelledReason: game.cancelledReason,
		// The real trigger only fires while `playing < minimum`, so a shortfall
		// is never zero in the wild. Flooring it at one keeps the test message
		// reading like the real one when the game happens to be well subscribed.
		shortBy: Math.max(1, minimum - (game.counts?.playing ?? 0)),
		playing: game.counts?.playing ?? 0,
	};
};
