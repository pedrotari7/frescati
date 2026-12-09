import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions';
import type { Signup } from '../../shared/types';
import { NOTIFICATION_PREF, buildSignupReplyPush } from '../../shared/notifications';
import { signupReplyOf } from '../../shared/signup';
import { db, REGION } from './lib/firebase';
import { getAppAdminUids, getDisplayName, getSeason } from './lib/data';
import { EMAIL_SECRETS } from './lib/email';
import { sendPush } from './lib/push';
import { instrument } from './lib/sentry';

/** How many have said yes and no to a season, read after the write being announced. */
const tally = async (seasonId: string): Promise<{ yes: number; no: number }> => {
	const snapshot = await db.collection(`seasons/${seasonId}/signups`).select('status').get();
	const statuses = snapshot.docs.map(doc => doc.get('status'));

	return {
		yes: statuses.filter(status => status === 'yes').length,
		no: statuses.filter(status => status === 'no').length,
	};
};

/**
 * Tells the app admins every time somebody answers a season that is signing
 * up, a no and a taken-back answer as much as a yes.
 *
 * Behind its own switch, `signupReplies`, which only app admins see. Somebody
 * answering their own question is not news to them, so the replier is never
 * told about themselves.
 *
 * Only while the season is a loud draft. A quiet season is quiet for everything
 * about its sign-up, and once it is confirmed the answers are history, which is
 * also what keeps the cascade that deletes a season's answers from announcing
 * each one as withdrawn.
 */
export const onSignupWrite = onDocumentWritten(
	{ document: 'seasons/{seasonId}/signups/{uid}', region: REGION, secrets: EMAIL_SECRETS },
	instrument('onSignupWrite', async event => {
		const before = event.data?.before.data() as Signup | undefined;
		const after = event.data?.after.data() as Signup | undefined;
		const reply = signupReplyOf(before?.status, after?.status);
		if (!reply) return;

		const { seasonId, uid } = event.params;
		const season = await getSeason(seasonId);
		if (!season || season.status !== 'draft' || season.quiet) return;

		const admins = (await getAppAdminUids()).filter(admin => admin !== uid);
		if (admins.length === 0) return;

		const [displayName, counts] = await Promise.all([getDisplayName(uid), tally(seasonId)]);

		const sent = await sendPush(
			admins,
			buildSignupReplyPush({ seasonId, seasonName: season.name, uid, displayName, reply, ...counts }),
			NOTIFICATION_PREF.signupReply
		);

		logger.info('Told the app admins about a sign-up answer', { seasonId, uid, reply, ...sent });
	})
);
