/**
 * Writes every piece of rating data to a JSON file, so a reset can be undone.
 *
 * Run immediately before `replay-ratings --from-scratch`. That reset throws
 * away every rating the group has, and nothing in the app can work the old
 * ones out again; `restore-ratings` with this file can. It holds every
 * profile's rating (and which profiles had none), every ledger entry and every
 * result document. A managed Firestore export taken by hand is the last resort
 * behind it, for anything this file does not cover.
 *
 * The file is written outside the repo and only readable by you, because it
 * holds every player's uid. A directory inside the repo is refused, so it can
 * never be committed by accident.
 *
 * Once written, it is read back and its contents counted again, so a file cut
 * short by a full disk is caught here rather than on the day it is needed.
 *
 * Usage:
 *   pnpm --filter backend backup-ratings                # into ~/frescati-backups
 *   pnpm --filter backend backup-ratings ~/Desktop/x    # somewhere else
 *
 * Credentials as for every other script: `gcloud auth application-default
 * login`, or GOOGLE_APPLICATION_CREDENTIALS pointing at a key.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { countSnapshot, describeCounts, expandHome, readRatingSnapshot, sameCounts } from './lib/ratingSnapshot';
import type { RatingSnapshot } from './lib/ratingSnapshot';
import { runScript, UsageError } from './lib/script';
import type { ScriptContext } from './lib/script';

const DEFAULT_DIR = '~/frescati-backups';

/** The repo this script lives in, found from the file rather than from wherever it was run. */
const REPO_ROOT = resolve(__dirname, '..', '..');

/**
 * Resolve symlinks as far as the path exists, so a link into the repo counts as
 * the repo. The directory itself may not exist yet.
 */
const realpathAsFarAsExists = (path: string): string =>
	existsSync(path) ? realpathSync(path) : join(realpathAsFarAsExists(dirname(path)), basename(path));

const isInside = (parent: string, child: string): boolean => {
	const between = relative(parent, child);

	return between === '' || (between !== '..' && !between.startsWith(`..${sep}`) && !isAbsolute(between));
};

export const main = async ({ db, projectId, args }: ScriptContext) => {
	if (args.length > 1) throw new UsageError('One directory at most, e.g.  backup-ratings ~/frescati-backups');

	const dir = resolve(expandHome(args[0] ?? DEFAULT_DIR));

	if (isInside(realpathAsFarAsExists(REPO_ROOT), realpathAsFarAsExists(dir))) {
		throw new UsageError(`${dir} is inside the repo. A backup holds every uid, so write it somewhere else.`);
	}

	const snapshot = await readRatingSnapshot(db, projectId);
	const file = join(dir, `ratings-${projectId}-${snapshot.takenAt.replace(/[:.]/g, '-')}.json`);

	mkdirSync(dir, { recursive: true, mode: 0o700 });
	// `wx` so a second backup in the same millisecond fails rather than replacing the first.
	writeFileSync(file, JSON.stringify(snapshot, null, '\t'), { mode: 0o600, flag: 'wx' });

	const written = JSON.parse(readFileSync(file, 'utf8')) as RatingSnapshot;

	if (!sameCounts(countSnapshot(written), snapshot.counts)) {
		throw new Error(`${file} does not read back as what was written. Do not rely on it.`);
	}

	console.log(`Backed up to ${file}`);
	for (const line of describeCounts(snapshot.counts)) console.log(`  ${line}`);
};

if (require.main === module) runScript(main);
