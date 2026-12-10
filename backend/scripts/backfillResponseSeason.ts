/**
 * Stamps every response with the season it belongs to, filling it in where it
 * is missing and correcting it where it disagrees with the path.
 *
 * Responses live under seasons/{id}/games/{id}/responses, so the season was
 * always recoverable from where a document sits. The field exists so a
 * collection-group query can filter on it, and a query only sees the documents
 * that carry it. Until this has run, the season-scoped reads miss every answer
 * written before the field existed.
 *
 * Each update fires `onResponseWrite`. Filling in a missing season is a stamp-only
 * change, which the trigger recognises and ignores. Correcting a wrong one is not,
 * so that game is recounted and a team rebuild is queued, which on a played game
 * with no confirmed result and no hand-edited lineup can re-pick or clear the
 * lineup. None are expected, because the field is new and always written from the
 * path. The report counts them apart so a non-zero number can be looked at first.
 *
 * A response deleted mid-run fails its batch with NOT_FOUND. Rerunning recovers.
 *
 * Safe to run repeatedly: responses that already carry the right season are skipped.
 *
 * Usage:
 *   pnpm --filter backend backfill-response-season
 *   pnpm --filter backend backfill-response-season --dry-run
 *
 * Credentials, in order of preference:
 *   1. `gcloud auth application-default login` (no key file on disk)
 *   2. GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
 */

import { applyUpdates, runScript } from './lib/script';
import type { ScriptContext } from './lib/script';

export const main = async ({ db, dryRun }: ScriptContext) => {
	// Collection group: responses live under every game of every season.
	const responses = await db.collectionGroup('responses').get();

	// responses -> game doc -> games collection -> season doc
	const stale = responses.docs.flatMap(doc => {
		const game = doc.ref.parent.parent;
		const season = game?.parent.parent;
		if (game?.parent.id !== 'games' || season?.parent.id !== 'seasons') return [];
		const seasonId = season.id;

		return (doc.data() as { seasonId?: string }).seasonId === seasonId
			? []
			: [{ ref: doc.ref, seasonId, has: 'seasonId' in doc.data() }];
	});

	const wrong = stale.filter(item => item.has).length;
	const missing = stale.length - wrong;

	console.log(`${responses.size} responses: ${missing} missing a season, ${wrong} filed under the wrong one.`);

	if (stale.length === 0) {
		console.log('Nothing to do.');
		return;
	}

	if (dryRun) {
		for (const { ref, seasonId } of stale.slice(0, 10)) {
			console.log(`  would set ${ref.path} -> ${seasonId}`);
		}
		if (stale.length > 10) console.log(`  ...and ${stale.length - 10} more`);
		console.log('\nDry run, nothing written.');
		return;
	}

	await applyUpdates(
		db,
		stale.map(({ ref, seasonId }) => ({ ref, data: { seasonId } }))
	);

	console.log('\nDone. Every response now names its season.');
};

// Only when run as a command, so a test can import `main` and drive it
// against the emulators without `runScript` reaching for real credentials.
if (require.main === module) runScript(main);
