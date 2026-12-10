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
 * field back. One of them loading in a hidden tab after a run finds no stamp
 * to keep and writes the time it loaded, a little fresher than the truth,
 * which the next run copies across; that fades as the old copies update. Each
 * run copies only a stamp newer than the one in presence and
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
import type { DocumentSnapshot, Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import type { Presence } from '../../shared/types';
import { runScript } from './lib/script';
import type { ScriptContext } from './lib/script';

/** The gRPC codes a write refused by its precondition comes back with. */
const ALREADY_EXISTS = 6;
const FAILED_PRECONDITION = 9;

/** False when somebody wrote the document after we read it, rather than throwing. */
const unlessMovedOn = (write: Promise<unknown>): Promise<boolean> =>
	write.then(
		() => true,
		(error: { code?: number }) => {
			if (error.code === ALREADY_EXISTS || error.code === FAILED_PRECONDITION) return false;
			throw error;
		}
	);

/**
 * One profile's stamp, copied if it is the newer one and then cleared.
 *
 * Every write is conditional on the document being as we read it. A copy of the
 * app still writes both of these, and a stamp that lands between the read and
 * the write is a newer visit: overwriting presence with ours would move it
 * backwards, and deleting the profile field would lose one nobody had copied.
 * Either way the profile is left for the next run, which reads it afresh.
 */
const moveStamp = async (
	db: Firestore,
	profile: QueryDocumentSnapshot,
	presence: DocumentSnapshot | undefined
): Promise<'moved' | 'cleared' | 'skipped'> => {
	const visit: Presence = { uid: profile.id, lastSeenAt: profile.get('lastSeenAt') as string };
	const current = presence?.get('lastSeenAt') as string | undefined;

	// ISO 8601 in UTC sorts as text, which is how the app writes every stamp.
	const newer = current === undefined || current < visit.lastSeenAt;

	if (newer) {
		const ref = db.doc(`presence/${visit.uid}`);
		const copied = await unlessMovedOn(
			presence?.exists ? ref.update({ ...visit }, { lastUpdateTime: presence.updateTime! }) : ref.create(visit)
		);

		if (!copied) return 'skipped';
	}

	const cleared = await unlessMovedOn(
		profile.ref.update({ lastSeenAt: FieldValue.delete() }, { lastUpdateTime: profile.updateTime })
	);

	if (!cleared) return 'skipped';

	return newer ? 'moved' : 'cleared';
};

export const main = async ({ db, dryRun }: ScriptContext) => {
	const [users, presence] = await Promise.all([db.collection('users').get(), db.collection('presence').get()]);

	const stamped = users.docs.filter(doc => typeof doc.get('lastSeenAt') === 'string');
	const known = new Map(presence.docs.map(doc => [doc.id, doc]));

	const moving = stamped.filter(doc => {
		const current = known.get(doc.id)?.get('lastSeenAt') as string | undefined;

		return current === undefined || current < (doc.get('lastSeenAt') as string);
	});

	console.log(
		`${users.size} profiles, ${stamped.length} still carrying a visit stamp, ${moving.length} newer than presence.`
	);

	if (stamped.length === 0) {
		console.log('Nothing to do.');
		return;
	}

	if (dryRun) {
		for (const doc of moving.slice(0, 10)) console.log(`  would copy ${doc.id} -> ${doc.get('lastSeenAt')}`);
		if (moving.length > 10) console.log(`  ...and ${moving.length - 10} more`);
		console.log(`  would clear the stamp off ${stamped.length} profiles`);
		console.log('\nDry run, nothing written.');
		return;
	}

	// One profile at a time rather than in batches. A batch fails whole when one
	// precondition does, and there are a few dozen profiles, not thousands.
	// Presence before the profile, so a run that dies halfway has only ever
	// copied a stamp, never deleted one it had not yet copied.
	const tally = { moved: 0, cleared: 0, skipped: 0 };

	for (const profile of stamped) tally[await moveStamp(db, profile, known.get(profile.id))]++;

	console.log(`  copied ${tally.moved}, cleared ${tally.moved + tally.cleared}`);

	if (tally.skipped > 0) {
		console.log(`\n${tally.skipped} changed while this ran and were left alone. Run it again to pick them up.`);
		return;
	}

	console.log('\nDone. No profile carries a visit stamp any more.');
};

// Only when run as a command, so a test can import `main` and drive it
// against the emulators without `runScript` reaching for real credentials.
if (require.main === module) runScript(main);
