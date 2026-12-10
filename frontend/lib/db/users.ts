import { arrayUnion, setDoc, updateDoc } from 'firebase/firestore';
import type { DocumentData, Unsubscribe } from 'firebase/firestore';
import type { AppUser, NotificationPrefs, Presence } from '@shared/types';
import { normaliseNotificationPrefs } from '@shared/notifications';
import { byDisplayName } from '@shared/format';
import { presenceCol, presenceDoc, userDoc, usersCol } from './paths';
import { subscribeToCollection, subscribeToDoc } from './subscribe';

/** The document id *is* the uid. Trust it over a field that could be missing. */
const toUser = (id: string, data: DocumentData): AppUser => ({ ...(data as AppUser), uid: id });

/**
 * Everyone who has ever signed in. Small by design, this is one football
 * group, and needed in full by the admin member picker and every roster,
 * which renders names for uids stored on seasons and responses.
 *
 * Sorted here rather than with `orderBy('displayName')`: Firestore drops
 * documents that lack the ordering field, so a half-written profile would
 * vanish from the list entirely instead of just looking incomplete.
 */
export const subscribeToUsers = (onChange: (users: AppUser[]) => void, onError: (error: Error) => void): Unsubscribe =>
	subscribeToCollection(
		usersCol(),
		docs => docs.map(d => toUser(d.id, d.data())).sort(byDisplayName),
		onChange,
		onError
	);

/** One person, live. Used for the signed-in user's own notification settings. */
export const subscribeToUser = (
	uid: string,
	onChange: (user: AppUser | null) => void,
	onError: (error: Error) => void
): Unsubscribe => subscribeToDoc(userDoc(uid), snapshot => toUser(snapshot.id, snapshot.data()), onChange, onError);

/**
 * Which kinds of notification this person wants. Honoured by `sendPush` on the
 * backend, which skips anyone who has switched a kind off.
 *
 * Normalised on the way out rather than written through: the screen builds its
 * state by spreading whatever the profile holds over the defaults, and security
 * rules bound this map to exactly four keys.
 */
export const setNotificationPrefs = (uid: string, notificationPrefs: NotificationPrefs) =>
	updateDoc(userDoc(uid), { notificationPrefs: normaliseNotificationPrefs(notificationPrefs) });

/**
 * Move somebody's last-visit stamp forward. Self-written, `shared/visit.ts` says
 * what counts as a visit and `useLastSeen` decides when one has happened.
 *
 * A whole-document `setDoc`, because the document is nothing but the stamp and
 * the first visit is the one that creates it. It used to be an `updateDoc` on
 * the profile, where a write that created the document would have left a
 * nameless row in every roster. Presence is in no roster, so that can't happen.
 */
export const recordVisit = (uid: string, at: string) => setDoc(presenceDoc(uid), { uid, lastSeenAt: at });

/**
 * When everybody last came by, keyed by uid, for `/admin/activity` and nothing
 * else. The rules refuse this list to anybody but an app admin.
 *
 * Keyed on the document id rather than the `uid` field, for the reason
 * `toUser` gives.
 */
export const subscribeToPresence = (
	onChange: (byUid: Map<string, string>) => void,
	onError: (error: Error) => void
): Unsubscribe =>
	subscribeToCollection<[string, string]>(
		presenceCol(),
		docs => docs.map(d => [d.id, (d.data() as Presence).lastSeenAt]),
		entries => onChange(new Map(entries)),
		onError
	);

/**
 * This player reached the last slide of a season's recap, so it stops taking
 * over their home screen. `arrayUnion` so two devices finishing it at once both
 * land, and so watching it again writes nothing new.
 */
export const markRecapWatched = (uid: string, seasonId: string) =>
	updateDoc(userDoc(uid), { recapsWatched: arrayUnion(seasonId) });
