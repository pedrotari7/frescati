import { getFunctions } from 'firebase-admin/functions';
import { logger } from 'firebase-functions';
import { db, REGION } from './firebase';
import { runTeamRebuild } from './rebuild';
import type { TeamRebuildTask } from './rebuild';
import { reportError } from './sentry';

/**
 * Queueing for the debounced team rebuild.
 *
 * Teams are re-picked whenever the playing pool moves, which during a burst of
 * answers on a Sunday evening means half a dozen changes in a minute. Rebuilding
 * on each one would be six full optimiser runs to produce five lineups nobody
 * ever saw.
 *
 * So each change queues a rebuild a few seconds out, carrying the generation it
 * was queued for. The handler drops itself if the game has moved on since,
 * meaning a burst leaves several queued tasks but only the last one does any
 * work. Cheaper than cancelling, and it needs no coordination.
 */

export const TEAM_REBUILD_QUEUE = 'rebuildTeams';

export type { TeamRebuildTask };

/**
 * Queues are addressed by resource name, and the region has to be part of it.
 * `taskQueue`'s second argument is an extension id, not a location, so passing
 * the region there would silently look for the queue in the default region and
 * never find it.
 */
const queueName = `locations/${REGION}/functions/${TEAM_REBUILD_QUEUE}`;

/**
 * Long enough to swallow a flurry of answers, short enough that somebody who
 * taps In and opens the teams screen sees themselves on it.
 */
const DEBOUNCE_SECONDS = 10;

/**
 * Shorter locally. The debounce still collapses a burst of taps, but nobody
 * testing a change wants to sit and count to ten every time they answer.
 */
const EMULATOR_DEBOUNCE_SECONDS = 2;

const isEmulated = (): boolean => process.env.FUNCTIONS_EMULATOR === 'true';

/**
 * Queue a rebuild.
 *
 * Never throws: a lineup that rebuilds late is a nuisance, whereas a throw here
 * would fail the response trigger and take the headcount down with it.
 *
 * **Cloud Tasks has no emulator.** Left alone, every local rebuild would fail
 * to queue and the teams screen would stay empty however many people answered,
 * which makes the whole tournament half of the app untestable against a local
 * database. So locally the same work runs in-process on the same kind of delay.
 * A timer rather than a queue means a rebuild is lost if the emulator restarts
 * mid-debounce; the next answer queues another, and it is a development
 * database.
 */
export const enqueueTeamRebuild = async (task: TeamRebuildTask): Promise<void> => {
	if (isEmulated()) {
		setTimeout(() => {
			// `{ error }` alone serialises an Error as `{}`, which is how a real
			// bug in here spent a while looking like an empty warning.
			runTeamRebuild(task).catch(error =>
				logger.warn('Local team rebuild failed', {
					...task,
					error: error instanceof Error ? error.stack : error,
				})
			);
		}, EMULATOR_DEBOUNCE_SECONDS * 1000);

		return;
	}

	try {
		await getFunctions()
			.taskQueue<TeamRebuildTask>(queueName)
			.enqueue(task, { scheduleDelaySeconds: DEBOUNCE_SECONDS });
	} catch (error) {
		// A misconfigured queue (wrong region, IAM, quota) would otherwise fail
		// every rebuild forever with nothing but a log line nobody is watching,
		// exactly the class of swallowed failure `reportError` exists for.
		reportError('Could not queue a team rebuild', { ...task }, error);
	}
};

/**
 * Bump a game's generation and say what it became, or `null` when the game has
 * gone. The race-free bump a script needs: it has no task queue to hand the
 * rebuild to and runs it in-process instead.
 */
export const bumpTeamsGeneration = async (seasonId: string, gameId: string): Promise<number | null> => {
	const gameRef = db.doc(`seasons/${seasonId}/games/${gameId}`);

	return db.runTransaction(async transaction => {
		const gameSnap = await transaction.get(gameRef);

		if (!gameSnap.exists) return null;

		const next = ((gameSnap.data() as { teamsGeneration?: number }).teamsGeneration ?? 0) + 1;
		transaction.update(gameRef, { teamsGeneration: next });

		return next;
	});
};
