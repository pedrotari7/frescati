/**
 * Moves the visit stamp off every profile and into `presence/{uid}`.
 *
 * `lastSeenAt` used to live on `users/{uid}`, which every client listens to in
 * full, so each visit re-sent that profile to every phone in the group and
 * told all of them when the person was last on. The app now stamps
 * `presence/{uid}`, readable by its owner and the app admins only. This carries
 * across what the old field still holds and then deletes it.
 *
 * A stamp presence already holds wins when it is later. That is a copy of the
 * app that has updated and written there directly, and the one on the profile
 * can only be older, so copying it would move somebody's last visit backwards.
 *
 * Safe to rerun, and worth rerunning a while after deploy. The security rules
 * still accept `lastSeenAt` on a profile, because an installed copy of the app
 * from before the move writes it on sign-in, and refusing it would fail that
 * sign-in outright. Until those copies have updated, they keep putting the
 * field back. Each run copies only a stamp newer than the one in presence and
 * clears whatever it finds, so running it again does no harm.
 *
 * Usage:
 *   pnpm --filter backend backfill-presence
 *   pnpm --filter backend backfill-presence --dry-run
 *
 * Credentials, in order of preference:
 *   1. `gcloud auth application-default login` (no key file on disk)
 *   2. GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
 */

import { FieldValue } from 'firebase-admin/firestore';
import type { WriteBatch } from 'firebase-admin/firestore';
import type { Presence } from '../../shared/types';
import { commitInBatches } from '../src/lib/batch';
import { applyUpdates, runScript } from './lib/script';
import type { ScriptContext } from './lib/script';

export const main = async ({ db, dryRun }: ScriptContext) => {
	const [users, presence] = await Promise.all([db.collection('users').get(), db.collection('presence').get()]);

	const stamped = users.docs.filter(doc => typeof doc.get('lastSeenAt') === 'string');
	const known = new Map(presence.docs.map(doc => [doc.id, doc.get('lastSeenAt') as string | undefined]));

	// ISO 8601 in UTC sorts as text, which is how the app writes every stamp.
	const moving: Presence[] = stamped
		.map(doc => ({ uid: doc.id, lastSeenAt: doc.get('lastSeenAt') as string }))
		.filter(({ uid, lastSeenAt }) => {
			const current = known.get(uid);

			return current === undefined || current < lastSeenAt;
		});

	console.log(
		`${users.size} profiles, ${stamped.length} still carrying a visit stamp, ${moving.length} newer than presence.`
	);

	if (stamped.length === 0) {
		console.log('Nothing to do.');
		return;
	}

	if (dryRun) {
		for (const { uid, lastSeenAt } of moving.slice(0, 10)) console.log(`  would copy ${uid} -> ${lastSeenAt}`);
		if (moving.length > 10) console.log(`  ...and ${moving.length - 10} more`);
		console.log(`  would clear the stamp off ${stamped.length} profiles`);
		console.log('\nDry run, nothing written.');
		return;
	}

	// Presence first, so a run that dies halfway has only ever copied a stamp,
	// never deleted one it had not yet copied.
	await commitInBatches(
		db,
		moving.map(visit => (batch: WriteBatch) => batch.set(db.doc(`presence/${visit.uid}`), visit))
	);
	console.log(`  copied ${moving.length}`);

	await applyUpdates(
		db,
		stamped.map(doc => ({ ref: doc.ref, data: { lastSeenAt: FieldValue.delete() } })),
		'cleared'
	);

	console.log('\nDone. No profile carries a visit stamp any more.');
};

// Only when run as a command, so a test can import `main` and drive it
// against the emulators without `runScript` reaching for real credentials.
if (require.main === module) runScript(main);
