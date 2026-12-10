import { readFileSync } from 'fs';
import { join } from 'path';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import {
	arrayUnion,
	collection,
	collectionGroup,
	deleteDoc,
	deleteField,
	doc,
	getDoc,
	getDocs,
	increment,
	query,
	setDoc,
	updateDoc,
	where,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-frescati';
const SEASON = 'season-1';
const GAME = 'game-1';
const LOCKED_GAME = 'game-locked';

const APP_ADMIN = 'app-admin';
const SEASON_ADMIN = 'season-admin';
const MEMBER = 'member-1';
const OTHER_MEMBER = 'member-2';
const EXTRA = 'extra-1';

let testEnv: RulesTestEnvironment;

const authed = (uid: string, claims?: Record<string, unknown>) => testEnv.authenticatedContext(uid, claims).firestore();

const seasonDoc = () => `seasons/${SEASON}`;
const gameDoc = () => `seasons/${SEASON}/games/${GAME}`;
const lockedGameDoc = () => `seasons/${SEASON}/games/${LOCKED_GAME}`;
const responseDoc = (uid: string) => `seasons/${SEASON}/games/${GAME}/responses/${uid}`;
const lockedResponseDoc = (uid: string) => `seasons/${SEASON}/games/${LOCKED_GAME}/responses/${uid}`;

const aGame = (kickoff: string, endsAt: string) => ({
	seasonId: SEASON,
	kickoff,
	// Rules can't parse ISO 8601, so the deadline is enforced against this.
	kickoffMillis: Date.parse(kickoff),
	endsAt,
	venue: { name: 'Frescati IP' },
	status: 'scheduled',
	isOneOff: false,
	counts: { membersIn: 0, membersOut: 0, extrasIn: 0, extrasOut: 0, extrasConfirmed: 0, playing: 0 },
	atRisk: true,
	createdAt: '2026-08-01T00:00:00.000Z',
	createdBy: SEASON_ADMIN,
});

/**
 * A first answer as the client writes one. Stamped now, because the rules hold
 * a self-written `respondedAt` to within an hour of the write.
 */
const aResponse = (uid: string, role: 'member' | 'extra', extras: Record<string, unknown> = {}) => {
	const now = new Date().toISOString();

	return { uid, status: 'in', role, respondedAt: now, updatedAt: now, ...extras };
};

beforeAll(async () => {
	testEnv = await initializeTestEnvironment({
		projectId: PROJECT_ID,
		firestore: { rules: readFileSync(join(__dirname, '..', 'firestore.rules'), 'utf8') },
	});
});

afterAll(async () => {
	await testEnv.cleanup();
});

beforeEach(async () => {
	await testEnv.clearFirestore();

	await testEnv.withSecurityRulesDisabled(async context => {
		const db = context.firestore();

		await setDoc(doc(db, seasonDoc()), {
			id: SEASON,
			name: 'Autumn 2026',
			status: 'active',
			startDate: '2026-09-01',
			endDate: '2026-12-15',
			venue: { name: 'Frescati IP' },
			slot: { weekday: 2, time: '19:00', durationMinutes: 90, timezone: 'Europe/Stockholm' },
			minPlayers: 10,
			responseDeadlineHours: 24,
			reminderHours: [72, 24],
			memberUids: [MEMBER, OTHER_MEMBER, SEASON_ADMIN],
			adminUids: [SEASON_ADMIN],
			createdAt: '2026-08-01T00:00:00.000Z',
			createdBy: APP_ADMIN,
		});

		// A week out, so it is comfortably outside the season's 24 hour deadline
		// and answering it is still open. Relative to now for the same reason the
		// locked game below is: pinned to a date, every open-response test in
		// this file stopped testing anything the morning that date arrived.
		const open = new Date(Date.now() + 7 * 86_400_000);
		await setDoc(doc(db, gameDoc()), aGame(open.toISOString(), new Date(open.getTime() + 5_400_000).toISOString()));

		// Kicks off in an hour, so it is already inside the season's 24h
		// response deadline. Relative to now, not a fixed date, so the suite
		// doesn't quietly stop testing the locked path once that date passes.
		const soon = new Date(Date.now() + 3_600_000);
		await setDoc(
			doc(db, lockedGameDoc()),
			aGame(soon.toISOString(), new Date(soon.getTime() + 5_400_000).toISOString())
		);
	});
});

describe('users', () => {
	it('lets anyone signed in read profiles, for rosters and the member picker', async () => {
		await assertSucceeds(getDoc(doc(authed(EXTRA), `users/${MEMBER}`)));
	});

	it('blocks anonymous reads', async () => {
		await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), `users/${MEMBER}`)));
	});

	it('lets a user create their own profile', async () => {
		await assertSucceeds(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: MEMBER, displayName: 'A', isAppAdmin: false })
		);
	});

	// Every roster draws this as an image for everybody who opens it, so a URL
	// of the user's own choosing would log the whole group's addresses.
	it('takes an avatar only from where avatars actually come from', async () => {
		const withPhoto = (photoURL: string) =>
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				photoURL,
			});

		await assertFails(withPhoto('https://tracker.example.com/pixel.gif'));
		await assertFails(withPhoto('https://lh3.googleusercontent.com.example.com/a'));
		await assertFails(withPhoto('http://localhost:3000/anything/else'));
		await assertSucceeds(withPhoto('https://lh3.googleusercontent.com/a/ACg8ocK=s96-c'));
		await assertSucceeds(withPhoto('http://localhost:3000/dev-avatars/anna.svg'));
	});

	it('stops a user granting themselves the admin badge on create', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: MEMBER, displayName: 'A', isAppAdmin: true })
		);
	});

	it('stops a user promoting themselves later', async () => {
		await setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: MEMBER, displayName: 'A', isAppAdmin: false });

		await assertFails(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { isAppAdmin: true }));
	});

	it('lets a user remember which recaps they have watched, and nobody else', async () => {
		await setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: MEMBER, displayName: 'A', isAppAdmin: false });

		await assertSucceeds(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { recapsWatched: arrayUnion(SEASON) }));
		await assertFails(updateDoc(doc(authed(EXTRA), `users/${MEMBER}`), { recapsWatched: arrayUnion('another') }));

		// Read by every roster screen through one listener, so it is bounded and it is a list.
		await assertFails(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { recapsWatched: 'all of them' }));
		const tooMany = Array.from({ length: 201 }, (_, index) => `season-${index}`);
		await assertFails(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { recapsWatched: tooMany }));
	});

	// `set-admin` promotes by uid and can land before the person has ever written
	// a profile, leaving a doc holding nothing but `isAppAdmin`. Their next
	// sign-in has to be able to fill in the rest, or they stay nameless forever.
	it('lets a user complete a profile that set-admin left half-written', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), { isAppAdmin: true });
		});

		await assertSucceeds(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: MEMBER, displayName: 'A' }, { merge: true })
		);
	});

	it('lets a user fill in a profile that has no isAppAdmin field yet', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), { uid: MEMBER });
		});

		await assertSucceeds(
			setDoc(
				doc(authed(MEMBER), `users/${MEMBER}`),
				{ uid: MEMBER, displayName: 'A', isAppAdmin: false },
				{ merge: true }
			)
		);
	});

	it('stops a user smuggling the admin badge into a half-written profile', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), { uid: MEMBER });
		});

		await assertFails(
			setDoc(
				doc(authed(MEMBER), `users/${MEMBER}`),
				{ uid: MEMBER, displayName: 'A', isAppAdmin: true },
				{ merge: true }
			)
		);
	});

	// The bug this guards: a merge that only refreshed the display fields left a
	// half-written doc with no `uid`, so every sign-in was denied, silently.
	it('rejects a profile write that leaves the doc with no uid', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), { isAppAdmin: true });
		});

		await assertFails(setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { displayName: 'A' }, { merge: true }));
	});

	it('stops a user dropping the uid off their profile', async () => {
		await setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: MEMBER, displayName: 'A', isAppAdmin: false });

		await assertFails(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: 'someone-else' }));
	});

	it("stops a user writing someone else's profile", async () => {
		await assertFails(
			setDoc(doc(authed(EXTRA), `users/${MEMBER}`), { uid: MEMBER, displayName: 'hacked', isAppAdmin: false })
		);
	});

	// Every signed-in user can read every profile, so contact details must not
	// live in one. Walking seasons for memberUids and fetching those profiles is
	// enough to harvest the lot, which is why restricting `list` alone wouldn't
	// have been the fix.
	it('stops a new profile carrying an email', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				email: 'member.one@example.com',
			})
		);
	});

	it('stops an email being added to an existing profile', async () => {
		await setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: MEMBER, displayName: 'A', isAppAdmin: false });

		await assertFails(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { email: 'member.one@example.com' }));
	});

	// Profiles written before the field moved out still have one. Refusing those
	// outright would deny their owner's next sign-in, so they stay writable,
	// they just can't keep the address.
	it('lets a legacy profile be updated, and clears the email as it goes', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				email: 'member.one@example.com',
			});
		});

		await assertSucceeds(
			setDoc(
				doc(authed(MEMBER), `users/${MEMBER}`),
				{ uid: MEMBER, displayName: 'A', email: deleteField() },
				{ merge: true }
			)
		);
	});

	it('stops a legacy email being changed rather than removed', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				email: 'member.one@example.com',
			});
		});

		await assertFails(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { email: 'someone.else@example.com' }));
	});

	it('rejects fields the profile schema does not have', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				junk: 'y'.repeat(50_000),
			})
		);
	});

	it('rejects a display name nobody could have typed', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A'.repeat(101),
				isAppAdmin: false,
			})
		);
	});

	// The rating is what team selection and the ladder are built on, and this
	// document is writable by the person it describes, so it has to be frozen
	// explicitly, not merely left off the allowlist.
	it('stops a user rating themselves on create', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				rating: { elo: 2000, games: 99, updatedAt: '2026-08-01T00:00:00.000Z' },
			})
		);
	});

	it('stops a user rating themselves later', async () => {
		await setDoc(doc(authed(MEMBER), `users/${MEMBER}`), { uid: MEMBER, displayName: 'A', isAppAdmin: false });

		await assertFails(
			updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				rating: { elo: 2000, games: 99, updatedAt: '2026-08-01T00:00:00.000Z' },
			})
		);
	});

	it('stops a user editing the rating a function gave them', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				rating: { elo: 1000, games: 6, updatedAt: '2026-08-01T00:00:00.000Z' },
			});
		});

		await assertFails(
			updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				rating: { elo: 2000, games: 6, updatedAt: '2026-08-01T00:00:00.000Z' },
			})
		);
	});

	it('stops a user deleting a rating they do not like', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				rating: { elo: 820, games: 9, updatedAt: '2026-08-01T00:00:00.000Z' },
			});
		});

		await assertFails(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { rating: deleteField() }));
	});

	// A rated player still has to be able to change their name and their
	// notification settings. The freeze must not lock them out of their own
	// profile the way an unguarded equality check would.
	it('lets a rated user still edit the rest of their profile', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				rating: { elo: 1120, games: 8, updatedAt: '2026-08-01T00:00:00.000Z' },
			});
		});

		await assertSucceeds(updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { displayName: 'Anders' }));
	});

	// The stamp lives in `presence/{uid}` now, but an installed copy of the app
	// from before the move still writes it here, on sign-in and on every return
	// to the foreground. Refusing the field would fail that sign-in outright, so
	// it stays allowed until those copies have updated themselves.
	it('still takes a visit stamped on the profile by an older copy of the app', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				lastSeenAt: '2026-08-01T00:00:00.000Z',
			});
		});

		await assertSucceeds(
			updateDoc(doc(authed(MEMBER), `users/${MEMBER}`), { lastSeenAt: '2026-08-12T19:00:00.000Z' })
		);
		await assertFails(updateDoc(doc(authed(EXTRA), `users/${MEMBER}`), { lastSeenAt: '2026-08-12T19:00:00.000Z' }));
	});

	it('keeps push tokens private to their owner', async () => {
		await assertSucceeds(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}/pushTokens/tok`), { token: 'tok', createdAt: 'now' })
		);
		await assertFails(getDoc(doc(authed(EXTRA), `users/${MEMBER}/pushTokens/tok`)));
	});

	// Every send reads the whole collection, and nobody but the owner can see
	// what is parked in it.
	it('keeps a push token to the shape the app writes', async () => {
		const tokenDoc = (id: string) => doc(authed(MEMBER), `users/${MEMBER}/pushTokens/${id}`);

		await assertFails(setDoc(tokenDoc('tok'), { token: 'other', createdAt: 'now' }));
		await assertFails(setDoc(tokenDoc('tok'), { token: 'tok', createdAt: 'now', junk: 'y'.repeat(50_000) }));
		await assertFails(setDoc(tokenDoc('tok'), { token: 'tok', userAgent: 'y'.repeat(501) }));
		await assertFails(setDoc(tokenDoc('t'.repeat(513)), { token: 't'.repeat(513) }));
		await assertSucceeds(setDoc(tokenDoc('tok'), { token: 'tok', createdAt: 'now', userAgent: 'Safari' }));
		await assertSucceeds(deleteDoc(tokenDoc('tok')));
	});

	// The device notes the admin notification screen reads. Self-reported, so
	// the rules only bound them, there is nothing here to authorize against.
	it('lets a user record what they are opening the app on', async () => {
		await assertSucceeds(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				client: { platform: 'ios', lastStandaloneAt: '2026-08-06T09:00:00.000Z' },
			})
		);
	});

	// Somebody who has never opened it installed simply has no timestamp, the
	// same third state a missing response document means.
	it('accepts client notes with no standalone timestamp', async () => {
		await assertSucceeds(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				client: { platform: 'desktop' },
			})
		);
	});

	// `client` is a map, so the profile allowlist stops at its edge. Without a
	// shape check of its own it would be an unbounded payload hung off a
	// document every signed-in user can read.
	it('rejects junk nested inside the client notes', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				client: { platform: 'ios', payload: 'y'.repeat(50_000) },
			})
		);
	});

	it('rejects an oversized platform', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				client: { platform: 'i'.repeat(21) },
			})
		);
	});

	it('stops one user writing client notes onto somebody else', async () => {
		await assertFails(
			setDoc(doc(authed(EXTRA), `users/${MEMBER}`), {
				uid: MEMBER,
				displayName: 'A',
				isAppAdmin: false,
				client: { platform: 'ios' },
			})
		);
	});

	// The same reasoning as `client`, and the last map on this document without
	// it: every roster screen holds one live listener over the whole `users`
	// collection, so anything parked here is downloaded by everybody, over and
	// over.
	const aProfile = (notificationPrefs: unknown) => ({
		uid: MEMBER,
		displayName: 'A',
		isAppAdmin: false,
		notificationPrefs,
	});

	it('accepts every notification switch', async () => {
		await assertSucceeds(
			setDoc(
				doc(authed(MEMBER), `users/${MEMBER}`),
				aProfile({
					reminders: true,
					gameChanges: false,
					newPlayers: true,
					motm: true,
					signupReplies: false,
					emailFallback: false,
				})
			)
		);
	});

	// Absent means opted in everywhere this is read, so a profile written before
	// a preference existed must not be locked out of every future write.
	it('accepts a partial map, and a profile with no preferences at all', async () => {
		await assertSucceeds(setDoc(doc(authed(MEMBER), `users/${MEMBER}`), aProfile({ reminders: false })));
		await assertSucceeds(setDoc(doc(authed(MEMBER), `users/${MEMBER}`), aProfile({})));
	});

	it('rejects junk nested inside the notification preferences', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), aProfile({ reminders: true, payload: 'y'.repeat(50_000) }))
		);
		await assertFails(
			setDoc(doc(authed(MEMBER), `users/${MEMBER}`), aProfile({ nested: { anything: { at: { all: [1, 2] } } } }))
		);
	});

	it('rejects a switch that is not a boolean', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), `users/${MEMBER}`), aProfile({ reminders: 'yes please' })));
		await assertFails(setDoc(doc(authed(MEMBER), `users/${MEMBER}`), aProfile({ emailFallback: 1 })));
		await assertFails(setDoc(doc(authed(MEMBER), `users/${MEMBER}`), aProfile({ signupReplies: 'off' })));
	});
});

describe("an admin's Swish number", () => {
	const paymentDoc = (uid: string) => `users/${uid}/private/payment`;
	const aNumber = (swish: unknown) => ({ swish, updatedAt: '2026-11-23T10:00:00.000Z' });

	beforeEach(async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), paymentDoc(SEASON_ADMIN)), aNumber('0701234567'));
		});
	});

	// Every profile is readable by the whole group, so the number lives in a
	// document of its own. Its owner and the app admins are the only readers.
	it('is read by its owner and the app admins, and by nobody else', async () => {
		await assertSucceeds(getDoc(doc(authed(SEASON_ADMIN), paymentDoc(SEASON_ADMIN))));
		await assertSucceeds(getDoc(doc(authed(APP_ADMIN, { admin: true }), paymentDoc(SEASON_ADMIN))));
		await assertFails(getDoc(doc(authed(MEMBER), paymentDoc(SEASON_ADMIN))));
		await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), paymentDoc(SEASON_ADMIN))));
	});

	it('is written and deleted by its owner and the app admins, and by nobody else', async () => {
		await assertSucceeds(setDoc(doc(authed(MEMBER), paymentDoc(MEMBER)), aNumber('0709876543')));
		await assertSucceeds(updateDoc(doc(authed(MEMBER), paymentDoc(MEMBER)), { swish: '1231234567' }));
		await assertSucceeds(deleteDoc(doc(authed(MEMBER), paymentDoc(MEMBER))));

		await assertFails(setDoc(doc(authed(MEMBER), paymentDoc(SEASON_ADMIN)), aNumber('0709876543')));
		await assertFails(updateDoc(doc(authed(MEMBER), paymentDoc(SEASON_ADMIN)), { swish: '0709876543' }));
		await assertFails(deleteDoc(doc(authed(MEMBER), paymentDoc(SEASON_ADMIN))));

		const appAdmin = authed(APP_ADMIN, { admin: true });
		await assertSucceeds(updateDoc(doc(appAdmin, paymentDoc(SEASON_ADMIN)), { swish: '0709876543' }));
		await assertSucceeds(deleteDoc(doc(appAdmin, paymentDoc(SEASON_ADMIN))));
		await assertSucceeds(setDoc(doc(appAdmin, paymentDoc(SEASON_ADMIN)), aNumber('0701112233')));
	});

	// An app admin writing for somebody is held to the same shape as the owner.
	it('holds an app admin to the same shape', async () => {
		await assertFails(setDoc(doc(authed(APP_ADMIN, { admin: true }), paymentDoc(SEASON_ADMIN)), aNumber('')));
	});

	// An empty string would be published as the number and draw a Swish code
	// that pays nobody.
	it('is a number and a timestamp, bounded, and nothing else', async () => {
		const write = (data: Record<string, unknown>) => setDoc(doc(authed(MEMBER), paymentDoc(MEMBER)), data);

		await assertFails(write(aNumber('')));
		await assertFails(write(aNumber('0'.repeat(21))));
		await assertFails(write(aNumber(701234567)));
		await assertFails(write({ swish: '0701234567' }));
		await assertFails(write({ swish: '0701234567', updatedAt: 'x'.repeat(41) }));
		await assertFails(write({ ...aNumber('0701234567'), payload: 'y'.repeat(50_000) }));
		await assertSucceeds(write(aNumber('0'.repeat(20))));
	});

	it('is the only document under private', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), `users/${MEMBER}/private/other`), aNumber('0701234567')));
		await assertFails(getDoc(doc(authed(MEMBER), `users/${MEMBER}/private/other`)));
	});
});

describe('presence', () => {
	const presenceDoc = (uid: string) => `presence/${uid}`;
	const aVisit = (uid: string, extras: Record<string, unknown> = {}) => ({
		uid,
		lastSeenAt: '2026-12-10T19:00:00.000Z',
		...extras,
	});

	it('lets a player stamp their own visit', async () => {
		await assertSucceeds(setDoc(doc(authed(MEMBER), presenceDoc(MEMBER)), aVisit(MEMBER)));
		await assertSucceeds(
			setDoc(doc(authed(MEMBER), presenceDoc(MEMBER)), aVisit(MEMBER, { lastSeenAt: '2026-12-11T08:00:00.000Z' }))
		);
	});

	it("refuses a player stamping anybody else's visit", async () => {
		await assertFails(setDoc(doc(authed(EXTRA), presenceDoc(MEMBER)), aVisit(MEMBER)));
		await assertFails(setDoc(doc(authed(APP_ADMIN, { admin: true }), presenceDoc(MEMBER)), aVisit(MEMBER)));
	});

	// When somebody was last on is for the screen that asks whether they are
	// still around, not for everybody in the group.
	it('is read by its owner and the app admins, and by nobody else', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), presenceDoc(MEMBER)), aVisit(MEMBER));
		});

		await assertSucceeds(getDoc(doc(authed(MEMBER), presenceDoc(MEMBER))));
		await assertSucceeds(getDoc(doc(authed(APP_ADMIN, { admin: true }), presenceDoc(MEMBER))));
		await assertFails(getDoc(doc(authed(EXTRA), presenceDoc(MEMBER))));
		await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), presenceDoc(MEMBER))));
	});

	it('lets an app admin list everybody, and nobody else', async () => {
		await assertSucceeds(getDocs(collection(authed(APP_ADMIN, { admin: true }), 'presence')));
		await assertFails(getDocs(collection(authed(MEMBER), 'presence')));
	});

	// The activity screen joins on the document id, so the field has to agree
	// with it, and nothing else belongs in a document only an admin reads.
	it('is a uid and a timestamp, bounded, and nothing else', async () => {
		const write = (data: Record<string, unknown>) => setDoc(doc(authed(MEMBER), presenceDoc(MEMBER)), data);

		await assertFails(write(aVisit(MEMBER, { junk: 'y' })));
		await assertFails(write(aVisit(OTHER_MEMBER)));
		await assertFails(write({ lastSeenAt: '2026-12-10T19:00:00.000Z' }));
		await assertFails(write({ uid: MEMBER }));
		await assertFails(write(aVisit(MEMBER, { lastSeenAt: 1 })));
		await assertFails(write(aVisit(MEMBER, { lastSeenAt: 'x'.repeat(41) })));
		await assertSucceeds(write(aVisit(MEMBER, { lastSeenAt: 'x'.repeat(40) })));
	});

	it('is never deleted from the app', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), presenceDoc(MEMBER)), aVisit(MEMBER));
		});

		await assertFails(deleteDoc(doc(authed(MEMBER), presenceDoc(MEMBER))));
	});
});

describe('seasons', () => {
	it('lets any signed-in user read a season, so extras can find games', async () => {
		await assertSucceeds(getDoc(doc(authed(EXTRA), seasonDoc())));
	});

	it('lets an app admin create a season they administer', async () => {
		await assertSucceeds(
			setDoc(doc(authed(APP_ADMIN, { admin: true }), 'seasons/new'), {
				name: 'Spring',
				status: 'draft',
				memberUids: [],
				adminUids: [APP_ADMIN],
			})
		);
	});

	it('stops an app admin creating a season they do not administer', async () => {
		await assertFails(
			setDoc(doc(authed(APP_ADMIN, { admin: true }), 'seasons/new'), {
				name: 'Spring',
				status: 'draft',
				memberUids: [],
				adminUids: ['someone-else'],
			})
		);
	});

	it('stops a non-admin creating a season', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), 'seasons/new'), {
				name: 'Spring',
				status: 'draft',
				memberUids: [],
				adminUids: [MEMBER],
			})
		);
	});

	it('lets a season admin change the roster', async () => {
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { memberUids: [MEMBER, EXTRA] }));
	});

	it('stops a plain member changing the roster', async () => {
		await assertFails(updateDoc(doc(authed(MEMBER), seasonDoc()), { memberUids: [MEMBER, EXTRA] }));
	});

	it('stops a member adding themselves as a season admin', async () => {
		await assertFails(updateDoc(doc(authed(MEMBER), seasonDoc()), { adminUids: [SEASON_ADMIN, MEMBER] }));
	});

	it('stops a season being left with no admins', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { adminUids: [] }));
	});

	// A missing custom claim must read as false, not blow up the expression. The
	// season admin below carries no claims at all, so `isAppAdmin` is evaluated
	// against a token that has no `admin` key on either of these paths.
	it('treats a missing admin claim as false rather than erroring', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), 'seasons/new'), {
				name: 'Spring',
				status: 'draft',
				memberUids: [],
				adminUids: [MEMBER],
			})
		);
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { name: 'Renamed' }));
	});

	it('treats an unrelated custom claim as not being an app admin', async () => {
		await assertFails(
			setDoc(doc(authed('claims-but-not-admin', { somethingElse: true }), 'seasons/new'), {
				name: 'Spring',
				status: 'draft',
				memberUids: [],
				adminUids: ['claims-but-not-admin'],
			})
		);
	});

	// The response rule multiplies `responseDeadlineHours`, and a rule that
	// errors denies, so a season admin writing a string here locked every
	// ordinary player out of every game in the season, invisibly from their own
	// account, since admins keep writing through their own rule.
	it('rejects a response deadline that is not a number', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { responseDeadlineHours: 'soon' }));
	});

	// A negative deadline holds answers open past kick-off, which is the one
	// thing the deadline is there to stop.
	it('rejects settings no season could have', async () => {
		const update = (fields: Record<string, unknown>) => updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), fields);

		await assertFails(update({ responseDeadlineHours: -48 }));
		await assertFails(update({ minPlayers: -1 }));
		await assertFails(update({ 'slot.weekday': 9 }));
		await assertFails(update({ 'slot.durationMinutes': -90 }));
		await assertSucceeds(update({ responseDeadlineHours: 0, minPlayers: 14 }));
	});

	it('leaves games answerable after a legitimate deadline change', async () => {
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { responseDeadlineHours: 3 }));

		await assertSucceeds(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	// `size()` works on strings too, so this passed the "never leave a season
	// without an admin" check while making `uid in adminUids` error, which
	// locked the season's own admins out of it.
	it('rejects adminUids that is not a list', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { adminUids: 'season-admin' }));
	});

	it('rejects memberUids that is not a list', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { memberUids: 'everybody' }));
	});

	// A season document is read by every signed-in user, and the seasons list
	// subscribes to all of them at once.
	it('rejects fields the season schema does not have', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { payload: 'y'.repeat(50_000) }));
	});

	// The allowlist stops at the edge of a map, so each one it names is bounded
	// in turn, otherwise the payload just moves one level down.
	it('rejects junk nested inside the venue, the slot or the balance levers', async () => {
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), {
				venue: { name: 'Frescati IP', payload: 'y'.repeat(50_000) },
			})
		);
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), {
				slot: { weekday: 2, time: '19:00', durationMinutes: 90, timezone: 'Europe/Stockholm', junk: 'x' },
			})
		);
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), {
				balance: { randomness: 0.3, junk: { nested: [1, 2, 3] } },
			})
		);
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), {
				fees: { total: 31240, junk: 'x'.repeat(50_000) },
			})
		);
	});

	it('rejects a fee that is not a number, or a negative one', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { fees: { total: 'thirty thousand' } }));
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { fees: { perGame: -70 } }));
	});

	it('accepts the settings screen saving every lever at once', async () => {
		await assertSucceeds(
			updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), {
				name: 'Autumn 2026',
				status: 'active',
				venue: { name: 'Frescati IP', address: 'Svante Arrhenius väg 4' },
				slot: { weekday: 3, time: '20:00', durationMinutes: 60, timezone: 'Europe/Stockholm' },
				startDate: '2026-09-01',
				endDate: '2026-12-15',
				minPlayers: 12,
				responseDeadlineHours: 12,
				reminderHours: [48, 12],
				balance: { matchMinutes: 6, randomness: 0.5, repeatPenalty: 0.2, repeatLookback: 3 },
				fees: { total: 31240, perGame: 70, swish: '0701234567' },
			})
		);
	});

	// `seasonShapeOk` is a `keys().hasOnly` allowlist and on an update
	// `request.resource.data` is the whole merged document, so a season carrying
	// a field the allowlist has not been told about cannot be edited at all,
	// through any form, by anybody. Adding `fees` to the model without adding it
	// there would have frozen every season that had a fee set, and the symptom
	// lands on the next unrelated edit rather than on the one that caused it.
	it('still lets an admin edit a season that already carries fees', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await updateDoc(doc(context.firestore(), seasonDoc()), {
				fees: { total: 31240, perGame: 70, swish: '0701234567' },
			});
		});

		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { name: 'Renamed' }));
	});
});

describe("a season's payees", () => {
	const fees = (payees: Record<string, unknown>) => ({ total: 31240, perGame: 70, payees });
	const update = (payees: Record<string, unknown>) =>
		updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { fees: fees(payees) });

	it('names an admin by uid, or a custom number, for each pot', async () => {
		await assertSucceeds(update({ entry: { uid: SEASON_ADMIN }, extras: { swish: '0701234567' } }));
		await assertSucceeds(update({ entry: { swish: '0701234567' } }));
	});

	// The allowlist stops at the edge of a map, twice over here.
	it('rejects junk in the payees or in a pot, and a pot no charge pays into', async () => {
		await assertFails(update({ entry: { uid: SEASON_ADMIN }, late: { uid: SEASON_ADMIN } }));
		await assertFails(update({ entry: { uid: SEASON_ADMIN, payload: 'y'.repeat(50_000) } }));
		await assertFails(update({ entry: 'season-admin' }));
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { fees: { total: 1, payees: 'x' } }));
	});

	// An empty number resolves to '' and draws a Swish code that pays nobody.
	it('bounds a payee and refuses an empty one', async () => {
		await assertFails(update({ entry: { swish: '' } }));
		await assertFails(update({ entry: { swish: '0'.repeat(21) } }));
		await assertFails(update({ entry: { swish: 701234567 } }));
		await assertFails(update({ entry: { uid: '' } }));
		await assertFails(update({ entry: { uid: 'u'.repeat(129) } }));
		await assertSucceeds(update({ entry: { swish: '0'.repeat(20) } }));
	});

	// The digits for an admin come only from the function, so a client that
	// could write both could put its own number under somebody else's name.
	it('never takes a number for an admin from a client', async () => {
		await assertFails(update({ entry: { uid: SEASON_ADMIN, swish: '0701234567' } }));
		await assertFails(update({ extras: { uid: SEASON_ADMIN, swish: '0701234567' } }));
		await assertFails(
			setDoc(doc(authed(APP_ADMIN, { admin: true }), 'seasons/new'), {
				name: 'Spring',
				status: 'draft',
				memberUids: [],
				adminUids: [APP_ADMIN],
				fees: fees({ entry: { uid: APP_ADMIN, swish: '0701234567' } }),
			})
		);
		await assertSucceeds(
			setDoc(doc(authed(APP_ADMIN, { admin: true }), 'seasons/new'), {
				name: 'Spring',
				status: 'draft',
				memberUids: [],
				adminUids: [APP_ADMIN],
				fees: fees({ entry: { uid: APP_ADMIN } }),
			})
		);
	});

	describe('once the function has copied an admin number across', () => {
		beforeEach(async () => {
			await testEnv.withSecurityRulesDisabled(async context => {
				await updateDoc(doc(context.firestore(), seasonDoc()), {
					fees: fees({ entry: { uid: SEASON_ADMIN, swish: '0701234567' } }),
				});
			});
		});

		// On an update the rules see the merged document, so the copied pot is
		// in every write the settings screen makes.
		it('still lets an admin make an unrelated edit', async () => {
			await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { name: 'Renamed' }));
		});

		it('refuses a client changing the copied number, or moving it to another admin', async () => {
			await assertFails(update({ entry: { uid: SEASON_ADMIN, swish: '0709876543' } }));
			await assertFails(update({ entry: { uid: APP_ADMIN, swish: '0701234567' } }));
		});

		it('lets an admin pick somebody else, or a custom number, in its place', async () => {
			await assertSucceeds(update({ entry: { uid: APP_ADMIN } }));
			await assertSucceeds(update({ entry: { swish: '0709876543' } }));
		});
	});
});

describe('a season that is still signing up', () => {
	const DRAFT = 'season-draft';
	const draftDoc = () => `seasons/${DRAFT}`;
	const draftGameDoc = () => `seasons/${DRAFT}/games/${GAME}`;
	const draftResponseDoc = (uid: string) => `seasons/${DRAFT}/games/${GAME}/responses/${uid}`;
	const signupDoc = (uid: string, seasonId = DRAFT) => `seasons/${seasonId}/signups/${uid}`;

	const anAnswer = (extras: Record<string, unknown> = {}) => {
		const now = new Date().toISOString();

		return { status: 'yes', answeredAt: now, updatedAt: now, ...extras };
	};

	// What the copy form writes: a draft with nobody in it yet, run by
	// whoever started it.
	const aDraft = (creator: string, extras: Record<string, unknown> = {}) => ({
		name: 'Spring 2027',
		status: 'draft',
		startDate: '2027-01-12',
		endDate: '2027-05-25',
		venue: { name: 'Frescati IP' },
		slot: { weekday: 2, time: '19:00', durationMinutes: 90, timezone: 'Europe/Stockholm' },
		minPlayers: 10,
		responseDeadlineHours: 24,
		reminderHours: [72, 24],
		memberUids: [],
		adminUids: [creator],
		createdAt: '2026-11-22T00:00:00.000Z',
		createdBy: creator,
		...extras,
	});

	beforeEach(async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			const db = context.firestore();

			// The sign-up closed yesterday and nobody has confirmed yet. The date
			// is advice to the reminders, not a lock, so answers stay open.
			const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
			await setDoc(
				doc(db, draftDoc()),
				aDraft(SEASON_ADMIN, { copiedFrom: SEASON, signupClosesOn: yesterday, quiet: false })
			);

			const open = new Date(Date.now() + 7 * 86_400_000);
			await setDoc(doc(db, draftGameDoc()), {
				...aGame(open.toISOString(), new Date(open.getTime() + 5_400_000).toISOString()),
				seasonId: DRAFT,
			});
		});
	});

	// `seasonShapeOk` is checked against the merged document, so a season
	// carrying a key the allowlist does not name cannot be edited at all.
	it('still lets an admin edit a season carrying every sign-up field, and bounds each one', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await updateDoc(doc(context.firestore(), seasonDoc()), {
				copiedFrom: 'season-0',
				signupClosesOn: '2026-08-20',
				confirmedAt: '2026-08-21T10:00:00.000Z',
				confirmedBy: SEASON_ADMIN,
				quiet: true,
			});
		});

		const update = (fields: Record<string, unknown>) => updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), fields);

		await assertSucceeds(update({ name: 'Renamed' }));
		await assertFails(update({ copiedFrom: 'x'.repeat(129) }));
		await assertFails(update({ signupClosesOn: '2026-08-20T00:00' }));
		await assertFails(update({ quiet: 'yes' }));
		await assertSucceeds(update({ quiet: false, signupClosesOn: '2026-08-22' }));
	});

	it('takes a new season only as an empty draft, from an app admin or an admin of the season it copies', async () => {
		// A fresh id each time, so every call is a create rather than an update
		// of the season the last one made.
		let next = 0;
		const create = (uid: string, data: Record<string, unknown>, claims?: Record<string, unknown>) =>
			setDoc(doc(authed(uid, claims), `seasons/next-${++next}`), data);

		await assertSucceeds(create(SEASON_ADMIN, aDraft(SEASON_ADMIN, { copiedFrom: SEASON })));
		await assertSucceeds(create(APP_ADMIN, aDraft(APP_ADMIN), { admin: true }));

		// A season admin cannot start a blank season, or copy one they do not run.
		await assertFails(create(SEASON_ADMIN, aDraft(SEASON_ADMIN)));
		await assertFails(create(MEMBER, aDraft(MEMBER, { copiedFrom: SEASON })));
		await assertFails(create(SEASON_ADMIN, aDraft(SEASON_ADMIN, { copiedFrom: 'no-such-season' })));

		// Created by somebody who then does not run it.
		await assertFails(create(SEASON_ADMIN, aDraft(SEASON_ADMIN, { copiedFrom: SEASON, adminUids: [MEMBER] })));

		// Skipping the sign-up, or filling the squad around it.
		await assertFails(create(APP_ADMIN, aDraft(APP_ADMIN, { status: 'active' }), { admin: true }));
		await assertFails(create(APP_ADMIN, aDraft(APP_ADMIN, { memberUids: [MEMBER] }), { admin: true }));
		await assertFails(
			create(APP_ADMIN, aDraft(APP_ADMIN, { confirmedAt: '2026-11-22T00:00:00.000Z', confirmedBy: APP_ADMIN }), {
				admin: true,
			})
		);
	});

	it('fixes the season a draft was copied from when it is created', async () => {
		const updateDraft = (fields: Record<string, unknown>) =>
			updateDoc(doc(authed(SEASON_ADMIN), draftDoc()), fields);
		const updateActive = (fields: Record<string, unknown>) =>
			updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), fields);

		await assertSucceeds(updateDraft({ copiedFrom: SEASON, name: 'Spring 2027, Tuesdays' }));
		await assertFails(updateDraft({ copiedFrom: 'season-0' }));
		await assertFails(updateDraft({ copiedFrom: deleteField() }));
		await assertFails(updateActive({ copiedFrom: 'season-0' }));
	});

	it('keeps a draft a draft, and never turns a running season back into one', async () => {
		const updateDraft = (fields: Record<string, unknown>) =>
			updateDoc(doc(authed(SEASON_ADMIN), draftDoc()), fields);
		const updateActive = (fields: Record<string, unknown>) =>
			updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), fields);

		await assertSucceeds(updateDraft({ name: 'Spring 2027, Tuesdays' }));
		await assertFails(updateDraft({ status: 'active' }));
		await assertFails(updateDraft({ status: 'archived' }));
		await assertFails(updateDoc(doc(authed(APP_ADMIN, { admin: true }), draftDoc()), { status: 'active' }));

		await assertFails(updateActive({ status: 'draft' }));
		await assertSucceeds(updateActive({ status: 'archived' }));
	});

	it('freezes the squad of a draft, and keeps the confirmation stamp for the function', async () => {
		// The draft itself stays editable, so the refusals below are about the
		// fields they touch.
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), draftDoc()), { quiet: true }));
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), draftDoc()), { memberUids: [MEMBER] }));
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { memberUids: [MEMBER, EXTRA] }));

		const stamp = { confirmedAt: '2026-11-22T00:00:00.000Z', confirmedBy: SEASON_ADMIN };
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), draftDoc()), stamp));
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), stamp));
		await assertFails(updateDoc(doc(authed(APP_ADMIN, { admin: true }), seasonDoc()), stamp));
	});

	it('keeps the recap stamp for the function, and out of the way of every other edit', async () => {
		const stamp = { recapReadyAt: '2026-11-22T00:00:00.000Z' };

		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), stamp));
		await assertFails(updateDoc(doc(authed(APP_ADMIN, { admin: true }), seasonDoc()), stamp));
		await assertFails(setDoc(doc(authed(APP_ADMIN, { admin: true }), 'seasons/stamped'), aDraft(APP_ADMIN, stamp)));

		// Once the function has written it, the season is still the admins' to edit.
		await testEnv.withSecurityRulesDisabled(async context => {
			await updateDoc(doc(context.firestore(), seasonDoc()), stamp);
		});

		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { name: 'Autumn, the end' }));
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), seasonDoc()), { recapReadyAt: deleteField() }));
	});

	it('takes sign-up answers from the player, or from an admin who signs them, while the season is a draft', async () => {
		// Readable by everybody signed in, like the rest of the app.
		await assertSucceeds(getDoc(doc(authed(EXTRA), signupDoc(MEMBER))));
		await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), signupDoc(MEMBER))));

		// The player's own, unsigned, after the closing date has passed.
		await assertSucceeds(setDoc(doc(authed(MEMBER), signupDoc(MEMBER)), anAnswer()));
		await assertSucceeds(setDoc(doc(authed(MEMBER), signupDoc(MEMBER)), anAnswer({ status: 'no' })));
		await assertFails(setDoc(doc(authed(MEMBER), signupDoc(MEMBER)), anAnswer({ answeredBy: MEMBER })));
		await assertFails(setDoc(doc(authed(MEMBER), signupDoc(OTHER_MEMBER)), anAnswer()));
		await assertSucceeds(deleteDoc(doc(authed(MEMBER), signupDoc(MEMBER))));

		// An admin's, for anybody, signed with their own uid and nobody else's.
		await assertSucceeds(
			setDoc(doc(authed(SEASON_ADMIN), signupDoc(EXTRA)), anAnswer({ answeredBy: SEASON_ADMIN }))
		);
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), signupDoc(OTHER_MEMBER)), anAnswer()));
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), signupDoc(OTHER_MEMBER)), anAnswer({ answeredBy: MEMBER })));
		await assertFails(deleteDoc(doc(authed(MEMBER), signupDoc(EXTRA))));
		await assertSucceeds(deleteDoc(doc(authed(SEASON_ADMIN), signupDoc(EXTRA))));

		// The shape.
		const mine = doc(authed(MEMBER), signupDoc(MEMBER));
		await assertFails(setDoc(mine, anAnswer({ status: 'maybe' })));
		await assertFails(setDoc(mine, anAnswer({ payload: 'x' })));
		await assertFails(setDoc(mine, anAnswer({ answeredAt: 'x'.repeat(41) })));
		await assertFails(setDoc(mine, { status: 'yes' }));

		// Once the season is running, the sign-up is closed to everybody.
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), signupDoc(MEMBER, SEASON)), anAnswer());
		});
		await assertFails(setDoc(doc(authed(MEMBER), signupDoc(MEMBER, SEASON)), anAnswer({ status: 'no' })));
		await assertFails(deleteDoc(doc(authed(MEMBER), signupDoc(MEMBER, SEASON))));
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), signupDoc(EXTRA, SEASON)), anAnswer({ answeredBy: SEASON_ADMIN }))
		);
		await assertFails(deleteDoc(doc(authed(SEASON_ADMIN), signupDoc(MEMBER, SEASON))));
	});

	// The draft is copied from SEASON. Somebody still owing it cannot say yes to
	// the next one, and can still say no or take an answer back.
	it('refuses a yes from somebody who still owes the season the draft was copied from', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			for (const uid of [MEMBER, SEASON_ADMIN]) {
				await setDoc(doc(context.firestore(), `seasons/${SEASON}/debtors/${uid}`), {
					uid,
					outstanding: 350,
					charges: 1,
					updatedAt: '2026-08-30T09:00:00.000Z',
				});
			}
			await setDoc(doc(context.firestore(), signupDoc(MEMBER)), anAnswer({ status: 'no' }));
		});

		const mine = doc(authed(MEMBER), signupDoc(MEMBER));
		await assertFails(setDoc(mine, anAnswer()));
		await assertSucceeds(setDoc(mine, anAnswer({ status: 'no' })));
		await assertSucceeds(deleteDoc(mine));

		// Somebody who owes nothing is not caught by somebody else's mark.
		await assertSucceeds(setDoc(doc(authed(OTHER_MEMBER), signupDoc(OTHER_MEMBER)), anAnswer()));

		// Admins pass, their own answer and one they give for somebody.
		await assertSucceeds(setDoc(doc(authed(SEASON_ADMIN), signupDoc(SEASON_ADMIN)), anAnswer()));
		await assertSucceeds(
			setDoc(doc(authed(SEASON_ADMIN), signupDoc(MEMBER)), anAnswer({ answeredBy: SEASON_ADMIN }))
		);
	});

	it('takes a yes to a draft copied from nothing, whatever is owed elsewhere', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), 'seasons/blank'), aDraft(APP_ADMIN));
			await setDoc(doc(context.firestore(), `seasons/${SEASON}/debtors/${MEMBER}`), {
				uid: MEMBER,
				outstanding: 350,
				charges: 1,
				updatedAt: '2026-08-30T09:00:00.000Z',
			});
		});

		await assertSucceeds(setDoc(doc(authed(MEMBER), signupDoc(MEMBER, 'blank')), anAnswer()));
	});

	it("refuses every answer to a draft's games, the player's and the admin's", async () => {
		await assertFails(setDoc(doc(authed(EXTRA), draftResponseDoc(EXTRA)), aResponse(EXTRA, 'extra')));
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), draftResponseDoc(MEMBER)), aResponse(MEMBER, 'extra')));

		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), draftResponseDoc(EXTRA)), aResponse(EXTRA, 'extra'));
		});
		await assertFails(deleteDoc(doc(authed(EXTRA), draftResponseDoc(EXTRA))));
		await assertFails(deleteDoc(doc(authed(SEASON_ADMIN), draftResponseDoc(EXTRA))));
		await assertFails(
			setDoc(doc(authed(APP_ADMIN, { admin: true }), draftResponseDoc(EXTRA)), aResponse(EXTRA, 'member'))
		);
	});
});

describe('games', () => {
	it('lets any signed-in user read a game', async () => {
		await assertSucceeds(getDoc(doc(authed(EXTRA), gameDoc())));
	});

	it('lets a season admin create a game', async () => {
		await assertSucceeds(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/new`), {
				seasonId: SEASON,
				kickoff: '2026-09-08T17:00:00.000Z',
				kickoffMillis: Date.parse('2026-09-08T17:00:00.000Z'),
				status: 'scheduled',
				counts: { membersIn: 0, membersOut: 0, extrasIn: 0, extrasOut: 0, extrasConfirmed: 0, playing: 0 },
				atRisk: true,
			})
		);
	});

	it('stops a game being created with counts already filled in', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/new`), {
				seasonId: SEASON,
				kickoff: '2026-09-08T17:00:00.000Z',
				kickoffMillis: Date.parse('2026-09-08T17:00:00.000Z'),
				status: 'scheduled',
				counts: { membersIn: 5, membersOut: 0, extrasIn: 0, extrasOut: 0, extrasConfirmed: 0, playing: 5 },
				atRisk: false,
			})
		);
	});

	it('stops a game being created under a mismatched season id', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/new`), {
				seasonId: 'some-other-season',
				kickoff: '2026-09-08T17:00:00.000Z',
				kickoffMillis: Date.parse('2026-09-08T17:00:00.000Z'),
				status: 'scheduled',
				counts: { membersIn: 0, membersOut: 0, extrasIn: 0, extrasOut: 0, extrasConfirmed: 0, playing: 0 },
				atRisk: true,
			})
		);
	});

	// Create used to check only `playing`, so the other five counters could be
	// seeded with anything and the roster would show a headcount nobody gave.
	it('stops a game being created with a non-playing counter seeded', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/new`), {
				...aGame('2026-09-08T17:00:00.000Z', '2026-09-08T18:30:00.000Z'),
				counts: { membersIn: 99, membersOut: 0, extrasIn: 0, extrasOut: 0, extrasConfirmed: 0, playing: 0 },
			})
		);
	});

	it('stops a game being created with counters missing entirely', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/new`), {
				...aGame('2026-09-08T17:00:00.000Z', '2026-09-08T18:30:00.000Z'),
				counts: { playing: 0 },
			})
		);
	});

	// Pre-filling this would silence every reminder the game was ever going to
	// send, without touching a field the update rule guards.
	it('stops a game being created with remindersSent already filled in', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/new`), {
				...aGame('2026-09-08T17:00:00.000Z', '2026-09-08T18:30:00.000Z'),
				remindersSent: [72, 24],
			})
		);
	});

	it('stops a game being created with no kickoffMillis to enforce the deadline against', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/new`), {
				seasonId: SEASON,
				kickoff: '2026-09-08T17:00:00.000Z',
				status: 'scheduled',
				counts: { membersIn: 0, membersOut: 0, extrasIn: 0, extrasOut: 0, extrasConfirmed: 0, playing: 0 },
				atRisk: true,
			})
		);
	});

	it('lets a season admin cancel a game', async () => {
		await assertSucceeds(
			updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { status: 'cancelled', cancelledReason: 'frozen pitch' })
		);
	});

	// Reshuffle is the one write in the app that goes through a server-side
	// transform, so `reshuffleCount is number` is only safe if the rule sees the
	// value the increment produces rather than the operation. Tested against the
	// real call rather than a plain number, which is what the app sends.
	it('accepts a reshuffle bumped by an increment, not just a literal', async () => {
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { reshuffleCount: increment(1) }));
	});

	it('rejects a kickoff mirror that stops being a number', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { kickoffMillis: 'soon' }));
	});

	// One document per week, and every season screen subscribes to the whole
	// collection, so the same bound a season needs, for the same reason.
	it('rejects fields the game schema does not have', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { payload: 'y'.repeat(50_000) }));
	});

	it('rejects junk nested inside a game venue or its balance overrides', async () => {
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), {
				venue: { name: 'Elsewhere', payload: 'y'.repeat(50_000) },
			})
		);
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { balance: { junk: { nested: [1, 2, 3] } } })
		);
	});

	// A game may override any subset of the season's levers, so a partial map
	// has to stay valid.
	it('accepts a game overriding just one balance lever', async () => {
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { balance: { matchMinutes: 8 } }));
	});

	it('stops a member cancelling a game', async () => {
		await assertFails(updateDoc(doc(authed(MEMBER), gameDoc()), { status: 'cancelled' }));
	});

	it('stops even an admin hand-editing the function-owned counts', async () => {
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), {
				counts: { membersIn: 99, membersOut: 0, extrasIn: 0, extrasOut: 0, extrasConfirmed: 0, playing: 99 },
			})
		);
	});

	it('stops even an admin hand-editing atRisk', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { atRisk: false }));
	});

	it('stops even an admin hand-editing remindersSent', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { remindersSent: [72, 24] }));
	});

	// The staleness guard the debounced team rebuild reads. A client able to
	// move it could make every queued rebuild think it had been superseded, and
	// the teams would quietly stop updating.
	it('stops even an admin hand-editing teamsGeneration', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { teamsGeneration: 99 }));
	});

	it('stops a game being created with teamsGeneration seeded', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/new`), {
				seasonId: SEASON,
				kickoff: '2026-09-08T17:00:00.000Z',
				kickoffMillis: Date.parse('2026-09-08T17:00:00.000Z'),
				status: 'scheduled',
				counts: { membersIn: 0, membersOut: 0, extrasIn: 0, extrasOut: 0, extrasConfirmed: 0, playing: 0 },
				atRisk: true,
				teamsGeneration: 99,
			})
		);
	});

	it('lets a season admin reshuffle the teams', async () => {
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { reshuffleCount: 1 }));
	});

	it('stops a member reshuffling the teams', async () => {
		await assertFails(updateDoc(doc(authed(MEMBER), gameDoc()), { reshuffleCount: 1 }));
	});

	// Create had always pinned this and update never looked, so a game could be
	// pointed at a season it does not live under. `seasonId` is the only copy of
	// the path a `collectionGroup('games')` query gets, and both hourly sweeps
	// read it to find the season, so a wrong one takes the game out of the
	// auto-confirm and out of the vote count without anything reporting it.
	it('stops a game being moved to another season by hand', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { seasonId: 'some-other-season' }));
	});

	// The same partial updates the app actually sends still go through: what a
	// rule sees on an update is the document as it will be, not the fields on
	// the wire, so a write that never mentions `seasonId` still carries it.
	it('lets a season admin edit a game without resending its season', async () => {
		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { note: 'Bring a bib' }));
	});
});

describe('the generated lineup', () => {
	const teamsDoc = () => `seasons/${SEASON}/games/${GAME}/tournament/teams`;

	const someTeams = () => ({
		teams: [
			{ index: 0, uids: [MEMBER, SEASON_ADMIN] },
			{ index: 1, uids: [OTHER_MEMBER, EXTRA] },
		],
		elos: { [MEMBER]: 1000, [OTHER_MEMBER]: 1000, [SEASON_ADMIN]: 1000, [EXTRA]: 1000 },
		seed: 1,
		settings: { randomness: 0.3, repeatPenalty: 0.4, repeatLookback: 4, matchMinutes: 5 },
		generation: 1,
		builtAt: '2026-08-30T10:00:00.000Z',
	});

	const seedTeams = async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), teamsDoc()), someTeams());
		});
	};

	it('lets any signed-in user read the team sheet', async () => {
		await seedTeams();

		await assertSucceeds(getDoc(doc(authed(EXTRA), teamsDoc())));
	});

	it('blocks anonymous reads', async () => {
		await seedTeams();

		await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), teamsDoc())));
	});

	// The whole guarantee behind Reshuffle being the only way to change a
	// lineup: nobody hand-picks the side they fancy, not even the person who
	// runs the season.
	it('stops a player writing their own lineup', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), teamsDoc()), someTeams()));
	});

	it('stops a season admin writing a lineup by hand', async () => {
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), teamsDoc()), someTeams()));
	});

	it('stops an app admin writing a lineup by hand', async () => {
		await assertFails(setDoc(doc(authed(APP_ADMIN, { admin: true }), teamsDoc()), someTeams()));
	});

	it('stops anyone editing a lineup that already exists', async () => {
		await seedTeams();

		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), teamsDoc()), { teams: [{ index: 0, uids: [MEMBER] }] }));
	});

	it('stops anyone deleting a lineup', async () => {
		await seedTeams();

		await assertFails(deleteDoc(doc(authed(SEASON_ADMIN), teamsDoc())));
	});
});

describe('the scoreboard', () => {
	const matchDoc = (order: number) => `seasons/${SEASON}/games/${GAME}/matches/${order}`;

	const aScore = (uid: string, overrides: Record<string, unknown> = {}) => ({
		order: 0,
		teamA: 0,
		teamB: 1,
		scoreA: 3,
		scoreB: 2,
		updatedBy: uid,
		updatedAt: '2026-09-01T18:00:00.000Z',
		...overrides,
	});

	/** Who is on the team sheet so far in this test. */
	let picked: string[] = [];

	beforeEach(() => {
		picked = [];
	});

	/** Answered, and picked. Only somebody on the team sheet can score the game. */
	const play = async (uid: string, role: 'member' | 'extra') => {
		picked = [...picked, uid];

		await testEnv.withSecurityRulesDisabled(async context => {
			const db = context.firestore();

			await setDoc(doc(db, responseDoc(uid)), aResponse(uid, role));
			await setDoc(doc(db, `seasons/${SEASON}/games/${GAME}/tournament/teams`), {
				teams: [{ index: 0, uids: picked }],
			});
		});
	};

	/** Answered and left off the sheet, which is all an Out takes. */
	const answerOnly = async (uid: string, role: 'member' | 'extra') => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), responseDoc(uid)), { ...aResponse(uid, role), status: 'out' });
		});
	};

	const finalise = async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await updateDoc(doc(context.firestore(), gameDoc()), { resultFinalisedAt: '2026-09-02T18:00:00.000Z' });
		});
	};

	it('lets anyone playing the game enter a score', async () => {
		await play(MEMBER, 'member');

		await assertSucceeds(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER)));
	});

	// An extra who turned up is at the pitch like everybody else.
	it('lets an extra who answered enter a score', async () => {
		await play(EXTRA, 'extra');

		await assertSucceeds(setDoc(doc(authed(EXTRA), matchDoc(0)), aScore(EXTRA)));
	});

	it('stops a signed-in stranger who never answered scoring the game', async () => {
		await assertFails(setDoc(doc(authed(EXTRA), matchDoc(0)), aScore(EXTRA)));
	});

	// An answer used to be the whole test, and an Out is an answer. Anybody
	// could tap Out before the deadline and score the game afterwards, and the
	// hourly auto-confirm would rate it with no admin looking.
	it('stops somebody who answered but was not picked scoring the game', async () => {
		await play(MEMBER, 'member');
		await answerOnly(EXTRA, 'extra');

		await assertFails(setDoc(doc(authed(EXTRA), matchDoc(0)), aScore(EXTRA)));
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));
		await assertFails(deleteDoc(doc(authed(EXTRA), matchDoc(0))));
	});

	it('stops anybody but an admin scoring a game with no team sheet', async () => {
		await answerOnly(MEMBER, 'member');

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER)));
	});

	it('blocks anonymous writes', async () => {
		await assertFails(setDoc(doc(testEnv.unauthenticatedContext().firestore(), matchDoc(0)), aScore('nobody')));
	});

	it('lets a season admin score without having answered', async () => {
		await assertSucceeds(setDoc(doc(authed(SEASON_ADMIN), matchDoc(0)), aScore(SEASON_ADMIN)));
	});

	it('lets a player correct a score somebody else entered', async () => {
		await play(MEMBER, 'member');
		await play(OTHER_MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));

		await assertSucceeds(setDoc(doc(authed(OTHER_MEMBER), matchDoc(0)), aScore(OTHER_MEMBER, { scoreA: 4 })));
	});

	// Otherwise a correction could be pinned on whoever entered it first.
	it('stops a player signing a score as somebody else', async () => {
		await play(MEMBER, 'member');

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(OTHER_MEMBER)));
	});

	it('lets anyone playing read the scoreboard', async () => {
		await play(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));

		await assertSucceeds(getDoc(doc(authed(EXTRA), matchDoc(0))));
	});

	it('rejects a score nobody could have put past a keeper', async () => {
		await play(MEMBER, 'member');

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER, { scoreA: 100 })));
		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER, { scoreA: -1 })));
	});

	it('rejects a score that is not a whole number of goals', async () => {
		await play(MEMBER, 'member');

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER, { scoreA: 1.5 })));
	});

	it('rejects a team playing itself', async () => {
		await play(MEMBER, 'member');

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER, { teamB: 0 })));
	});

	it('rejects a team outside the four that can exist', async () => {
		await play(MEMBER, 'member');

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER, { teamB: 4 })));
	});

	it('rejects fields the match schema does not have', async () => {
		await play(MEMBER, 'member');

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER, { junk: 'y'.repeat(50_000) })));
	});

	// The id is the fixture's place in the running order, and the table and
	// every rating on the game are built from whatever this collection holds.
	// Unbound, a score could be filed under an id the screen never draws and
	// still count in full, which is a way to move the ladder that leaves
	// nothing on screen to explain it.
	it('stops a score being filed under an id that disagrees with its order', async () => {
		await play(MEMBER, 'member');

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER, { order: 5 })));
	});

	it("stops a match invented past the rotation's hard ceiling", async () => {
		await play(MEMBER, 'member');

		// MAX_MATCHES in shared/tournament.ts, the rule's worst case, whatever
		// the season and match length actually allow.
		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(30)), aScore(MEMBER, { order: 30 })));
		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(200)), aScore(MEMBER, { order: 200 })));
	});

	it('stops a match at an id that is not a number at all', async () => {
		await play(MEMBER, 'member');

		await assertFails(
			setDoc(doc(authed(MEMBER), `seasons/${SEASON}/games/${GAME}/matches/not-a-number`), aScore(MEMBER))
		);
	});

	// Not exempt: a season admin is the one person who can still write here
	// after the game is confirmed, which is when a forged order would be
	// hardest to notice and would trigger a replay of the whole ladder.
	it('holds a season admin to the same id', async () => {
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), matchDoc(0)), aScore(SEASON_ADMIN, { order: 3 })));
	});

	it('accepts every order a six-match game actually uses', async () => {
		await play(MEMBER, 'member');

		for (const order of [0, 1, 2, 3, 4, 5]) {
			await assertSucceeds(setDoc(doc(authed(MEMBER), matchDoc(order)), aScore(MEMBER, { order })));
		}
	});

	// A rotation laps to fill the slot now, so a long slot at short matches
	// legitimately reaches well past six, the rule's job is only the outer
	// bound; `selectPlayedMatches` is what checks a game's actual fixture list.
	it('accepts an order only a longer slot would reach', async () => {
		await play(MEMBER, 'member');

		await assertSucceeds(setDoc(doc(authed(MEMBER), matchDoc(17)), aScore(MEMBER, { order: 17 })));
		await assertSucceeds(setDoc(doc(authed(MEMBER), matchDoc(29)), aScore(MEMBER, { order: 29 })));
	});

	it('closes the scoreboard to players once the game is confirmed', async () => {
		await play(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));
		await finalise();

		await assertFails(setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER, { scoreA: 9 })));
	});

	// The replay is built to follow exactly this, without it a confirmed
	// mistake would be baked into everyone's rating forever.
	it('still lets a season admin correct a confirmed game', async () => {
		await play(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));
		await finalise();

		await assertSucceeds(setDoc(doc(authed(SEASON_ADMIN), matchDoc(0)), aScore(SEASON_ADMIN, { scoreA: 9 })));
	});

	// Deleting is on the same terms as writing. "Not played" is a real state
	// and only the absence of a document says it, so whoever scored a match
	// that never kicked off has to be able to take it back.
	it('lets a player clear a match that never happened', async () => {
		await play(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));

		await assertSucceeds(deleteDoc(doc(authed(MEMBER), matchDoc(0))));
	});

	it('lets a player clear a score somebody else entered', async () => {
		await play(MEMBER, 'member');
		await play(OTHER_MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));

		await assertSucceeds(deleteDoc(doc(authed(OTHER_MEMBER), matchDoc(0))));
	});

	it('stops a signed-in stranger who never answered clearing a score', async () => {
		await play(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));

		await assertFails(deleteDoc(doc(authed(EXTRA), matchDoc(0))));
	});

	it('closes clearing to players once the game is confirmed', async () => {
		await play(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));
		await finalise();

		await assertFails(deleteDoc(doc(authed(MEMBER), matchDoc(0))));
	});

	it('still lets a season admin delete a match from a confirmed game', async () => {
		await play(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));
		await finalise();

		await assertSucceeds(deleteDoc(doc(authed(SEASON_ADMIN), matchDoc(0))));
	});

	it('lets a season admin delete without having answered', async () => {
		await play(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), matchDoc(0)), aScore(MEMBER));

		await assertSucceeds(deleteDoc(doc(authed(SEASON_ADMIN), matchDoc(0))));
	});

	it('stops even an admin hand-editing resultFinalisedAt on the game', async () => {
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { resultFinalisedAt: 'now' }));
	});
});

describe('the rating ledger', () => {
	const ledgerDoc = () => `ratingLedger/${GAME}`;

	const anEntry = () => ({
		seasonId: SEASON,
		gameId: GAME,
		kickoff: '2026-09-01T17:00:00.000Z',
		kickoffMillis: Date.parse('2026-09-01T17:00:00.000Z'),
		finalisedAt: '2026-09-02T17:00:00.000Z',
		before: { [MEMBER]: { elo: 1000, games: 4, updatedAt: '2026-08-25T17:00:00.000Z' } },
		after: { [MEMBER]: { elo: 1030, games: 5, updatedAt: '2026-09-02T17:00:00.000Z' } },
	});

	const seedLedger = async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), ledgerDoc()), anEntry());
		});
	};

	it('lets any signed-in user read the ledger', async () => {
		await seedLedger();

		await assertSucceeds(getDoc(doc(authed(MEMBER), ledgerDoc())));
	});

	// This is the undo history for the whole ladder. Anyone able to edit it
	// could rewrite everybody's rating by forging what theirs used to be, and
	// the replay would faithfully apply the forgery.
	it('stops a player writing the ledger', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), ledgerDoc()), anEntry()));
	});

	it('stops a season admin writing the ledger', async () => {
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), ledgerDoc()), anEntry()));
	});

	it('stops an app admin writing the ledger', async () => {
		await assertFails(setDoc(doc(authed(APP_ADMIN, { admin: true }), ledgerDoc()), anEntry()));
	});

	it('stops anyone rewriting what their rating used to be', async () => {
		await seedLedger();

		await assertFails(
			updateDoc(doc(authed(MEMBER), ledgerDoc()), {
				before: { [MEMBER]: { elo: 200, games: 4, updatedAt: '2026-08-25T17:00:00.000Z' } },
			})
		);
	});

	it('stops anyone deleting a ledger entry', async () => {
		await seedLedger();

		await assertFails(deleteDoc(doc(authed(SEASON_ADMIN), ledgerDoc())));
	});
});

// The subscribable calendar's token, closed to every client, including a
// season admin. `getCalendarLink`/`rotateCalendarToken` are the only doors in,
// and both use the Admin SDK, which these rules never run against.
describe('the calendar feed token', () => {
	const tokenDoc = () => `seasons/${SEASON}/calendar/token`;
	const feedDoc = () => `calendarFeeds/some-token`;

	const seedToken = async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), tokenDoc()), {
				token: 'some-token',
				createdAt: '2026-08-01T00:00:00.000Z',
				createdBy: SEASON_ADMIN,
			});
			await setDoc(doc(context.firestore(), feedDoc()), {
				seasonId: SEASON,
				createdAt: '2026-08-01T00:00:00.000Z',
			});
		});
	};

	it.each([MEMBER, SEASON_ADMIN, APP_ADMIN])('stops %s reading the season-scoped token', async uid => {
		await seedToken();

		await assertFails(getDoc(doc(authed(uid, uid === APP_ADMIN ? { admin: true } : undefined), tokenDoc())));
	});

	it.each([MEMBER, SEASON_ADMIN, APP_ADMIN])('stops %s writing the season-scoped token', async uid => {
		await assertFails(
			setDoc(doc(authed(uid, uid === APP_ADMIN ? { admin: true } : undefined), tokenDoc()), {
				token: 'forged',
				createdAt: '2026-08-01T00:00:00.000Z',
				createdBy: uid,
			})
		);
	});

	it.each([MEMBER, SEASON_ADMIN, APP_ADMIN])('stops %s reading the reverse index', async uid => {
		await seedToken();

		await assertFails(getDoc(doc(authed(uid, uid === APP_ADMIN ? { admin: true } : undefined), feedDoc())));
	});

	it.each([MEMBER, SEASON_ADMIN, APP_ADMIN])('stops %s writing the reverse index', async uid => {
		await assertFails(
			setDoc(doc(authed(uid, uid === APP_ADMIN ? { admin: true } : undefined), feedDoc()), { seasonId: SEASON })
		);
	});
});

describe('responses', () => {
	it('takes an answer that names its own season', async () => {
		await assertSucceeds(
			setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member', { seasonId: SEASON }))
		);
	});

	it('refuses an answer filed under another season', async () => {
		await assertFails(
			setDoc(
				doc(authed(MEMBER), responseDoc(MEMBER)),
				aResponse(MEMBER, 'member', { seasonId: 'some-other-season' })
			)
		);
	});

	it('still takes an answer with no season, from an older copy of the app', async () => {
		await assertSucceeds(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	it('refuses a season admin filing an answer under another season', async () => {
		await assertFails(
			setDoc(
				doc(authed(SEASON_ADMIN), responseDoc(EXTRA)),
				aResponse(EXTRA, 'extra', { seasonId: 'some-other-season' })
			)
		);
		await assertSucceeds(
			setDoc(doc(authed(SEASON_ADMIN), responseDoc(EXTRA)), aResponse(EXTRA, 'extra', { seasonId: SEASON }))
		);
	});

	it('lets a member say they are in', async () => {
		await assertSucceeds(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	it('lets a non-member respond as an extra', async () => {
		await assertSucceeds(setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra')));
	});

	it('stops a non-member claiming member ranking', async () => {
		await assertFails(setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'member')));
	});

	it('stops a member downgrading themselves to an extra', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'extra')));
	});

	it("stops anyone answering on someone else's behalf", async () => {
		await assertFails(setDoc(doc(authed(EXTRA), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	// `respondedAt` is the extras queue. Written as any time at all, an extra
	// signing up today could stand ahead of everybody who answered last week.
	it('stops an extra backdating their sign-up to the front of the queue', async () => {
		const answer = (respondedAt: string) =>
			setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra', { respondedAt }));

		await assertFails(answer('2000-01-01T00:00:00.000Z'));
		await assertFails(answer(new Date(Date.now() - 2 * 3_600_000).toISOString()));
		await assertFails(answer('first'));
		await assertFails(answer(new Date(Date.now() + 3_600_000).toISOString()));
	});

	// Firestore sends a write made offline when the signal comes back, carrying
	// the time it was tapped. Refusing it would lose the answer.
	it('takes an answer written offline a little while ago', async () => {
		const tapped = new Date(Date.now() - 30 * 60_000).toISOString();

		await assertSucceeds(
			setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra', { respondedAt: tapped }))
		);
	});

	it('still lets a season admin record an answer with the time it was given', async () => {
		await assertSucceeds(
			setDoc(
				doc(authed(SEASON_ADMIN), responseDoc(EXTRA)),
				aResponse(EXTRA, 'extra', { respondedAt: '2026-08-30T10:00:00.000Z' })
			)
		);
	});

	it('rejects a status outside in/out', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member', { status: 'maybe' }))
		);
	});

	it('stops an extra confirming their own spot', async () => {
		await assertFails(
			setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra', { confirmOverride: true }))
		);
	});

	it('lets a player change their mind', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));

		await assertSucceeds(updateDoc(doc(authed(MEMBER), responseDoc(MEMBER)), { status: 'out' }));
	});

	// `respondedAt` decides which extras a season admin sees first, so it has to
	// be as unforgeable as `role` is.
	it('stops an extra backdating respondedAt to jump the queue', async () => {
		await setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra'));

		await assertFails(
			updateDoc(doc(authed(EXTRA), responseDoc(EXTRA)), { respondedAt: '1999-01-01T00:00:00.000Z' })
		);
	});

	it('stops respondedAt moving even on an otherwise valid answer change', async () => {
		await setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra'));

		await assertFails(
			setDoc(
				doc(authed(EXTRA), responseDoc(EXTRA)),
				aResponse(EXTRA, 'extra', { status: 'out', respondedAt: '1999-01-01T00:00:00.000Z' })
			)
		);
	});

	it('lets a player change their mind while respondedAt stays put', async () => {
		const first = aResponse(EXTRA, 'extra');
		await setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), first);

		await assertSucceeds(
			setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), {
				...first,
				status: 'out',
				updatedAt: new Date().toISOString(),
			})
		);
	});

	it('stops a player smuggling in confirmOverride on update', async () => {
		await setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra'));

		await assertFails(updateDoc(doc(authed(EXTRA), responseDoc(EXTRA)), { confirmOverride: true }));
	});

	it('lets a season admin drop an extra', async () => {
		await setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra'));

		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), responseDoc(EXTRA)), { confirmOverride: false }));
	});

	// A no-show is a season admin's report about somebody, so it is theirs to
	// write and, more to the point, not the player's to rub out.
	it('stops a player reporting themselves as a no-show', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member', { absent: true }))
		);
	});

	it('stops a player smuggling in an absent mark on update', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));

		await assertFails(updateDoc(doc(authed(MEMBER), responseDoc(MEMBER)), { absent: true }));
	});

	it('lets a season admin report a no-show', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));

		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), responseDoc(MEMBER)), { absent: true }));
	});

	it('lets a season admin mark a no-show on an answer that names its season', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member', { seasonId: SEASON }));

		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), responseDoc(MEMBER)), { absent: true }));
	});

	/**
	 * The admin rule was a bare `write`, so it skipped every bound the two rules
	 * above apply. These are the three that matter once something reads back what
	 * it wrote.
	 *
	 * The backend trusts the `uid` field rather than the path it found the
	 * document at, so a response filed under one player naming another charges
	 * the wrong person in `planGameDues` and puts the wrong person on the sheet
	 * in `runTeamRebuild`.
	 */
	it("stops an admin filing a response under one player's id that names another", async () => {
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), responseDoc(MEMBER)), aResponse(EXTRA, 'member')));
	});

	it('stops an admin writing a status nothing in the app switches on', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), responseDoc(MEMBER)), aResponse(MEMBER, 'member', { status: 'maybe' }))
		);
	});

	// Every client on the game screen subscribes to this collection in full, so
	// it gets the same bound a game note and a season name already have.
	it('stops an admin parking an unbounded note on a response', async () => {
		await assertFails(
			setDoc(
				doc(authed(SEASON_ADMIN), responseDoc(MEMBER)),
				aResponse(MEMBER, 'member', { note: 'y'.repeat(50_000) })
			)
		);
	});

	it('stops an admin inventing a field the response schema does not have', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), responseDoc(MEMBER)), aResponse(MEMBER, 'member', { payload: 'y' }))
		);
	});

	// The point of the bounds is the shape, not the decision. Overriding a spot
	// on somebody else's answer is still an admin's to make.
	it('leaves a season admin answering on somebody else behalf alone', async () => {
		await assertSucceeds(
			setDoc(
				doc(authed(SEASON_ADMIN), responseDoc(EXTRA)),
				aResponse(EXTRA, 'extra', { status: 'out', confirmOverride: true })
			)
		);
	});

	// Tidying up after somebody is a delete, which carries no `request.resource`
	// for a shape check to read, so it keeps a rule of its own.
	it('lets a season admin clean up after anyone', async () => {
		await setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra'));

		await assertSucceeds(deleteDoc(doc(authed(SEASON_ADMIN), responseDoc(EXTRA))));
	});

	// Changing your mind rewrites the whole document, so without the freeze a
	// no-show could clear the mark by tapping Out and In again.
	it("stops a player clearing an admin's mark by answering again", async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));
		await updateDoc(doc(authed(SEASON_ADMIN), responseDoc(MEMBER)), { absent: true });

		await assertFails(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	// Which is why the client carries it through rather than dropping it: the
	// key is on the allowlist so an honest answer change still lands.
	it('lets a player change their mind while carrying the mark through untouched', async () => {
		const first = aResponse(MEMBER, 'member');
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), first);
		await updateDoc(doc(authed(SEASON_ADMIN), responseDoc(MEMBER)), { absent: true });

		await assertSucceeds(
			setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), { ...first, status: 'out', absent: true })
		);
	});

	it('lets a player withdraw entirely, back to no response', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));

		await assertSucceeds(deleteDoc(doc(authed(MEMBER), responseDoc(MEMBER))));
	});

	it("stops a player deleting someone else's response", async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));

		await assertFails(deleteDoc(doc(authed(EXTRA), responseDoc(MEMBER))));
	});

	// Any signed-in person can create one of these against any game, which makes
	// it the widest-open write in the app.
	it('rejects a note long enough to be a payload rather than a note', async () => {
		await assertFails(
			setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra', { note: 'x'.repeat(281) }))
		);
	});

	it('accepts a note somebody would actually write', async () => {
		await assertSucceeds(
			setDoc(
				doc(authed(EXTRA), responseDoc(EXTRA)),
				aResponse(EXTRA, 'extra', { note: 'Back by 7, save me a spot' })
			)
		);
	});

	it('rejects fields the response schema does not have', async () => {
		await assertFails(
			setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra', { junk: 'y'.repeat(50_000) }))
		);
	});

	it('lets everyone see who is playing', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));

		await assertSucceeds(getDoc(doc(authed(EXTRA), responseDoc(MEMBER))));
	});

	it('stops responses to a cancelled game', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await updateDoc(doc(context.firestore(), gameDoc()), { status: 'cancelled' });
		});

		await assertFails(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});
});

// The UI disables the In/Out buttons past the deadline, but that is cosmetic on
// its own. A direct SDK call, or a tab left open since before it passed, would
// otherwise still land. These lock it down for real.
describe('the response deadline', () => {
	it('stops a member answering once the deadline has passed', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), lockedResponseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	it('stops an extra answering once the deadline has passed', async () => {
		await assertFails(setDoc(doc(authed(EXTRA), lockedResponseDoc(EXTRA)), aResponse(EXTRA, 'extra')));
	});

	it('stops a member changing their mind once the deadline has passed', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), lockedResponseDoc(MEMBER)), aResponse(MEMBER, 'member'));
		});

		await assertFails(updateDoc(doc(authed(MEMBER), lockedResponseDoc(MEMBER)), { status: 'out' }));
	});

	it('stops a member withdrawing once the deadline has passed', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), lockedResponseDoc(MEMBER)), aResponse(MEMBER, 'member'));
		});

		await assertFails(deleteDoc(doc(authed(MEMBER), lockedResponseDoc(MEMBER))));
	});

	// Somebody drops out an hour before kickoff and rings the organiser. That has
	// to remain fixable, which is what the admin `write` rule is for.
	it('still lets a season admin fix a response after the deadline', async () => {
		await assertSucceeds(setDoc(doc(authed(SEASON_ADMIN), lockedResponseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	it('leaves a game answerable while it is still outside the deadline', async () => {
		await assertSucceeds(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	// Until the backfill script has run, older games carry no kickoffMillis and
	// must keep behaving exactly as they did before the deadline existed.
	it('leaves a game with no kickoffMillis answerable', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			const { kickoffMillis, ...withoutMillis } = aGame(
				new Date(Date.now() + 3_600_000).toISOString(),
				new Date(Date.now() + 9_000_000).toISOString()
			);
			void kickoffMillis;
			await setDoc(doc(context.firestore(), `seasons/${SEASON}/games/legacy`), withoutMillis);
		});

		await assertSucceeds(
			setDoc(
				doc(authed(MEMBER), `seasons/${SEASON}/games/legacy/responses/${MEMBER}`),
				aResponse(MEMBER, 'member')
			)
		);
	});
});

describe('the man-of-the-match vote', () => {
	const voteDoc = (uid: string) => `seasons/${SEASON}/games/${GAME}/motmVotes/${uid}`;

	const aVote = (uid: string, votedFor: string, extras: Record<string, unknown> = {}) => ({
		uid,
		votedFor,
		votedAt: '2026-09-02T09:00:00.000Z',
		...extras,
	});

	/**
	 * A played game: the lineup up, and the vote open for another hour.
	 *
	 * `APP_ADMIN` is deliberately left out of it, they are this suite's person
	 * who wasn't there, and the badge buys them nothing here.
	 */
	const openTheVote = async (until: number = Date.now() + 3_600_000) => {
		await testEnv.withSecurityRulesDisabled(async context => {
			const db = context.firestore();

			await setDoc(doc(db, `seasons/${SEASON}/games/${GAME}/tournament/teams`), {
				teams: [
					{ index: 0, uids: [MEMBER, SEASON_ADMIN] },
					{ index: 1, uids: [OTHER_MEMBER, EXTRA] },
				],
				elos: { [MEMBER]: 1000, [OTHER_MEMBER]: 1000, [SEASON_ADMIN]: 1000, [EXTRA]: 1000 },
				seed: 1,
				settings: { randomness: 0.3, repeatPenalty: 0.4, repeatLookback: 4, matchMinutes: 5 },
				generation: 1,
				builtAt: '2026-08-30T10:00:00.000Z',
			});

			await updateDoc(doc(db, gameDoc()), { motmVotingUntilMillis: until });
		});
	};

	it('lets somebody who played vote for somebody who played', async () => {
		await openTheVote();

		await assertSucceeds(setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, OTHER_MEMBER)));
	});

	// The team sheet is the only record of who was on the pitch, and unlike a
	// response it is function-written and unforgeable.
	it('refuses a vote from somebody who was not in the lineup', async () => {
		await openTheVote();

		await assertFails(
			setDoc(doc(authed(APP_ADMIN, { admin: true }), voteDoc(APP_ADMIN)), aVote(APP_ADMIN, MEMBER))
		);
	});

	it('refuses a vote for somebody who was not in the lineup', async () => {
		await openTheVote();

		await assertFails(setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, APP_ADMIN)));
	});

	// Man of the match is what the rest of the squad made of you, so the one
	// answer that says nothing about it is your own name.
	it('refuses a vote for yourself', async () => {
		await openTheVote();

		await assertFails(setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, MEMBER)));
	});

	it("refuses to let anyone vote on somebody else's behalf", async () => {
		await openTheVote();

		await assertFails(setDoc(doc(authed(MEMBER), voteDoc(OTHER_MEMBER)), aVote(OTHER_MEMBER, MEMBER)));
	});

	// The one place privacy here is load-bearing rather than tidy: a running
	// count visible while the vote is open turns an early lead into a bandwagon.
	// The totals are published on `tournament/motm` once the sweep counts them.
	it('keeps a vote private to the voter, admins of every kind included', async () => {
		await openTheVote();
		await setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, OTHER_MEMBER));

		await assertSucceeds(getDoc(doc(authed(MEMBER), voteDoc(MEMBER))));
		await assertFails(getDoc(doc(authed(OTHER_MEMBER), voteDoc(MEMBER))));
		await assertFails(getDoc(doc(authed(SEASON_ADMIN), voteDoc(MEMBER))));
		await assertFails(getDoc(doc(authed(APP_ADMIN, { admin: true }), voteDoc(MEMBER))));
	});

	// The shape a bandwagon would actually be built from.
	it('refuses to list who has voted for whom', async () => {
		await openTheVote();

		await assertFails(getDocs(collection(authed(MEMBER), `seasons/${SEASON}/games/${GAME}/motmVotes`)));
		await assertFails(
			getDocs(collection(authed(APP_ADMIN, { admin: true }), `seasons/${SEASON}/games/${GAME}/motmVotes`))
		);
	});

	it('lets a voter change their mind, and take it back, while it is open', async () => {
		await openTheVote();
		await setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, OTHER_MEMBER));

		await assertSucceeds(setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, EXTRA)));
		await assertSucceeds(deleteDoc(doc(authed(MEMBER), voteDoc(MEMBER))));
	});

	// The window is what the sweep counted against, so a late vote would change
	// an answer the ladder has already been replayed against.
	it('refuses a vote once the window has passed', async () => {
		await openTheVote(Date.now() - 1_000);

		await assertFails(setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, OTHER_MEMBER)));
	});

	it('refuses to let a counted vote be withdrawn afterwards', async () => {
		await openTheVote();
		await setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, OTHER_MEMBER));

		await testEnv.withSecurityRulesDisabled(async context => {
			await updateDoc(doc(context.firestore(), gameDoc()), { motmVotingUntilMillis: deleteField() });
		});

		await assertFails(deleteDoc(doc(authed(MEMBER), voteDoc(MEMBER))));
	});

	// No window at all is the state of every game nobody has confirmed yet, as
	// well as every game already counted.
	it('refuses a vote on a game that has not been confirmed', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), `seasons/${SEASON}/games/${GAME}/tournament/teams`), {
				teams: [
					{ index: 0, uids: [MEMBER, SEASON_ADMIN] },
					{ index: 1, uids: [OTHER_MEMBER, EXTRA] },
				],
				elos: {},
				seed: 1,
				settings: { randomness: 0.3, repeatPenalty: 0.4, repeatLookback: 4, matchMinutes: 5 },
				generation: 1,
				builtAt: '2026-08-30T10:00:00.000Z',
			});
		});

		await assertFails(setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, OTHER_MEMBER)));
	});

	// Turnout is the one thing about a vote in progress everybody may see, and
	// the split is the whole point: the picks are unreadable, the fact that
	// somebody has made one is not. It rides the `tournament/{docId}` rule, so
	// what these pin is that it stays on the readable side of that line and that
	// nobody can put themselves on the list without voting.
	describe('who has voted', () => {
		const votersDoc = () => `seasons/${SEASON}/games/${GAME}/tournament/motmVoters`;

		const seedVoters = async () => {
			await testEnv.withSecurityRulesDisabled(async context => {
				await setDoc(doc(context.firestore(), votersDoc()), {
					uids: [MEMBER],
					updatedAt: '2026-09-02T09:00:00.000Z',
				});
			});
		};

		it('is readable by anybody signed in, including somebody who did not play', async () => {
			await seedVoters();

			await assertSucceeds(getDoc(doc(authed(EXTRA), votersDoc())));
		});

		it('is readable by nobody signed out', async () => {
			await seedVoters();

			await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), votersDoc())));
		});

		// Function-written like the team sheet beside it. A voter who could edit
		// this could claim to have voted without voting, or quietly drop somebody
		// else off the chase list.
		it('is writable by nobody, the voters and a season admin included', async () => {
			const turnout = { uids: [MEMBER], updatedAt: '2026-09-02T09:00:00.000Z' };

			await assertFails(setDoc(doc(authed(MEMBER), votersDoc()), turnout));
			await assertFails(setDoc(doc(authed(SEASON_ADMIN), votersDoc()), turnout));
			await assertFails(setDoc(doc(authed(APP_ADMIN, { admin: true }), votersDoc()), turnout));
		});
	});

	// Held open, an admin could keep collecting votes after the ladder had been
	// replayed against the ones already counted.
	it('refuses to let an admin move the deadline', async () => {
		await openTheVote();

		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { motmVotingUntilMillis: Date.now() + 86_400_000 })
		);
		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), gameDoc()), { motmVotingUntilMillis: deleteField() }));
	});

	// A game is created with no vote open on it, the same way it is created with
	// no reminders sent.
	it('refuses a game created with the vote already open', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), `seasons/${SEASON}/games/game-new`), {
				...aGame('2026-10-01T17:00:00.000Z', '2026-10-01T18:30:00.000Z'),
				motmVotingUntilMillis: Date.now() + 86_400_000,
			})
		);
	});

	it('bounds what can be written into one', async () => {
		await openTheVote();

		await assertFails(
			setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, OTHER_MEMBER, { payload: 'x'.repeat(500) }))
		);
		await assertFails(setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(MEMBER, OTHER_MEMBER, { votedAt: 1 })));
	});

	it('refuses a uid field that disagrees with the document id', async () => {
		await openTheVote();

		await assertFails(setDoc(doc(authed(MEMBER), voteDoc(MEMBER)), aVote(OTHER_MEMBER, EXTRA)));
	});
});

describe('watchers', () => {
	const watcherDoc = (uid: string) => `seasons/${SEASON}/games/${GAME}/watchers/${uid}`;

	const aWatcher = (uid: string, extras: Record<string, unknown> = {}) => ({
		uid,
		createdAt: '2026-08-30T09:00:00.000Z',
		...extras,
	});

	// Anybody signed in can follow a game, on the same reasoning as responding
	// to one: extras have to be able to keep an eye on a game they might fill.
	it('lets anyone signed in follow a game, and stop', async () => {
		await assertSucceeds(setDoc(doc(authed(EXTRA), watcherDoc(EXTRA)), aWatcher(EXTRA)));
		await assertSucceeds(deleteDoc(doc(authed(EXTRA), watcherDoc(EXTRA))));
	});

	it("refuses to let anyone follow on somebody else's behalf", async () => {
		await assertFails(setDoc(doc(authed(MEMBER), watcherDoc(OTHER_MEMBER)), aWatcher(OTHER_MEMBER)));
	});

	// Not because the document grants anything, it doesn't, but because
	// nothing needs it, and a game the whole group can read has no business
	// publishing who is quietly keeping an eye on it.
	//
	// The app admin is the one that has to keep failing now that `/s/…/g/…`
	// shows them exactly this list: the answer arrives through the
	// `getGameWatchers` callable, reading with the Admin SDK. Relaxing the rule
	// would have been the shortcut, and it would have published the same list to
	// every screen and every script holding a signed-in token.
	it('keeps who is following private to them, admins of every kind included', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), watcherDoc(MEMBER)), aWatcher(MEMBER));
		});

		await assertSucceeds(getDoc(doc(authed(MEMBER), watcherDoc(MEMBER))));
		await assertFails(getDoc(doc(authed(OTHER_MEMBER), watcherDoc(MEMBER))));
		await assertFails(getDoc(doc(authed(SEASON_ADMIN), watcherDoc(MEMBER))));
		await assertFails(getDoc(doc(authed(APP_ADMIN, { admin: true }), watcherDoc(MEMBER))));
	});

	// The collection, not one document. The shape an admin screen would reach
	// for first, and the one a rule granting per-document reads would still have
	// to refuse.
	it('refuses to list who is following, app admin included', async () => {
		await assertFails(getDocs(collection(authed(SEASON_ADMIN), `seasons/${SEASON}/games/${GAME}/watchers`)));
		await assertFails(
			getDocs(collection(authed(APP_ADMIN, { admin: true }), `seasons/${SEASON}/games/${GAME}/watchers`))
		);
	});

	it('refuses to let one be unfollowed by anyone but its owner', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), watcherDoc(MEMBER)), aWatcher(MEMBER));
		});

		await assertFails(deleteDoc(doc(authed(OTHER_MEMBER), watcherDoc(MEMBER))));
		await assertSucceeds(deleteDoc(doc(authed(MEMBER), watcherDoc(MEMBER))));
	});

	// Nobody but the owner reads this, so the bound is about what can be parked
	// in the database rather than about who would see it.
	it('bounds what can be written into one', async () => {
		await assertFails(
			setDoc(doc(authed(MEMBER), watcherDoc(MEMBER)), aWatcher(MEMBER, { payload: 'x'.repeat(500) }))
		);
		await assertFails(setDoc(doc(authed(MEMBER), watcherDoc(MEMBER)), aWatcher(MEMBER, { createdAt: 12345 })));
	});

	// The id is what `getWatcherUids` reads, so a mismatched field would put a
	// name to a notification that belongs to somebody else.
	it('refuses a uid field that disagrees with the document id', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), watcherDoc(MEMBER)), aWatcher(OTHER_MEMBER)));
	});

	// Following is about the game, not about answering it. You might be
	// watching precisely because you haven't decided yet, or because the
	// deadline has passed and you want to know who dropped out.
	it('does not need a response, or an open game', async () => {
		await assertSucceeds(
			setDoc(doc(authed(MEMBER), `seasons/${SEASON}/games/${LOCKED_GAME}/watchers/${MEMBER}`), aWatcher(MEMBER))
		);
	});
});

describe('kit', () => {
	const kitDoc = (itemId: string) => `seasons/${SEASON}/kit/${itemId}`;

	const anItem = (updatedBy: string, extras: Record<string, unknown> = {}) => ({
		name: 'Match ball',
		kind: 'ball',
		holderUid: MEMBER,
		updatedBy,
		updatedAt: '2026-08-30T09:00:00.000Z',
		...extras,
	});

	const seedItem = async (extras: Record<string, unknown> = {}) => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), kitDoc('ball-1')), anItem(SEASON_ADMIN, extras));
		});
	};

	// A team sheet nobody can see is no use, and neither is a register: an extra
	// turning up for one game still wants to know whether to bring a ball.
	it('lets anyone signed in read the register', async () => {
		await seedItem();

		await assertSucceeds(getDoc(doc(authed(EXTRA), kitDoc('ball-1'))));
		await assertSucceeds(getDocs(collection(authed(EXTRA), `seasons/${SEASON}/kit`)));
	});

	it('lets a season admin add and remove items', async () => {
		await assertSucceeds(setDoc(doc(authed(SEASON_ADMIN), kitDoc('vests-1')), anItem(SEASON_ADMIN)));
		await assertSucceeds(deleteDoc(doc(authed(SEASON_ADMIN), kitDoc('vests-1'))));
	});

	// The other half of the bargain a handover strikes. A register only an admin
	// may write to runs a week behind the bag it is describing.
	it('lets a member add one', async () => {
		await assertSucceeds(setDoc(doc(authed(MEMBER), kitDoc('vests-1')), anItem(MEMBER)));
	});

	// Adding is a claim about a thing that exists. Removing takes something off
	// the register for the whole squad, warnings included, so it stays an admin's.
	it('refuses to let a member remove one', async () => {
		await seedItem();

		await assertFails(deleteDoc(doc(authed(MEMBER), kitDoc('ball-1'))));
	});

	// An extra is on nobody's roster next week, so the register is read-only to
	// them however they come at it.
	it('refuses to let an extra add one', async () => {
		await assertFails(setDoc(doc(authed(EXTRA), kitDoc('vests-1')), anItem(EXTRA)));
	});

	// A member's create rests on the shape checks rather than on who is asking,
	// so they are worth driving from a member's side of the rule too.
	it('holds a member to the same shape as an admin', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), kitDoc('x')), anItem(MEMBER, { kind: 'trophy' })));
		await assertFails(setDoc(doc(authed(MEMBER), kitDoc('x')), anItem(MEMBER, { holderUid: EXTRA })));
		// Signed by whoever made it, the same as a handover.
		await assertFails(setDoc(doc(authed(MEMBER), kitDoc('x')), anItem(SEASON_ADMIN)));
	});

	// The whole feature: a handover happens at the pitch between two people, and
	// routing it through an admin means it never gets recorded at all.
	it('lets any member hand an item to any other member', async () => {
		await seedItem();

		await assertSucceeds(
			updateDoc(doc(authed(OTHER_MEMBER), kitDoc('ball-1')), {
				holderUid: OTHER_MEMBER,
				updatedBy: OTHER_MEMBER,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);
	});

	it('refuses a handover from somebody outside the squad', async () => {
		await seedItem();

		await assertFails(
			updateDoc(doc(authed(EXTRA), kitDoc('ball-1')), {
				holderUid: MEMBER,
				updatedBy: EXTRA,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);
	});

	// An item is always with somebody who will still be around next week.
	// Extras come and go by definition.
	it('refuses to hand an item to somebody outside the squad', async () => {
		await seedItem();

		await assertFails(
			updateDoc(doc(authed(MEMBER), kitDoc('ball-1')), {
				holderUid: EXTRA,
				updatedBy: MEMBER,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);

		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), kitDoc('vests-1')), anItem(SEASON_ADMIN, { holderUid: EXTRA }))
		);
	});

	// The kind is what decides whether a game gets warned about a missing ball.
	// A member who could re-kind the vests as `other` could switch that warning
	// off for the whole squad, which is a different power from carrying a bag
	// home, so a member's write is a handover and nothing else.
	it('refuses to let a member rename an item or change its kind', async () => {
		await seedItem();

		await assertFails(
			updateDoc(doc(authed(MEMBER), kitDoc('ball-1')), {
				name: 'Flat ball',
				updatedBy: MEMBER,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);

		await assertFails(
			updateDoc(doc(authed(MEMBER), kitDoc('ball-1')), {
				kind: 'other',
				updatedBy: MEMBER,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);
	});

	it('lets a season admin rename one and change its kind', async () => {
		await seedItem();

		await assertSucceeds(
			updateDoc(doc(authed(SEASON_ADMIN), kitDoc('ball-1')), {
				name: 'Spare ball',
				kind: 'other',
				updatedBy: SEASON_ADMIN,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);
	});

	// The squad check is on handovers, not on the document. Enforced on every
	// write it froze exactly the item the register is complaining about: an
	// admin couldn't correct the name of something stranded until they had
	// invented a holder for it.
	it('lets an item that is already stranded be renamed without inventing a holder', async () => {
		await seedItem({ holderUid: 'left-the-squad' });

		await assertSucceeds(
			updateDoc(doc(authed(SEASON_ADMIN), kitDoc('ball-1')), {
				name: 'Old blue ball',
				updatedBy: SEASON_ADMIN,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);

		// And still can't be handed anywhere but the squad.
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), kitDoc('ball-1')), {
				holderUid: EXTRA,
				updatedBy: SEASON_ADMIN,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);
	});

	// Anybody in the squad can move an item, so a wrong handover needs a face on
	// it, the same reason the scoreboard pins `updatedBy` to the caller.
	it('refuses a handover signed as somebody else', async () => {
		await seedItem();

		await assertFails(
			updateDoc(doc(authed(OTHER_MEMBER), kitDoc('ball-1')), {
				holderUid: OTHER_MEMBER,
				updatedBy: MEMBER,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);
	});

	it('bounds what can be parked on an item', async () => {
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), kitDoc('x')), anItem(SEASON_ADMIN, { name: '' })));
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), kitDoc('x')), anItem(SEASON_ADMIN, { name: 'x'.repeat(61) }))
		);
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), kitDoc('x')), anItem(SEASON_ADMIN, { kind: 'trophy' })));
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), kitDoc('x')), anItem(SEASON_ADMIN, { payload: 'x'.repeat(200) }))
		);
	});

	// An app admin runs every season whether or not they play in one.
	it('lets an app admin who is not in the squad manage the register', async () => {
		await assertSucceeds(setDoc(doc(authed(APP_ADMIN, { admin: true }), kitDoc('vests-1')), anItem(APP_ADMIN)));
	});
});

describe('dues', () => {
	const duesCol = () => `seasons/${SEASON}/dues`;
	const dueDoc = (dueId: string) => `${duesCol()}/${dueId}`;

	const aDue = (uid: string, extras: Record<string, unknown> = {}) => ({
		uid,
		kind: 'game',
		amount: 70,
		gameId: GAME,
		status: 'owing',
		createdAt: '2026-08-30T09:00:00.000Z',
		...extras,
	});

	const seedDue = async (uid: string, extras: Record<string, unknown> = {}) => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), dueDoc(`game_${GAME}_${uid}`)), aDue(uid, extras));
		});
	};

	// The one place in this file that is not readable by everybody who can sign
	// in. The README's argument for an open group is that an extra has to be
	// able to find a game and put their hand up, and none of it reaches "who
	// still hasn't paid".
	it('lets the squad read the whole book', async () => {
		await seedDue(MEMBER);

		await assertSucceeds(getDocs(collection(authed(MEMBER), duesCol())));
		await assertSucceeds(getDocs(collection(authed(SEASON_ADMIN), duesCol())));
		await assertSucceeds(getDocs(collection(authed(APP_ADMIN, { admin: true }), duesCol())));
	});

	it("refuses to hand an extra everybody's debts", async () => {
		await seedDue(MEMBER);

		await assertFails(getDocs(collection(authed(EXTRA), duesCol())));
		await assertFails(getDoc(doc(authed(EXTRA), dueDoc(`game_${GAME}_${MEMBER}`))));
	});

	// An extra pays per game, so they have to be able to see what they owe. The
	// `where` is what makes that safe: the rule cannot be proved for a list
	// without it, exactly as on `watchers`.
	it('lets an extra read their own, and only by asking for their own', async () => {
		await seedDue(EXTRA);

		const mine = query(collection(authed(EXTRA), duesCol()), where('uid', '==', EXTRA));

		const snapshot = await assertSucceeds(getDocs(mine));
		expect(snapshot.size).toBe(1);

		await assertFails(getDocs(query(collection(authed(EXTRA), duesCol()), where('uid', '==', MEMBER))));
	});

	it('blocks the book when signed out', async () => {
		await seedDue(MEMBER);

		await assertFails(getDocs(collection(testEnv.unauthenticatedContext().firestore(), duesCol())));
	});

	it('lets a season admin raise a charge, settle it and drop it', async () => {
		const id = `game_${GAME}_${MEMBER}`;

		await assertSucceeds(setDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), aDue(MEMBER)));

		await assertSucceeds(
			updateDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), {
				status: 'paid',
				settledAt: '2026-09-02T09:00:00.000Z',
				settledBy: SEASON_ADMIN,
			})
		);

		await assertSucceeds(deleteDoc(doc(authed(SEASON_ADMIN), dueDoc(id))));
	});

	// Reporting a payment is the admin's job in this feature, and a player who
	// could report their own would be marking their own homework.
	it('refuses to let anybody but a season admin write one', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), dueDoc(`game_${GAME}_${MEMBER}`)), aDue(MEMBER)));

		await seedDue(MEMBER);

		await assertFails(
			updateDoc(doc(authed(MEMBER), dueDoc(`game_${GAME}_${MEMBER}`)), {
				status: 'paid',
				settledAt: '2026-09-02T09:00:00.000Z',
				settledBy: MEMBER,
			})
		);
		await assertFails(deleteDoc(doc(authed(MEMBER), dueDoc(`game_${GAME}_${MEMBER}`))));
	});

	// This is what makes "raise the missing charges" safe to press twice. The
	// ids are derived, so a second sweep lands on the charge that is already
	// there as an update, and an update may only settle. Without it the sweep
	// would quietly reset a charge somebody had already paid back to owing.
	it('refuses a second sweep over a charge that has already been paid', async () => {
		await seedDue(MEMBER, { status: 'paid', settledAt: '2026-09-02T09:00:00.000Z', settledBy: SEASON_ADMIN });

		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), dueDoc(`game_${GAME}_${MEMBER}`)), {
				...aDue(MEMBER),
				createdAt: '2026-09-09T09:00:00.000Z',
			})
		);
	});

	// The `Due` union in shared/types.ts, from the other side. A settled charge
	// carries who settled it; an owing one carries nobody.
	it('refuses a settlement that does not say who took the money', async () => {
		const id = `game_${GAME}_${MEMBER}`;
		await seedDue(MEMBER);

		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), { status: 'paid' }));
		await assertFails(
			updateDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), {
				status: 'paid',
				settledAt: '2026-09-02T09:00:00.000Z',
				settledBy: MEMBER,
			})
		);
	});

	it('refuses an owing charge still holding the receipt from when it was paid', async () => {
		await seedDue(MEMBER, { status: 'paid', settledAt: '2026-09-02T09:00:00.000Z', settledBy: SEASON_ADMIN });

		await assertFails(updateDoc(doc(authed(SEASON_ADMIN), dueDoc(`game_${GAME}_${MEMBER}`)), { status: 'owing' }));
	});

	it('lets an admin take a payment back, receipt and all', async () => {
		await seedDue(MEMBER, { status: 'paid', settledAt: '2026-09-02T09:00:00.000Z', settledBy: SEASON_ADMIN });

		await assertSucceeds(
			updateDoc(doc(authed(SEASON_ADMIN), dueDoc(`game_${GAME}_${MEMBER}`)), {
				status: 'owing',
				settledAt: deleteField(),
				settledBy: deleteField(),
			})
		);
	});

	it('rejects a charge the schema does not describe', async () => {
		const id = `game_${GAME}_${MEMBER}`;

		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), { ...aDue(MEMBER), payload: 'y'.repeat(50_000) })
		);
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), aDue(MEMBER, { kind: 'subscription' })));
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), aDue(MEMBER, { status: 'maybe' })));
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), aDue(MEMBER, { amount: -70 })));
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), dueDoc(id)), aDue(MEMBER, { amount: '70' })));
	});
});

// The gate itself. `onDueWrite` writes one document per person who owes, and
// these are the rules that read it: signing up is refused while it is there,
// and everything else about the season is not.
describe('a season somebody owes money to', () => {
	const debtorDoc = (uid: string) => `seasons/${SEASON}/debtors/${uid}`;
	const kitDoc = () => `seasons/${SEASON}/kit/ball-1`;

	const markAsOwing = async (uid: string) => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), debtorDoc(uid)), {
				uid,
				outstanding: 140,
				charges: 2,
				updatedAt: '2026-08-30T09:00:00.000Z',
			});
		});
	};

	it('stops a member who owes it saying they are in', async () => {
		await markAsOwing(MEMBER);

		await assertFails(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	// The case in the request: an extra pays per game, so the season they owe for
	// is the season they are trying to play another game of.
	it('stops an extra who owes it signing up for another game', async () => {
		await markAsOwing(EXTRA);

		await assertFails(setDoc(doc(authed(EXTRA), responseDoc(EXTRA)), aResponse(EXTRA, 'extra')));
	});

	it('still lets them say they are out', async () => {
		await markAsOwing(MEMBER);

		await assertSucceeds(
			setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member', { status: 'out' }))
		);
	});

	// A debt is a reason to keep somebody off the pitch, never a reason to hold
	// them inside a headcount. Somebody who said yes and then got charged has to
	// be able to take it back, or the organiser books a pitch for a player who
	// isn't coming.
	it('still lets them take back an In they gave before they owed anything', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));
		await markAsOwing(MEMBER);

		await assertSucceeds(updateDoc(doc(authed(MEMBER), responseDoc(MEMBER)), { status: 'out' }));
	});

	it('still lets them clear their answer entirely', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));
		await markAsOwing(MEMBER);

		await assertSucceeds(deleteDoc(doc(authed(MEMBER), responseDoc(MEMBER))));
	});

	it('stops them turning an Out back into an In', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member', { status: 'out' }));
		await markAsOwing(MEMBER);

		await assertFails(updateDoc(doc(authed(MEMBER), responseDoc(MEMBER)), { status: 'in' }));
	});

	it('lets them back in the moment the mark is gone', async () => {
		await markAsOwing(MEMBER);
		await assertFails(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));

		await testEnv.withSecurityRulesDisabled(async context => {
			await deleteDoc(doc(context.firestore(), debtorDoc(MEMBER)));
		});

		await assertSucceeds(setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member')));
	});

	// A season usually collects to the admin's own Swish number, and Swish refuses
	// to pay yourself, so a locked-out admin could neither settle up nor run the
	// season that would let them. Their `allow write` at the foot of the responses
	// block is what lets them through, so this is the rule those two facts meet in.
	it('lets a season admin who owes it play anyway', async () => {
		await markAsOwing(SEASON_ADMIN);

		await assertSucceeds(
			setDoc(doc(authed(SEASON_ADMIN), responseDoc(SEASON_ADMIN)), aResponse(SEASON_ADMIN, 'member'))
		);
	});

	it('lets an app admin who owes it play anyway', async () => {
		await markAsOwing(APP_ADMIN);

		await assertSucceeds(
			setDoc(doc(authed(APP_ADMIN, { admin: true }), responseDoc(APP_ADMIN)), aResponse(APP_ADMIN, 'extra'))
		);
	});

	// What is blocked is signing up, and nothing else. Somebody who owes for a
	// game they played is still in the group: they carry the ball home, they vote,
	// they read the books that say what they owe.
	it('leaves everything that is not signing up alone', async () => {
		await markAsOwing(MEMBER);

		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), kitDoc()), {
				name: 'Match ball',
				kind: 'ball',
				holderUid: OTHER_MEMBER,
				updatedBy: SEASON_ADMIN,
				updatedAt: '2026-08-30T09:00:00.000Z',
			});
		});

		await assertSucceeds(
			updateDoc(doc(authed(MEMBER), kitDoc()), {
				holderUid: MEMBER,
				updatedBy: MEMBER,
				updatedAt: '2026-08-31T09:00:00.000Z',
			})
		);
		await assertSucceeds(getDocs(collection(authed(MEMBER), `seasons/${SEASON}/dues`)));
	});

	// It is a Cloud Function's answer, and a client that could write it could sign
	// itself off. Its existence is the whole test, so a delete is as good as a
	// forged payment.
	it('is not something a client can write, admins included', async () => {
		const marker = { uid: MEMBER, outstanding: 0, charges: 0, updatedAt: '2026-08-30T09:00:00.000Z' };

		await assertFails(setDoc(doc(authed(MEMBER), debtorDoc(MEMBER)), marker));
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), debtorDoc(MEMBER)), marker));
		await assertFails(setDoc(doc(authed(APP_ADMIN, { admin: true }), debtorDoc(MEMBER)), marker));

		await markAsOwing(MEMBER);
		await assertFails(deleteDoc(doc(authed(MEMBER), debtorDoc(MEMBER))));
		await assertFails(deleteDoc(doc(authed(SEASON_ADMIN), debtorDoc(MEMBER))));
	});

	// Readable exactly as far as the charges underneath it are. It says less than
	// they do, but it still says who has not paid, and that is the one thing in
	// the app the whole group does not get to see.
	it('is readable by the person it names and by the squad, and by nobody else', async () => {
		await markAsOwing(EXTRA);

		await assertSucceeds(getDoc(doc(authed(EXTRA), debtorDoc(EXTRA))));
		await assertSucceeds(getDoc(doc(authed(SEASON_ADMIN), debtorDoc(EXTRA))));
		await assertSucceeds(getDoc(doc(authed(MEMBER), debtorDoc(EXTRA))));
		await assertSucceeds(getDoc(doc(authed(APP_ADMIN, { admin: true }), debtorDoc(EXTRA))));

		await markAsOwing(MEMBER);
		await assertFails(getDoc(doc(authed(EXTRA), debtorDoc(MEMBER))));
		await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), debtorDoc(MEMBER))));
	});

	// The books subscribe to the whole collection, to say beside each name when
	// that person was last chased. A list is granted or refused once for the
	// query, not per document, so `isSelf(uid)` cannot carry one. An extra who
	// can read their own mark still cannot ask for everybody's.
	it('can be listed by the squad, and by nobody else', async () => {
		await markAsOwing(MEMBER);

		await assertSucceeds(getDocs(collection(authed(SEASON_ADMIN), `seasons/${SEASON}/debtors`)));
		await assertSucceeds(getDocs(collection(authed(OTHER_MEMBER), `seasons/${SEASON}/debtors`)));
		await assertFails(getDocs(collection(authed(EXTRA), `seasons/${SEASON}/debtors`)));
	});
});

describe('expenses', () => {
	const expensesCol = () => `seasons/${SEASON}/expenses`;
	const expenseDoc = (expenseId: string) => `${expensesCol()}/${expenseId}`;

	const anExpense = (createdBy: string, extras: Record<string, unknown> = {}) => ({
		description: 'Match ball',
		amount: 450,
		date: '2026-09-12',
		createdBy,
		createdAt: '2026-09-12T09:00:00.000Z',
		...extras,
	});

	// Unlike the dues beside them, an expense names a ball rather than a person,
	// so it stays as readable as the rest of the app.
	it('lets anyone signed in read what the money went on', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), expenseDoc('ball-1')), anExpense(SEASON_ADMIN));
		});

		await assertSucceeds(getDocs(collection(authed(EXTRA), expensesCol())));
	});

	it('lets a season admin record one and remove it', async () => {
		await assertSucceeds(setDoc(doc(authed(SEASON_ADMIN), expenseDoc('ball-1')), anExpense(SEASON_ADMIN)));
		await assertSucceeds(deleteDoc(doc(authed(SEASON_ADMIN), expenseDoc('ball-1'))));
	});

	it('refuses to let a member spend the equipment money', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), expenseDoc('ball-1')), anExpense(MEMBER)));
	});

	// A claim about money, so a wrong one needs a face on it, the same reason a
	// kit handover is signed.
	it("refuses an expense signed in somebody else's name", async () => {
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), expenseDoc('ball-1')), anExpense(MEMBER)));
	});

	it('rejects an expense the schema does not describe', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), expenseDoc('ball-1')), {
				...anExpense(SEASON_ADMIN),
				payload: 'y'.repeat(50_000),
			})
		);
		// There is one place the money can come from, so there is no field saying
		// which. An expense that names a pot is a client that thinks otherwise.
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), expenseDoc('ball-1')), anExpense(SEASON_ADMIN, { pot: 'entry' }))
		);
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), expenseDoc('ball-1')), anExpense(SEASON_ADMIN, { description: '' }))
		);
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), expenseDoc('ball-1')), anExpense(SEASON_ADMIN, { date: '2026-09' }))
		);
	});
});

describe('receipts', () => {
	const receiptsCol = () => `seasons/${SEASON}/receipts`;
	const receiptDoc = (receiptId: string) => `${receiptsCol()}/${receiptId}`;

	const aReceipt = (uploadedBy: string, extras: Record<string, unknown> = {}) => ({
		name: 'Pitch invoice, spring 2026',
		contentType: 'application/pdf',
		size: 318_000,
		uploadedBy,
		uploadedAt: '2026-09-12T09:00:00.000Z',
		...extras,
	});

	const seedReceipt = async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), receiptDoc('r1')), aReceipt(SEASON_ADMIN));
		});
	};

	// The same audience as the dues and for the same reason. An expense names a
	// ball, a receipt names what the season cost, which is the squad's business
	// and nobody else's.
	it('lets the squad read them and nobody else', async () => {
		await seedReceipt();

		await assertSucceeds(getDocs(collection(authed(MEMBER), receiptsCol())));
		await assertSucceeds(getDocs(collection(authed(SEASON_ADMIN), receiptsCol())));
		await assertSucceeds(getDocs(collection(authed(APP_ADMIN, { admin: true }), receiptsCol())));

		await assertFails(getDocs(collection(authed(EXTRA), receiptsCol())));
		await assertFails(getDoc(doc(authed(EXTRA), receiptDoc('r1'))));
	});

	it('lets a season admin add one and take it back', async () => {
		await assertSucceeds(setDoc(doc(authed(SEASON_ADMIN), receiptDoc('r1')), aReceipt(SEASON_ADMIN)));
		await assertSucceeds(deleteDoc(doc(authed(SEASON_ADMIN), receiptDoc('r1'))));
	});

	// A file going to somebody's payroll department, so unlike the kit register
	// this is not a thing any member may swap.
	it('refuses to let a member add or remove one', async () => {
		await assertFails(setDoc(doc(authed(MEMBER), receiptDoc('r1')), aReceipt(MEMBER)));

		await seedReceipt();
		await assertFails(deleteDoc(doc(authed(MEMBER), receiptDoc('r1'))));
	});

	it("refuses a receipt signed in somebody else's name", async () => {
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), receiptDoc('r1')), aReceipt(MEMBER)));
	});

	it('lets a season admin rename one', async () => {
		await seedReceipt();

		await assertSucceeds(updateDoc(doc(authed(SEASON_ADMIN), receiptDoc('r1')), { name: 'Pitch invoice, autumn' }));
		await assertSucceeds(
			updateDoc(doc(authed(APP_ADMIN, { admin: true }), receiptDoc('r1')), { name: 'Pitch invoice, 2026' })
		);
	});

	// Filed back when they ran the season. Still in the squad, so still the
	// person who knows what the file is.
	it('lets the uploader rename their own once they are no longer an admin', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), receiptDoc('r1')), aReceipt(MEMBER));
		});

		await assertSucceeds(updateDoc(doc(authed(MEMBER), receiptDoc('r1')), { name: 'Pitch invoice, autumn' }));
	});

	it("refuses a member a rename of somebody else's", async () => {
		await seedReceipt();

		await assertFails(updateDoc(doc(authed(MEMBER), receiptDoc('r1')), { name: 'Pitch invoice, autumn' }));
	});

	it('refuses the uploader once they have left the squad', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			await setDoc(doc(context.firestore(), receiptDoc('r1')), aReceipt(EXTRA));
		});

		await assertFails(updateDoc(doc(authed(EXTRA), receiptDoc('r1')), { name: 'Pitch invoice, autumn' }));
	});

	// Everything else describes the object beside it, so changing it is either a
	// lie about the bytes or a re-upload, and a re-upload mints a new id.
	it('refuses an edit to anything but the name, even by an admin', async () => {
		await seedReceipt();

		const receipt = doc(authed(SEASON_ADMIN), receiptDoc('r1'));

		await assertFails(updateDoc(receipt, { size: 1 }));
		await assertFails(updateDoc(receipt, { contentType: 'image/png' }));
		await assertFails(updateDoc(receipt, { uploadedBy: MEMBER }));
		await assertFails(
			updateDoc(receipt, { name: 'Pitch invoice, autumn', uploadedAt: '2026-10-01T00:00:00.000Z' })
		);
	});

	it('refuses a rename to nothing or to something too long', async () => {
		await seedReceipt();

		const receipt = doc(authed(SEASON_ADMIN), receiptDoc('r1'));

		await assertFails(updateDoc(receipt, { name: '' }));
		await assertFails(updateDoc(receipt, { name: 'x'.repeat(101) }));
		await assertFails(updateDoc(receipt, { name: 42 }));
	});

	it('rejects a receipt the schema does not describe', async () => {
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), receiptDoc('r1')), aReceipt(SEASON_ADMIN, { contentType: 'text/html' }))
		);
		await assertFails(
			setDoc(doc(authed(SEASON_ADMIN), receiptDoc('r1')), aReceipt(SEASON_ADMIN, { size: 20_000_000 }))
		);
		await assertFails(setDoc(doc(authed(SEASON_ADMIN), receiptDoc('r1')), aReceipt(SEASON_ADMIN, { name: '' })));
		// The path is derived from the two ids, so a stored one is a second copy
		// of the same fact that could point at another season's file.
		await assertFails(
			setDoc(
				doc(authed(SEASON_ADMIN), receiptDoc('r1')),
				aReceipt(SEASON_ADMIN, { path: 'seasons/other/receipts/r1' })
			)
		);
	});
});

describe('collection-group reads', () => {
	// The games list loads "my answer to every game" in a single listener, which
	// needs a recursive-wildcard read rule on top of the nested one.
	it('lets a user query their own responses across every game', async () => {
		await setDoc(doc(authed(MEMBER), responseDoc(MEMBER)), aResponse(MEMBER, 'member'));

		const mine = query(collectionGroup(authed(MEMBER), 'responses'), where('uid', '==', MEMBER));

		const snapshot = await assertSucceeds(getDocs(mine));
		expect(snapshot.size).toBe(1);
	});

	it('blocks the same query when signed out', async () => {
		const db = testEnv.unauthenticatedContext().firestore();

		await assertFails(getDocs(query(collectionGroup(db, 'responses'), where('uid', '==', MEMBER))));
	});

	// The same arrangement for the bell, so the season's home screen can draw one
	// on every game it lists off one listener rather than a read per row.
	it('lets a user query the games they are following, across every one', async () => {
		await setDoc(doc(authed(MEMBER), `seasons/${SEASON}/games/${GAME}/watchers/${MEMBER}`), {
			uid: MEMBER,
			createdAt: '2026-08-30T09:00:00.000Z',
		});

		const mine = query(collectionGroup(authed(MEMBER), 'watchers'), where('uid', '==', MEMBER));

		const snapshot = await assertSucceeds(getDocs(mine));
		expect(snapshot.size).toBe(1);
	});

	// The whole point of matching on the field rather than waving the collection
	// through: this is the query the rule for responses would have allowed, and
	// who is following a game stays as private as it was.
	it("refuses to hand anybody somebody else's following, or everybody's", async () => {
		await assertFails(
			getDocs(query(collectionGroup(authed(MEMBER), 'watchers'), where('uid', '==', OTHER_MEMBER)))
		);
		await assertFails(
			getDocs(query(collectionGroup(authed(APP_ADMIN, { admin: true }), 'watchers'), where('uid', '==', MEMBER)))
		);
		await assertFails(getDocs(collectionGroup(authed(MEMBER), 'watchers')));
	});

	// A season's home names money still owed to another season, off one listener
	// over every season's marks. An extra outside the squad is the case that
	// matters: they cannot list a season's debtors, and still get their own.
	it('lets a user query what they owe, across every season', async () => {
		await testEnv.withSecurityRulesDisabled(async context => {
			for (const season of [SEASON, 'season-2']) {
				await setDoc(doc(context.firestore(), `seasons/${season}/debtors/${EXTRA}`), {
					uid: EXTRA,
					outstanding: 70,
					charges: 1,
					updatedAt: '2026-08-30T09:00:00.000Z',
				});
			}
		});

		const mine = query(collectionGroup(authed(EXTRA), 'debtors'), where('uid', '==', EXTRA));

		const snapshot = await assertSucceeds(getDocs(mine));
		expect(snapshot.size).toBe(2);
	});

	// Nobody gets another player's marks this way, app admins included. The squad
	// reads who owes through the season's own debtors list.
	it("refuses to hand anybody somebody else's debts, or everybody's", async () => {
		await assertFails(getDocs(query(collectionGroup(authed(MEMBER), 'debtors'), where('uid', '==', EXTRA))));
		await assertFails(
			getDocs(query(collectionGroup(authed(APP_ADMIN, { admin: true }), 'debtors'), where('uid', '==', EXTRA)))
		);
		await assertFails(getDocs(collectionGroup(authed(MEMBER), 'debtors')));
		await assertFails(
			getDocs(
				query(
					collectionGroup(testEnv.unauthenticatedContext().firestore(), 'debtors'),
					where('uid', '==', EXTRA)
				)
			)
		);
	});
});

describe('everything else', () => {
	it('denies collections the rules never mention', async () => {
		await assertFails(getDoc(doc(authed(MEMBER), 'secrets/whatever')));
		await assertFails(setDoc(doc(authed(MEMBER), 'secrets/whatever'), { a: 1 }));
	});
});
