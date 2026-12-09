import { onSignupWrite } from '../src/onSignupWrite';
import * as push from '../src/lib/push';
import { buildSignupReplyPush } from '../../shared/notifications';
import type { SignupStatus } from '../../shared/types';
import { clearAuth, clearFirestore, getDb, writeSeason, writeUser, writtenEvent } from './helpers';

/**
 * The app admins hear about every answer to a season that is signing up.
 *
 * FCM has no emulator, so the sender is spied on. The season, the users and
 * the other answers are real documents, which is what the totals are read from.
 */

const SEASON_ID = 'season-1';
const ADMIN = 'app-admin';
const OTHER_ADMIN = 'other-admin';
const PLAYER = 'player';
const ZOE = 'zoe';

const answer = (status: SignupStatus) => ({
	uid: ZOE,
	status,
	answeredAt: '2026-12-01T10:00:00.000Z',
	updatedAt: '2026-12-01T10:00:00.000Z',
});

const writeAnswer = (uid: string, status: SignupStatus) =>
	getDb()
		.doc(`seasons/${SEASON_ID}/signups/${uid}`)
		.set({ ...answer(status), uid });

const run = (before?: SignupStatus, after?: SignupStatus, uid = ZOE) =>
	onSignupWrite.run(
		writtenEvent(
			{ seasonId: SEASON_ID, uid },
			before ? { ...answer(before), uid } : undefined,
			after ? { ...answer(after), uid } : undefined
		)
	);

beforeEach(async () => {
	await clearFirestore();
	await clearAuth();
	await writeUser(ADMIN, { isAppAdmin: true });
	await writeUser(OTHER_ADMIN, { isAppAdmin: true });
	await writeUser(PLAYER);
	await writeUser(ZOE, { displayName: 'Zoe Lindqvist' });
	await writeSeason(SEASON_ID, { name: 'Spring 2027', status: 'draft', memberUids: [] });
});

afterEach(() => vi.restoreAllMocks());

describe('onSignupWrite', () => {
	it('tells every app admin, and nobody else, with the totals after the answer', async () => {
		await writeAnswer(PLAYER, 'yes');
		await writeAnswer('someone', 'no');
		await writeAnswer(ZOE, 'yes');
		const sendSpy = vi.spyOn(push, 'sendPush');

		await run(undefined, 'yes');

		expect(sendSpy).toHaveBeenCalledWith(
			expect.arrayContaining([ADMIN, OTHER_ADMIN]),
			buildSignupReplyPush({
				seasonId: SEASON_ID,
				seasonName: 'Spring 2027',
				uid: ZOE,
				displayName: 'Zoe Lindqvist',
				reply: 'yes',
				yes: 2,
				no: 1,
			}),
			'signupReplies'
		);
		expect(sendSpy.mock.calls[0][0]).not.toContain(PLAYER);
	});

	it('announces a no and a taken-back answer too', async () => {
		const sendSpy = vi.spyOn(push, 'sendPush');

		await run(undefined, 'no');
		await run('no', undefined);

		expect(sendSpy.mock.calls.map(call => call[1].title)).toEqual([
			'Zoe Lindqvist is not joining Spring 2027',
			'Zoe Lindqvist took back their answer to Spring 2027',
		]);
	});

	it('says nothing when the same answer is saved again', async () => {
		const sendSpy = vi.spyOn(push, 'sendPush');

		await run('yes', 'yes');

		expect(sendSpy).not.toHaveBeenCalled();
	});

	it('does not tell an admin about their own answer', async () => {
		const sendSpy = vi.spyOn(push, 'sendPush');

		await run(undefined, 'yes', ADMIN);

		expect(sendSpy.mock.calls[0][0]).toEqual([OTHER_ADMIN]);
	});

	it('stays silent for a quiet season and once the season is confirmed', async () => {
		const sendSpy = vi.spyOn(push, 'sendPush');

		await writeSeason(SEASON_ID, { status: 'draft', quiet: true, memberUids: [] });
		await run(undefined, 'yes');
		await writeSeason(SEASON_ID, { status: 'active', memberUids: [ZOE] });
		await run('yes', undefined);

		expect(sendSpy).not.toHaveBeenCalled();
	});
});
