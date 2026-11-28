/**
 * Puts the rating data back exactly as a `backup-ratings` file has it.
 *
 * The undo for `replay-ratings --from-scratch`, and the reason to take a backup
 * before running that. Every ledger entry and result document in the file is
 * written back as it was, every profile gets the rating it had or loses the one
 * it did not, and every ledger entry and result the file does not have is
 * deleted. A managed Firestore export is the last resort behind this, for the
 * day the file itself is the problem.
 *
 * It writes the ledger directly rather than through `commitGameRatings`, which
 * every other ledger write goes through. That function rates a game; this puts
 * back what an earlier rating produced, and re-rating would be a different
 * answer from the one being restored.
 *
 * It also puts back `status` and `resultFinalisedAt` on every game the backup
 * saved them for, because a result and the marker that says a game is
 * confirmed have to agree. A reset un-confirms a game whose scores were all
 * cleared, and that comes back as it was. A confirmed game an admin later
 * cancelled is left cancelled by a reset, so writing its status back changes
 * nothing. A game the backup knew nothing of, whose result the restore
 * deletes, is un-confirmed the way a replay clears one, so the hourly sweep
 * rates it afresh off the restored ladder.
 *
 * Refuses a file from another project, and, without `--force`, a ledger that
 * has moved on since the backup: an entry the backup does not have, or one
 * confirmed again since. Restoring would undo those games, and the refusal
 * names them. `--force` undoes them and the sweep confirms them again, which
 * may set off again whatever else a confirmation sets off.
 *
 * Runs under the ladder lock, so no confirmation or replay lands halfway
 * through. Not atomic across batches: if it stops partway, run it again with
 * the same file.
 *
 * Usage:
 *   pnpm --filter backend restore-ratings ~/frescati-backups/ratings-<project>-<time>.json --dry-run
 *   pnpm --filter backend restore-ratings ~/frescati-backups/ratings-<project>-<time>.json
 *   pnpm --filter backend restore-ratings <file> --force    # undo games confirmed since, which
 *                                                           # the sweep then confirms again, side effects and all
 */

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { FieldValue } from 'firebase-admin/firestore';
import type { DocumentReference, Firestore, WriteBatch } from 'firebase-admin/firestore';
import type { PlayerRating, RatingLedgerEntry } from '../../shared/types';
import { counted } from '../../shared/format';
import { commitInBatches } from '../src/lib/batch';
import {
	countSnapshot,
	describeCounts,
	expandHome,
	gameOfResult,
	readGameStates,
	readRatingDocs,
	sameCounts,
} from './lib/ratingSnapshot';
import type { GameState, RatingSnapshot } from './lib/ratingSnapshot';
import { rejectUnknownFlags, runScript, UsageError } from './lib/script';
import type { ScriptContext } from './lib/script';

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const RESULT_PATH = /^seasons\/[^/]+\/games\/[^/]+\/tournament\/result$/;
const GAME_PATH = /^seasons\/[^/]+\/games\/[^/]+$/;

/**
 * Every key is a path the restore writes to, so a key that is not the shape of
 * one would put a document somewhere nothing reads it, or somewhere it does
 * damage. Checked before anything is written.
 */
const checkKeys = (file: string, { ledger, results, games }: RatingSnapshot): void => {
	const bad = (what: string, key: string) => new UsageError(`${file} has ${what} under ${JSON.stringify(key)}.`);

	for (const key of Object.keys(results)) if (!RESULT_PATH.test(key)) throw bad('a result', key);
	for (const key of Object.keys(games)) if (!GAME_PATH.test(key)) throw bad('a game', key);

	for (const [key, entry] of Object.entries(ledger)) {
		if (!isRecord(entry) || entry.gameId !== key) throw bad('a ledger entry for another game', key);
	}
};

const readSnapshotFile = (file: string): RatingSnapshot => {
	let parsed: unknown;

	try {
		parsed = JSON.parse(readFileSync(file, 'utf8'));
	} catch (error) {
		throw new UsageError(`Cannot read ${file}: ${(error as Error).message}`);
	}

	const looksRight =
		isRecord(parsed) &&
		typeof parsed.takenAt === 'string' &&
		typeof parsed.projectId === 'string' &&
		isRecord(parsed.users) &&
		isRecord(parsed.ledger) &&
		isRecord(parsed.results) &&
		isRecord(parsed.games) &&
		isRecord(parsed.counts);

	if (!looksRight) throw new UsageError(`${file} is not a backup-ratings file.`);

	const snapshot = parsed as unknown as RatingSnapshot;

	if (!sameCounts(countSnapshot(snapshot), snapshot.counts)) {
		throw new UsageError(`${file} does not hold what its own counts say. It has been cut short or edited.`);
	}

	checkKeys(file, snapshot);

	return snapshot;
};

/** Everything a restore would change, worked out from the snapshot and what is there now. */
interface Plan {
	/** Live ledger entries the backup does not have as they are, which the restore would undo. */
	late: RatingLedgerEntry[];
	ratings: { ref: DocumentReference; rating: PlayerRating | null }[];
	/** Users in the backup whose profile has since been deleted, left deleted. */
	gone: number;
	ledgerDeletes: DocumentReference[];
	resultDeletes: DocumentReference[];
	/** Games whose confirmation state differs from the backup's, with what to put back. */
	games: { ref: DocumentReference; state: GameState }[];
	/** Games the backup knew nothing of, losing their result: un-confirmed so the sweep rates them again. */
	unconfirm: DocumentReference[];
}

/**
 * A live entry the backup does not hold as it stands. Compared by identity
 * rather than by clock: the backup's `takenAt` comes from whichever laptop ran
 * it and `finalisedAt` from the server, and a replay, the reset included,
 * carries `finalisedAt` through unchanged, so only a real confirmation trips it.
 */
const isLate = (snapshot: RatingSnapshot, entry: RatingLedgerEntry, id: string): boolean =>
	!Object.prototype.hasOwnProperty.call(snapshot.ledger, id) || snapshot.ledger[id].finalisedAt !== entry.finalisedAt;

const planRestore = async (db: Firestore, snapshot: RatingSnapshot): Promise<Plan> => {
	const { users, ledger, results } = await readRatingDocs(db);
	const present = new Set(users.map(doc => doc.id));
	// Sets rather than `in`, which would also find `constructor` on any object.
	const backedUp = {
		users: new Set(Object.keys(snapshot.users)),
		ledger: new Set(Object.keys(snapshot.ledger)),
		results: new Set(Object.keys(snapshot.results)),
	};

	// A profile that has gone stays gone: `update` rather than `set`, so a
	// restore cannot bring back a player `forget-player` removed. A profile
	// created since the backup had no rating then, so it has none now.
	const ratings = [
		...Object.entries(snapshot.users)
			.filter(([uid]) => present.has(uid))
			.map(([uid, rating]) => ({ ref: db.doc(`users/${uid}`), rating })),
		...users
			.filter(doc => !backedUp.users.has(doc.id) && doc.get('rating') !== undefined)
			.map(doc => ({ ref: doc.ref, rating: null })),
	];

	const resultDeletes = results.filter(doc => !backedUp.results.has(doc.ref.path)).map(doc => doc.ref);

	const saved = Object.entries(snapshot.games);
	const savedPaths = new Set(saved.map(([path]) => path));
	const orphaned = resultDeletes.map(ref => gameOfResult(ref.path)).filter(path => !savedPaths.has(path));
	const live = await readGameStates(db, [...saved.map(([path]) => path), ...orphaned]);

	return {
		late: ledger
			.filter(doc => isLate(snapshot, doc.data() as RatingLedgerEntry, doc.id))
			.map(doc => doc.data() as RatingLedgerEntry),
		ratings,
		gone: Object.keys(snapshot.users).filter(uid => !present.has(uid)).length,
		ledgerDeletes: ledger.filter(doc => !backedUp.ledger.has(doc.id)).map(doc => doc.ref),
		resultDeletes,
		// A game deleted since stays deleted, so only one that is still there.
		games: saved
			.filter(([path, state]) => {
				const now = live.get(path);
				return now && (now.status !== state.status || now.resultFinalisedAt !== state.resultFinalisedAt);
			})
			.map(([path, state]) => ({ ref: db.doc(path), state })),
		unconfirm: orphaned.filter(path => Boolean(live.get(path)?.resultFinalisedAt)).map(path => db.doc(path)),
	};
};

const describeLate = (late: RatingLedgerEntry[]): string =>
	late.map(entry => `  ${entry.seasonId}/${entry.gameId}, kicked off ${entry.kickoff.slice(0, 10)}`).join('\n');

const refuseLateGames = (late: RatingLedgerEntry[], takenAt: string, force: boolean): void => {
	if (late.length === 0) return;

	const games = `${counted(late.length, 'game')} confirmed since this backup was taken at ${takenAt}:\n${describeLate(late)}`;

	const them = late.length === 1 ? 'it' : 'them';

	if (!force) throw new UsageError(`${games}\nRestoring would undo ${them}. Add --force to do that anyway.`);

	console.log(`${games}\nUndoing ${them}, as --force asked. The hourly sweep confirms ${them} again.\n`);
};

const printPlan = (snapshot: RatingSnapshot, plan: Plan, dryRun: boolean): void => {
	const said = (done: string, todo: string) => (dryRun ? todo : done);
	const cleared = plan.ratings.filter(({ rating }) => rating === null).length;

	for (const line of [
		`${counted(Object.keys(snapshot.ledger).length, 'ledger entry', 'ledger entries')} ${said('written', 'to write')}`,
		`${counted(Object.keys(snapshot.results).length, 'result')} ${said('written', 'to write')}`,
		`${counted(plan.ratings.length - cleared, 'rating')} ${said('set', 'to set')}`,
		`${counted(cleared, 'rating')} ${said('removed', 'to remove')}`,
		`${counted(plan.ledgerDeletes.length, 'ledger entry', 'ledger entries')} ${said('deleted', 'to delete')}`,
		`${counted(plan.resultDeletes.length, 'result')} ${said('deleted', 'to delete')}`,
		`${counted(plan.games.length, 'game state')} ${said('put back', 'to put back')}`,
		`${counted(plan.unconfirm.length, 'game')} ${said('marked unconfirmed', 'to mark unconfirmed')}`,
	]) {
		console.log(`  ${line}`);
	}

	if (plan.gone > 0) console.log(`  ${counted(plan.gone, 'user')} in the backup no longer there, left alone`);
};

const applyPlan = (db: Firestore, snapshot: RatingSnapshot, plan: Plan): Promise<void> =>
	commitInBatches(db, [
		...Object.entries(snapshot.ledger).map(
			([gameId, entry]) =>
				(batch: WriteBatch) =>
					batch.set(db.doc(`ratingLedger/${gameId}`), entry)
		),
		...Object.entries(snapshot.results).map(
			([path, result]) =>
				(batch: WriteBatch) =>
					batch.set(db.doc(path), result)
		),
		...plan.ratings.map(
			({ ref, rating }) =>
				(batch: WriteBatch) =>
					batch.update(ref, { rating: rating ?? FieldValue.delete() })
		),
		...plan.ledgerDeletes.map(ref => (batch: WriteBatch) => batch.delete(ref)),
		...plan.resultDeletes.map(ref => (batch: WriteBatch) => batch.delete(ref)),
		...plan.games.map(
			({ ref, state }) =>
				(batch: WriteBatch) =>
					batch.update(ref, {
						status: state.status ?? FieldValue.delete(),
						resultFinalisedAt: state.resultFinalisedAt ?? FieldValue.delete(),
					})
		),
		// What `clearGameRatings` does to a game it un-rates.
		...plan.unconfirm.map(
			ref => (batch: WriteBatch) =>
				batch.update(ref, { resultFinalisedAt: FieldValue.delete(), status: 'scheduled' })
		),
	]);

export const main = async ({ db, projectId, dryRun, args, flags }: ScriptContext) => {
	rejectUnknownFlags(flags, ['--force']);

	if (args.length !== 1) throw new UsageError('Name the backup to restore, e.g.  restore-ratings <file> --dry-run');

	const file = resolve(expandHome(args[0]));
	const snapshot = readSnapshotFile(file);
	const force = flags?.has('--force') ?? false;

	if (snapshot.projectId !== projectId) {
		throw new UsageError(`${file} is a backup of ${snapshot.projectId}, not ${projectId}. Nothing restored.`);
	}

	console.log(`Restoring the backup taken at ${snapshot.takenAt}:`);
	for (const line of describeCounts(snapshot.counts)) console.log(`  ${line}`);
	console.log('');

	const restore = async (): Promise<void> => {
		const plan = await planRestore(db, snapshot);

		refuseLateGames(plan.late, snapshot.takenAt, force);
		printPlan(snapshot, plan, dryRun);

		if (dryRun) {
			console.log('\nDry run, nothing written.');
			return;
		}

		await applyPlan(db, snapshot, plan);
		console.log('\nDone.');
	};

	// A dry run only reads, so it has no need of the lock and no business
	// holding up a confirmation somebody is waiting on.
	if (dryRun) return restore();

	// Imported here rather than at the top: the module reaches for a Firestore
	// handle as it loads, and `runScript` has only just initialised the app.
	const { withLadderLock } = await import('../src/lib/ladderLock');

	const done = await withLadderLock(async () => {
		await restore();
		return true;
	});

	if (done === null) throw new UsageError('The ladder is busy, try again in a minute.');
};

if (require.main === module) runScript(main);
