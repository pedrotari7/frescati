import { readFileSync } from 'fs';
import { join } from 'path';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { BATCH_LIMIT, chunksOf } from '../../src/lib/batch';

/**
 * The forty lines every one-shot script opened with.
 *
 * Resolving the project, initialising the app, parsing `--dry-run`, saying
 * which database is about to be touched, and turning a missing credential into
 * the one sentence that fixes it, none of that is what any of these scripts is
 * about, and all of it was copied into nine of them. `resolveProjectId` was
 * byte-identical in all nine; `whoami` had its own weaker version that read
 * `.firebaserc` unguarded, which is exactly the drift this prevents.
 *
 * Importing `src/lib/batch` is safe from here because that module imports only
 * types, nothing in it reaches for a Firestore handle at load, so no app is
 * needed before `runScript` has made one.
 */

export interface ScriptContext {
	db: Firestore;
	projectId: string;
	/** `--dry-run` was passed: work out the plan, print it, write nothing. */
	dryRun: boolean;
	/** Positional arguments, with every `--flag` removed. */
	args: string[];
	/** Every `--flag` except `--dry-run`, which has its own field. Absent counts as none. */
	flags?: ReadonlySet<string>;
}

/**
 * A script called wrongly, rather than one that failed.
 *
 * Printed as its message alone with no stack, because a usage line followed by
 * a JavaScript trace reads as a crash in the tool rather than a typo in the
 * command.
 */
export class UsageError extends Error {}

/**
 * Refuse any flag a script does not take, naming it.
 *
 * Without this a typo is simply not seen: `--fromscratch` would run a plain
 * replay and `--forse` a restore that refuses to force, each doing something
 * other than what was asked without a word. `--dry-run` is never in `flags`,
 * so it needs no listing.
 */
export const rejectUnknownFlags = (flags: ReadonlySet<string> | undefined, known: readonly string[]): void => {
	const unknown = [...(flags ?? [])].filter(flag => !known.includes(flag));

	if (unknown.length > 0) {
		const takes = known.length > 0 ? `Takes ${[...known, '--dry-run'].join(', ')}.` : 'Takes --dry-run only.';
		throw new UsageError(`Unknown flag ${unknown.join(', ')}. ${takes}`);
	}
};

/**
 * Application-default credentials from `gcloud` carry no project, unlike a
 * service account key, so read it from the same place the CLI does.
 */
const resolveProjectId = (): string => {
	if (process.env.GOOGLE_CLOUD_PROJECT) return process.env.GOOGLE_CLOUD_PROJECT;

	const firebaserc = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '.firebaserc'), 'utf8'));
	const projectId = firebaserc?.projects?.default;

	if (!projectId) throw new Error('No project id in .firebaserc and GOOGLE_CLOUD_PROJECT is unset.');

	return projectId;
};

/**
 * The failures worth a sentence instead of a stack trace. Everything else is a
 * genuine bug and gets the full object.
 */
const explain = (error: { code?: string; message?: string }): string | null => {
	if (error instanceof UsageError) return error.message;

	// Both scripts that look somebody up by email can produce this, and neither
	// can do anything about it. Worded for both: `set-admin` used to say "before
	// you can promote them" and `whoami`, which only reads, said nothing at all.
	if (error.code === 'auth/user-not-found') {
		return 'No such user. They need to sign into the app at least once first.';
	}

	if (error.message?.includes('Could not load the default credentials')) {
		return 'No credentials. Run:  gcloud auth application-default login';
	}

	return null;
};

/**
 * Whether these requests have to name a project to bill.
 *
 * Credentials from `gcloud auth application-default login` are a person's, and
 * a person is not a project, so Google has nothing to charge the call against.
 * The Identity Toolkit API refuses to serve until it is told what to charge,
 * which is what `GOOGLE_CLOUD_QUOTA_PROJECT` answers.
 *
 * A key already carries its project, so naming one tells Google nothing it did
 * not know, and it is not free. The name goes out as `x-goog-user-project`,
 * which is a request to spend that project's quota, and spending it needs
 * `serviceusage.services.use`. This used to be set for everybody, under a
 * comment calling that harmless. It is what broke `deploy-cors` in CI: the
 * deploy service account holds `roles/storage.admin` and may read and write
 * the bucket, but the header asked it for a permission nothing else in the
 * deploy needs, and the 403 came back naming serviceusage rather than storage,
 * so it read as the wrong bug.
 */
const needsQuotaProject = (): boolean => {
	const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;

	if (!keyFile) return true;

	try {
		return JSON.parse(readFileSync(keyFile, 'utf8'))?.type === 'authorized_user';
	} catch {
		// Missing, or not JSON. `applicationDefault()` is about to fail on the
		// same file with a better message, and guessing wrong here only picks
		// a header.
		return false;
	}
};

/**
 * Run a script body against an initialised app.
 *
 * The banner goes out before the body rather than after, deliberately: these
 * scripts delete accounts and rewrite ledgers, and "which database am I
 * pointed at" is a question worth answering before the writing starts rather
 * than in the summary line afterwards.
 */
export const runScript = (main: (context: ScriptContext) => Promise<void>): void => {
	const run = async () => {
		const projectId = resolveProjectId();

		if (needsQuotaProject()) process.env.GOOGLE_CLOUD_QUOTA_PROJECT ??= projectId;

		initializeApp({ credential: applicationDefault(), projectId });

		const emulator = process.env.FIRESTORE_EMULATOR_HOST;
		console.log(`${projectId}${emulator ? ` (emulator at ${emulator})` : ''}\n`);

		await main({
			db: getFirestore(),
			projectId,
			dryRun: process.argv.includes('--dry-run'),
			args: process.argv.slice(2).filter(argument => !argument.startsWith('--')),
			flags: new Set(
				process.argv.slice(2).filter(argument => argument.startsWith('--') && argument !== '--dry-run')
			),
		});
	};

	run().catch((error: { code?: string; message?: string }) => {
		const sentence = explain(error);

		console.error(sentence ?? error);
		process.exit(1);
	});
};

/**
 * Apply a pile of single-document updates, reporting progress as it goes.
 *
 * The progress line is the point. These run against the real project over a
 * home connection, and a backfill that prints nothing for ninety seconds is
 * indistinguishable from one that has hung.
 *
 * `BATCH_LIMIT` is 400 rather than the 500 four of these scripts each declared
 * for themselves. Both are under Firestore's cap; sharing one number is worth
 * more than the occasional extra round trip.
 */
export const applyUpdates = async (
	db: Firestore,
	updates: { ref: DocumentReference; data: Record<string, unknown> }[],
	verb = 'wrote'
): Promise<void> => {
	let done = 0;

	for (const chunk of chunksOf(updates, BATCH_LIMIT)) {
		const batch = db.batch();

		for (const { ref, data } of chunk) batch.update(ref, data);

		await batch.commit();

		done += chunk.length;
		console.log(`  ${verb} ${done}/${updates.length}`);
	}
};
