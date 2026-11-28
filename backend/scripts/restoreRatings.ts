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
 * Two things beyond the three collections, both on the game document, because
 * a result and the marker that says a game is confirmed have to agree. A reset
 * un-confirms a game whose scores were all cleared, so a restored result gets
 * its game marked confirmed again, or the hourly sweep would rate it a second
 * time. A result the restore deletes gets its game un-confirmed, the way a
 * replay clears one, so the sweep rates it afresh off the restored ladder.
 *
 * Refuses a file from another project, and, without `--force`, a backup older
 * than a confirmation: a game confirmed after the backup was taken would be
 * undone, and the refusal names those games. `--force` undoes them; the sweep
 * then confirms them again off the restored ratings.
 *
 * Runs under the ladder lock, so no confirmation or replay lands halfway
 * through. Not atomic across batches: if it stops partway, run it again with
 * the same file.
 *
 * Usage:
 *   pnpm --filter backend restore-ratings ~/frescati-backups/ratings-<project>-<time>.json --dry-run
 *   pnpm --filter backend restore-ratings ~/frescati-backups/ratings-<project>-<time>.json
 *   pnpm --filter backend restore-ratings <file> --force    # undo games confirmed since
 */

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { FieldValue } from 'firebase-admin/firestore';
import type { DocumentReference, Firestore, WriteBatch } from 'firebase-admin/firestore';
import type { Game, PlayerRating, RatingLedgerEntry } from '../../shared/types';
import { counted } from '../../shared/format';
import { chunksOf, commitInBatches } from '../src/lib/batch';
import { countSnapshot, describeCounts, expandHome, readRatingDocs, sameCounts } from './lib/ratingSnapshot';
import type { RatingSnapshot } from './lib/ratingSnapshot';
import { runScript, UsageError } from './lib/script';
import type { ScriptContext } from './lib/script';

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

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
		isRecord(parsed.counts);

	if (!looksRight) throw new UsageError(`${file} is not a backup-ratings file.`);

	const snapshot = parsed as unknown as RatingSnapshot;

	if (!sameCounts(countSnapshot(snapshot), snapshot.counts)) {
		throw new UsageError(`${file} does not hold what its own counts say. It has been cut short or edited.`);
	}

	return snapshot;
};

/** Everything a restore would change, worked out from the snapshot and what is there now. */
interface Plan {
	/** Live ledger entries confirmed after the backup, which the restore would undo. */
	late: RatingLedgerEntry[];
	ratings: { ref: DocumentReference; rating: PlayerRating | null }[];
	/** Users in the backup whose profile has since been deleted, left deleted. */
	gone: number;
	ledgerDeletes: DocumentReference[];
	resultDeletes: DocumentReference[];
	reconfirm: { ref: DocumentReference; finalisedAt: string }[];
	unconfirm: DocumentReference[];
}

/** The game a result document belongs to: `seasons/s/games/g/tournament/result`. */
const gameOf = (result: DocumentReference): DocumentReference => result.parent.parent as DocumentReference;

const readGames = async (db: Firestore, refs: DocumentReference[]): Promise<Map<string, Game>> => {
	const games = new Map<string, Game>();

	for (const chunk of chunksOf(refs, 30)) {
		if (chunk.length === 0) continue;
		for (const doc of await db.getAll(...chunk)) if (doc.exists) games.set(doc.ref.path, doc.data() as Game);
	}

	return games;
};

const planRestore = async (db: Firestore, snapshot: RatingSnapshot): Promise<Plan> => {
	const { users, ledger, results } = await readRatingDocs(db);
	const live = new Set(users.map(doc => doc.id));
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
			.filter(([uid]) => live.has(uid))
			.map(([uid, rating]) => ({ ref: db.doc(`users/${uid}`), rating })),
		...users
			.filter(doc => !backedUp.users.has(doc.id) && doc.get('rating') !== undefined)
			.map(doc => ({ ref: doc.ref, rating: null })),
	];

	const resultDeletes = results.filter(doc => !backedUp.results.has(doc.ref.path)).map(doc => doc.ref);

	const restored = Object.entries(snapshot.results).map(([path, result]) => ({ ref: db.doc(path), result }));
	const games = await readGames(db, [...restored.map(({ ref }) => gameOf(ref)), ...resultDeletes.map(gameOf)]);

	return {
		late: ledger.map(doc => doc.data() as RatingLedgerEntry).filter(entry => entry.finalisedAt > snapshot.takenAt),
		ratings,
		gone: Object.keys(snapshot.users).filter(uid => !live.has(uid)).length,
		ledgerDeletes: ledger.filter(doc => !backedUp.ledger.has(doc.id)).map(doc => doc.ref),
		resultDeletes,
		reconfirm: restored
			.filter(({ ref }) => {
				const game = games.get(gameOf(ref).path);
				return game !== undefined && !game.resultFinalisedAt;
			})
			.map(({ ref, result }) => ({ ref: gameOf(ref), finalisedAt: result.finalisedAt })),
		unconfirm: resultDeletes.map(gameOf).filter(ref => Boolean(games.get(ref.path)?.resultFinalisedAt)),
	};
};

const describeLate = (late: RatingLedgerEntry[]): string =>
	late.map(entry => `  ${entry.seasonId}/${entry.gameId}, kicked off ${entry.kickoff.slice(0, 10)}`).join('\n');

const refuseLateGames = (late: RatingLedgerEntry[], takenAt: string, force: boolean): void => {
	if (late.length === 0) return;

	const games = `${counted(late.length, 'game')} confirmed after this backup was taken at ${takenAt}:\n${describeLate(late)}`;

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
		`${counted(plan.reconfirm.length, 'game')} ${said('marked confirmed again', 'to mark confirmed again')}`,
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
		...plan.reconfirm.map(
			({ ref, finalisedAt }) =>
				(batch: WriteBatch) =>
					batch.update(ref, { resultFinalisedAt: finalisedAt, status: 'played' })
		),
		// What `clearGameRatings` does to a game it un-rates.
		...plan.unconfirm.map(
			ref => (batch: WriteBatch) =>
				batch.update(ref, { resultFinalisedAt: FieldValue.delete(), status: 'scheduled' })
		),
	]);

export const main = async ({ db, projectId, dryRun, args, flags }: ScriptContext) => {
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
