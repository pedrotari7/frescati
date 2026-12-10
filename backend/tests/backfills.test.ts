import { FieldValue } from 'firebase-admin/firestore';
import { lateEntryNote } from '../../shared/finances';
import { main as backfillKickoffMillis } from '../scripts/backfillKickoffMillis';
import { LATE_ENTRY_NOTE, main as backfillLateEntries } from '../scripts/backfillLateEntries';
import { main as backfillLedgerSeed } from '../scripts/backfillLedgerSeed';
import { main as backfillLedgerTeams } from '../scripts/backfillLedgerTeams';
import { main as backfillMotmTurnout } from '../scripts/backfillMotmTurnout';
import { main as backfillMotmVoters } from '../scripts/backfillMotmVoters';
import { main as backfillPresence } from '../scripts/backfillPresence';
import { main as backfillRecapReady } from '../scripts/backfillRecapReady';
import { main as backfillResponseSeason } from '../scripts/backfillResponseSeason';
import * as push from '../src/lib/push';
import type { ScriptContext } from '../scripts/lib/script';
import {
	clearAuth,
	clearFirestore,
	getDb,
	readMotm,
	readMotmVoters,
	writeGame,
	writeMotmVote,
	writeSeason,
	writeTeams,
	writeUser,
} from './helpers';
import type { Mock, MockInstance } from 'vitest';

/**
 * The one-shot repairs, and the line all six of them walk.
 *
 * Every one but the recap stamp exists because a field was added after the data was, so each has to
 * reconstruct history from a second copy of it. That makes them the scripts most
 * able to do quiet damage: a backfill that guesses writes a plausible number
 * into a permanent record, and a replay years later preserves the guess rather
 * than correcting it.
 *
 * So the interesting half of each is not the filling in. It is the refusing:
 * every one of them skips and reports rather than inventing an answer when the
 * source it reads back is gone, incomplete, or no longer describes the same
 * game. Those branches are what these mostly cover, because they are the ones
 * nobody exercises by running the script on a healthy database.
 */

const SEASON_ID = 'season-1';
const GAME_ID = 'game-1';

const context = ({ dryRun = false, args = [] as string[] } = {}): ScriptContext => ({
	db: getDb(),
	projectId: 'demo-frescati',
	dryRun,
	args,
});

/**
 * What the script printed, both streams: every skip goes to `console.error`,
 * which setup.ts deliberately leaves unmocked, so this file spies on it for the
 * length of each test rather than globally.
 */
let errors: MockInstance;

const output = (): string =>
	[...(console.log as Mock).mock.calls, ...errors.mock.calls].map(call => call.map(String).join(' ')).join('\n');

const ledgerEntry = (overrides: Record<string, unknown> = {}) => ({
	seasonId: SEASON_ID,
	gameId: GAME_ID,
	kickoff: '2026-09-01T17:00:00.000Z',
	kickoffMillis: Date.parse('2026-09-01T17:00:00.000Z'),
	finalisedAt: '2026-09-01T21:00:00.000Z',
	before: { anna: 1500, bosse: 1480 },
	after: { anna: 1512, bosse: 1468 },
	positions: { anna: 0, bosse: 1 },
	...overrides,
});

const writeLedger = (gameId: string, overrides: Record<string, unknown> = {}) =>
	getDb()
		.doc(`ratingLedger/${gameId}`)
		.set(ledgerEntry({ gameId, ...overrides }));

const readLedger = async (gameId: string) => (await getDb().doc(`ratingLedger/${gameId}`).get()).data();

const writeResult = (gameId: string, changes: { uid: string; before: number | null }[]) =>
	getDb()
		.doc(`seasons/${SEASON_ID}/games/${gameId}/tournament/result`)
		.set({ standings: [], changes, finalisedAt: '2026-09-01T21:00:00.000Z', finalisedBy: null });

beforeEach(async () => {
	await clearFirestore();
	await clearAuth();
	errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => errors.mockRestore());

describe('backfill-kickoff-millis', () => {
	beforeEach(() => writeSeason(SEASON_ID));

	it('fills in a mirror that was never written', async () => {
		// Rules enforce the response deadline against this number because they
		// cannot parse ISO 8601, and a game missing it is answerable forever.
		await writeGame(SEASON_ID, GAME_ID, { kickoff: '2026-09-01T17:00:00.000Z' });
		await getDb().doc(`seasons/${SEASON_ID}/games/${GAME_ID}`).update({ kickoffMillis: FieldValue.delete() });

		await backfillKickoffMillis(context());

		const game = await getDb().doc(`seasons/${SEASON_ID}/games/${GAME_ID}`).get();
		expect(game.get('kickoffMillis')).toBe(Date.parse('2026-09-01T17:00:00.000Z'));
	});

	it('corrects a mirror that drifted, which is the sharper case', async () => {
		// A wrong mirror is worse than an absent one: the deadline is enforced
		// against the wrong instant, silently, rather than not at all.
		await writeGame(SEASON_ID, GAME_ID, { kickoff: '2026-09-01T17:00:00.000Z', kickoffMillis: 1 });

		await backfillKickoffMillis(context());

		const game = await getDb().doc(`seasons/${SEASON_ID}/games/${GAME_ID}`).get();
		expect(game.get('kickoffMillis')).toBe(Date.parse('2026-09-01T17:00:00.000Z'));
	});

	it('leaves a calendar that already agrees alone', async () => {
		await writeGame(SEASON_ID, GAME_ID);

		await backfillKickoffMillis(context());

		expect(output()).toContain('Nothing to do.');
	});

	it('writes nothing on a dry run', async () => {
		await writeGame(SEASON_ID, GAME_ID, { kickoff: '2026-09-01T17:00:00.000Z', kickoffMillis: 1 });

		await backfillKickoffMillis(context({ dryRun: true }));

		const game = await getDb().doc(`seasons/${SEASON_ID}/games/${GAME_ID}`).get();
		expect(game.get('kickoffMillis')).toBe(1);
		expect(output()).toContain('Dry run, nothing written.');
	});
});

describe('backfill-response-season', () => {
	const responsePath = `seasons/${SEASON_ID}/games/${GAME_ID}/responses/anna`;

	beforeEach(async () => {
		await writeSeason(SEASON_ID);
		await writeGame(SEASON_ID, GAME_ID);
	});

	it('fills in the season on an answer that predates the field', async () => {
		await getDb().doc(responsePath).set({ status: 'in', role: 'member' });

		await backfillResponseSeason(context());

		expect((await getDb().doc(responsePath).get()).get('seasonId')).toBe(SEASON_ID);
	});

	it('corrects a season that does not match the path', async () => {
		await getDb().doc(responsePath).set({ status: 'in', role: 'member', seasonId: 'other' });

		await backfillResponseSeason(context());

		expect((await getDb().doc(responsePath).get()).get('seasonId')).toBe(SEASON_ID);
	});

	it('leaves a responses collection that is not under a season alone', async () => {
		await getDb().doc('other/x/games/g/responses/u').set({ status: 'in' });
		await getDb().doc('seasons/s/notgames/g/responses/u').set({ status: 'in' });

		await backfillResponseSeason(context());

		expect((await getDb().doc('other/x/games/g/responses/u').get()).get('seasonId')).toBeUndefined();
		expect((await getDb().doc('seasons/s/notgames/g/responses/u').get()).get('seasonId')).toBeUndefined();
	});

	it('leaves answers that already agree alone', async () => {
		await getDb().doc(responsePath).set({ status: 'in', role: 'member', seasonId: SEASON_ID });

		await backfillResponseSeason(context());

		expect(output()).toContain('Nothing to do.');
	});

	it('writes nothing on a dry run', async () => {
		await getDb().doc(responsePath).set({ status: 'in', role: 'member' });

		await backfillResponseSeason(context({ dryRun: true }));

		expect((await getDb().doc(responsePath).get()).get('seasonId')).toBeUndefined();
		expect(output()).toContain('Dry run, nothing written.');
	});
});

describe('backfill-presence', () => {
	const readPresence = async (uid: string) => (await getDb().doc(`presence/${uid}`).get()).data();
	const readProfile = async (uid: string) => (await getDb().doc(`users/${uid}`).get()).data();

	it('moves the stamp off the profile and into presence', async () => {
		await writeUser('anna', { lastSeenAt: '2026-12-01T19:00:00.000Z' });

		await backfillPresence(context());

		expect(await readPresence('anna')).toEqual({ uid: 'anna', lastSeenAt: '2026-12-01T19:00:00.000Z' });
		expect(await readProfile('anna')).not.toHaveProperty('lastSeenAt');
		expect((await readProfile('anna'))?.displayName).toBe('Test Player');
	});

	// A copy of the app that has already updated writes presence directly, so
	// what is left on the profile can only be older. Copying it across would
	// move somebody's last visit backwards.
	it('keeps a later stamp presence already holds, and still clears the profile', async () => {
		await writeUser('anna', { lastSeenAt: '2026-12-01T19:00:00.000Z' });
		await getDb().doc('presence/anna').set({ uid: 'anna', lastSeenAt: '2026-12-09T08:00:00.000Z' });

		await backfillPresence(context());

		expect((await readPresence('anna'))?.lastSeenAt).toBe('2026-12-09T08:00:00.000Z');
		expect(await readProfile('anna')).not.toHaveProperty('lastSeenAt');
	});

	it('replaces an earlier stamp in presence with the later one on the profile', async () => {
		await writeUser('anna', { lastSeenAt: '2026-12-09T08:00:00.000Z' });
		await getDb().doc('presence/anna').set({ uid: 'anna', lastSeenAt: '2026-12-01T19:00:00.000Z' });

		await backfillPresence(context());

		expect((await readPresence('anna'))?.lastSeenAt).toBe('2026-12-09T08:00:00.000Z');
	});

	/**
	 * A copy of the app writing between the script's read and its writes. The
	 * profile list is the read that matters, so the write lands the moment it
	 * resolves, which is the window the preconditions exist to close.
	 */
	const racing = async (write: () => Promise<unknown>, run: () => Promise<void>) => {
		const db = getDb();
		const collection = db.collection.bind(db);
		const spy = vi.spyOn(db, 'collection').mockImplementation(path => {
			const ref = collection(path);
			if (path !== 'users') return ref;

			const get = ref.get.bind(ref);
			ref.get = async () => {
				const snapshot = await get();
				await write();
				return snapshot;
			};
			return ref;
		});

		try {
			await run();
		} finally {
			spy.mockRestore();
		}
	};

	it('leaves a profile stamped after it was read for the next run', async () => {
		await writeUser('anna', { lastSeenAt: '2026-12-01T19:00:00.000Z' });

		await racing(
			() => getDb().doc('users/anna').update({ lastSeenAt: '2026-12-10T08:00:00.000Z' }),
			() => backfillPresence(context())
		);

		expect((await readProfile('anna'))?.lastSeenAt).toBe('2026-12-10T08:00:00.000Z');
		expect(output()).toContain('1 changed while this ran and were left alone');

		await backfillPresence(context());

		expect((await readPresence('anna'))?.lastSeenAt).toBe('2026-12-10T08:00:00.000Z');
		expect(await readProfile('anna')).not.toHaveProperty('lastSeenAt');
	});

	it('does not move presence backwards over a visit stamped after it was read', async () => {
		await writeUser('anna', { lastSeenAt: '2026-12-05T19:00:00.000Z' });
		await getDb().doc('presence/anna').set({ uid: 'anna', lastSeenAt: '2026-12-01T19:00:00.000Z' });

		await racing(
			() => getDb().doc('presence/anna').set({ uid: 'anna', lastSeenAt: '2026-12-10T08:00:00.000Z' }),
			() => backfillPresence(context())
		);

		expect((await readPresence('anna'))?.lastSeenAt).toBe('2026-12-10T08:00:00.000Z');
		expect((await readProfile('anna'))?.lastSeenAt).toBe('2026-12-05T19:00:00.000Z');
	});

	it('does not overwrite a presence document created after it was read', async () => {
		await writeUser('anna', { lastSeenAt: '2026-12-05T19:00:00.000Z' });

		await racing(
			() => getDb().doc('presence/anna').set({ uid: 'anna', lastSeenAt: '2026-12-10T08:00:00.000Z' }),
			() => backfillPresence(context())
		);

		expect((await readPresence('anna'))?.lastSeenAt).toBe('2026-12-10T08:00:00.000Z');
	});

	it('has nothing to do when no profile carries the stamp', async () => {
		await writeUser('anna');

		await backfillPresence(context());

		expect(output()).toContain('Nothing to do.');
		expect(await readPresence('anna')).toBeUndefined();
	});

	it('writes nothing on a dry run', async () => {
		await writeUser('anna', { lastSeenAt: '2026-12-01T19:00:00.000Z' });

		await backfillPresence(context({ dryRun: true }));

		expect(await readPresence('anna')).toBeUndefined();
		expect((await readProfile('anna'))?.lastSeenAt).toBe('2026-12-01T19:00:00.000Z');
		expect(output()).toContain('Dry run, nothing written.');
	});
});

describe('backfill-ledger-seed', () => {
	it('records what the unrated were seeded at, from the result it was rated into', async () => {
		await writeLedger(GAME_ID, { before: { anna: null, bosse: 1480 } });
		await writeResult(GAME_ID, [
			{ uid: 'anna', before: 1493.5 },
			{ uid: 'bosse', before: 1480 },
		]);

		await backfillLedgerSeed(context());

		expect((await readLedger(GAME_ID))?.seedElo).toBe(1493.5);
	});

	it('skips a game whose result is gone rather than guessing', async () => {
		// A plausible seed is unrecoverable once the result is missing, and
		// writing a guess would replace a visible gap with an invisible wrong
		// answer that every later replay preserves.
		await writeLedger(GAME_ID, { before: { anna: null } });

		await backfillLedgerSeed(context());

		expect((await readLedger(GAME_ID))?.seedElo).toBeUndefined();
		expect(output()).toContain('no result document, skipped');
	});

	it('skips a result that does not cover every unrated player', async () => {
		await writeLedger(GAME_ID, { before: { anna: null, bosse: null } });
		await writeResult(GAME_ID, [{ uid: 'anna', before: 1493.5 }]);

		await backfillLedgerSeed(context());

		expect((await readLedger(GAME_ID))?.seedElo).toBeUndefined();
		expect(output()).toContain('does not cover every unrated player, skipped');
	});

	it('skips a result that disagrees with itself about the seed', async () => {
		// Everybody unrated in one game seeds at the same average, so these are
		// copies of one number. Disagreeing means the result is no longer the one
		// this entry was computed from, and neither copy can be trusted.
		await writeLedger(GAME_ID, { before: { anna: null, bosse: null } });
		await writeResult(GAME_ID, [
			{ uid: 'anna', before: 1493.5 },
			{ uid: 'bosse', before: 1502.25 },
		]);

		await backfillLedgerSeed(context());

		expect((await readLedger(GAME_ID))?.seedElo).toBeUndefined();
		expect(output()).toContain('disagrees with itself about the seed, skipped');
	});

	it('leaves an entry where nobody was unrated without a seed', async () => {
		// There was no seed to record, so absent is the correct state rather than
		// a gap to fill.
		await writeLedger(GAME_ID);
		await writeResult(GAME_ID, [{ uid: 'anna', before: 1500 }]);

		await backfillLedgerSeed(context());

		expect(await readLedger(GAME_ID)).not.toHaveProperty('seedElo');
		expect(output()).toContain('Nothing to do.');
	});

	it('leaves an entry that already carries one alone', async () => {
		await writeLedger(GAME_ID, { before: { anna: null }, seedElo: 1400 });
		await writeResult(GAME_ID, [{ uid: 'anna', before: 1493.5 }]);

		await backfillLedgerSeed(context());

		expect((await readLedger(GAME_ID))?.seedElo).toBe(1400);
	});

	it('writes nothing on a dry run', async () => {
		await writeLedger(GAME_ID, { before: { anna: null } });
		await writeResult(GAME_ID, [{ uid: 'anna', before: 1493.5 }]);

		await backfillLedgerSeed(context({ dryRun: true }));

		expect((await readLedger(GAME_ID))?.seedElo).toBeUndefined();
		expect(output()).toContain('Dry run, nothing written.');
	});
});

describe('backfill-ledger-teams', () => {
	beforeEach(() => writeSeason(SEASON_ID));

	it('records who played with whom, from the sheet the game was rated against', async () => {
		// Safe to read back years later for exactly the reason a replay can: a
		// confirmed game's lineup is never rebuilt.
		await writeLedger(GAME_ID, { positions: { anna: 0, bosse: 1 } });
		await writeGame(SEASON_ID, GAME_ID);
		await writeTeams(SEASON_ID, GAME_ID, [['anna'], ['bosse']]);

		await backfillLedgerTeams(context());

		expect((await readLedger(GAME_ID))?.teams).toEqual({ anna: 0, bosse: 1 });
	});

	it('skips a game whose team sheet is gone', async () => {
		await writeLedger(GAME_ID);

		await backfillLedgerTeams(context());

		expect(await readLedger(GAME_ID)).not.toHaveProperty('teams');
		expect(output()).toContain('no team sheet, skipped');
	});

	it('skips a sheet that names a different squad than the entry rated', async () => {
		// The two have to describe the same game. If a lineup was somehow
		// rewritten after the ratings were applied, copying it across would
		// record teams nobody played on.
		await writeLedger(GAME_ID, { positions: { anna: 0, bosse: 1 } });
		await writeGame(SEASON_ID, GAME_ID);
		await writeTeams(SEASON_ID, GAME_ID, [['anna'], ['calle']]);

		await backfillLedgerTeams(context());

		expect(await readLedger(GAME_ID)).not.toHaveProperty('teams');
		expect(output()).toContain('disagrees with the ledger, skipped');
	});

	it('leaves an entry that already has a team map alone', async () => {
		await writeLedger(GAME_ID, { teams: { anna: 1, bosse: 0 } });
		await writeGame(SEASON_ID, GAME_ID);
		await writeTeams(SEASON_ID, GAME_ID, [['anna'], ['bosse']]);

		await backfillLedgerTeams(context());

		expect((await readLedger(GAME_ID))?.teams).toEqual({ anna: 1, bosse: 0 });
	});

	it('writes nothing on a dry run', async () => {
		await writeLedger(GAME_ID);
		await writeGame(SEASON_ID, GAME_ID);
		await writeTeams(SEASON_ID, GAME_ID, [['anna'], ['bosse']]);

		await backfillLedgerTeams(context({ dryRun: true }));

		expect(await readLedger(GAME_ID)).not.toHaveProperty('teams');
		expect(output()).toContain('Dry run, nothing written.');
	});
});

describe('backfill-motm-voters', () => {
	const OPEN = { motmVotingUntilMillis: Date.now() + 3_600_000 };

	beforeEach(() => writeSeason(SEASON_ID));

	it('rebuilds the turnout for a vote whose votes predate the trigger', async () => {
		await writeGame(SEASON_ID, GAME_ID, OPEN);
		await writeTeams(SEASON_ID, GAME_ID, [['anna'], ['bosse']]);
		await writeMotmVote(SEASON_ID, GAME_ID, 'anna', 'bosse');
		await writeMotmVote(SEASON_ID, GAME_ID, 'bosse', 'anna');
		// The trigger derives this; a game that voted before it was deployed has
		// none, and the panel reads that as "nobody has voted yet".
		await getDb().doc(`seasons/${SEASON_ID}/games/${GAME_ID}/tournament/motmVoters`).delete();

		await backfillMotmVoters(context());

		expect((await readMotmVoters(SEASON_ID, GAME_ID))?.uids.sort()).toEqual(['anna', 'bosse']);
	});

	it('leaves a turnout that is already right alone', async () => {
		await writeGame(SEASON_ID, GAME_ID, OPEN);
		await writeTeams(SEASON_ID, GAME_ID, [['anna'], ['bosse']]);
		await writeMotmVote(SEASON_ID, GAME_ID, 'anna', 'bosse');

		await backfillMotmVoters(context());
		(console.log as Mock).mockClear();

		await backfillMotmVoters(context());

		// A preview that reports the same line either way cannot answer the
		// question anybody runs it to ask, which is whether this is already done.
		expect(output()).toContain('already correct');
	});

	it('ignores a game whose vote has been counted and closed', async () => {
		// The window is deleted with the count, and the turnout lives in the
		// published totals from then on. Writing one here would resurrect
		// something the sweep deliberately removed.
		await writeGame(SEASON_ID, GAME_ID);
		await writeTeams(SEASON_ID, GAME_ID, [['anna'], ['bosse']]);
		await writeMotmVote(SEASON_ID, GAME_ID, 'anna', 'bosse');
		await getDb().doc(`seasons/${SEASON_ID}/games/${GAME_ID}/tournament/motmVoters`).delete();

		await backfillMotmVoters(context());

		expect(await readMotmVoters(SEASON_ID, GAME_ID)).toBeUndefined();
	});

	it('writes nothing on a dry run', async () => {
		await writeGame(SEASON_ID, GAME_ID, OPEN);
		await writeTeams(SEASON_ID, GAME_ID, [['anna'], ['bosse']]);
		await writeMotmVote(SEASON_ID, GAME_ID, 'anna', 'bosse');
		await getDb().doc(`seasons/${SEASON_ID}/games/${GAME_ID}/tournament/motmVoters`).delete();

		await backfillMotmVoters(context({ dryRun: true }));

		expect(await readMotmVoters(SEASON_ID, GAME_ID)).toBeUndefined();
		expect(output()).toContain('Dry run, nothing written.');
	});
});

describe('backfill-motm-turnout', () => {
	const writeDecision = (voterUids?: string[]) =>
		getDb()
			.doc(`seasons/${SEASON_ID}/games/${GAME_ID}/tournament/motm`)
			.set({
				winners: ['bosse'],
				counts: [{ uid: 'bosse', votes: 2 }],
				...(voterUids ? { voterUids } : {}),
				decidedAt: '2026-09-03T12:00:00.000Z',
			});

	const readVoterUids = async () => (await readMotm(SEASON_ID, GAME_ID))?.voterUids;

	beforeEach(() => writeSeason(SEASON_ID));

	// Counting a vote does not consume it, and nobody can write one once the
	// window is gone, so this is a reconstruction from the original.
	it('records who voted on a game decided before the list was kept', async () => {
		await writeGame(SEASON_ID, GAME_ID);
		await writeMotmVote(SEASON_ID, GAME_ID, 'anna', 'bosse');
		await writeMotmVote(SEASON_ID, GAME_ID, 'cissi', 'bosse');
		await writeDecision();

		await backfillMotmTurnout(context());

		expect(await readVoterUids()).toEqual(['anna', 'cissi']);
	});

	// The published totals sum to the votes cast, by construction. A game where
	// they no longer do has had its votes changed since it was counted, and a
	// turnout that contradicts the tally beside it is worse than the blank.
	it('refuses a game whose votes no longer add up to its totals', async () => {
		await writeGame(SEASON_ID, GAME_ID);
		await writeMotmVote(SEASON_ID, GAME_ID, 'anna', 'bosse');
		await writeDecision();

		await backfillMotmTurnout(context());

		expect(await readVoterUids()).toBeUndefined();
		expect(output()).toContain('1 vote stored against 2 published');
	});

	it('leaves a decision that already carries one alone', async () => {
		await writeGame(SEASON_ID, GAME_ID);
		await writeMotmVote(SEASON_ID, GAME_ID, 'anna', 'bosse');
		await writeMotmVote(SEASON_ID, GAME_ID, 'cissi', 'bosse');
		await writeDecision(['anna']);

		await backfillMotmTurnout(context());

		expect(await readVoterUids()).toEqual(['anna']);
		expect(output()).toContain('Nothing to do.');
	});

	it('writes nothing on a dry run', async () => {
		await writeGame(SEASON_ID, GAME_ID);
		await writeMotmVote(SEASON_ID, GAME_ID, 'anna', 'bosse');
		await writeMotmVote(SEASON_ID, GAME_ID, 'cissi', 'bosse');
		await writeDecision();

		await backfillMotmTurnout(context({ dryRun: true }));

		expect(await readVoterUids()).toBeUndefined();
		expect(output()).toContain('Dry run, nothing written.');
	});
});

describe('backfill-late-entries', () => {
	beforeEach(() => writeSeason(SEASON_ID));

	const writeDue = (id: string, data: Record<string, unknown>) =>
		getDb()
			.doc(`seasons/${SEASON_ID}/dues/${id}`)
			.set({ status: 'owing', createdAt: '2026-09-23T20:00:00.000Z', ...data });

	const readDue = async (id: string) => (await getDb().doc(`seasons/${SEASON_ID}/dues/${id}`).get()).data();

	const late = lateEntryNote({ games: 23, remaining: 17 }, '2026-09-23');

	// The note is the only thing that tells a late fee from a full one, so the
	// pattern has to keep matching whatever the sheet writes.
	it('recognises every note the late join sheet writes', () => {
		expect(LATE_ENTRY_NOTE.test(late)).toBe(true);
		expect(LATE_ENTRY_NOTE.test(lateEntryNote({ games: 1, remaining: 1 }, '2026-10-01'))).toBe(true);
	});

	it('moves a late entry fee to the extras pot and leaves everything else about it alone', async () => {
		await writeDue('entry_ermanno', {
			uid: 'ermanno',
			kind: 'entry',
			amount: 1005,
			note: late,
			status: 'paid',
			settledAt: '2026-09-23T21:00:00.000Z',
			settledBy: 'anna',
		});

		await backfillLateEntries(context());

		expect(await readDue('entry_ermanno')).toMatchObject({
			kind: 'late',
			amount: 1005,
			note: late,
			status: 'paid',
			settledBy: 'anna',
		});
	});

	it('leaves a full entry fee alone, with or without a note an admin typed', async () => {
		await writeDue('entry_anna', { uid: 'anna', kind: 'entry', amount: 1359 });
		await writeDue('entry_bosse', { uid: 'bosse', kind: 'entry', amount: 1359, note: 'Joined the WhatsApp late' });

		await backfillLateEntries(context());

		expect((await readDue('entry_anna'))?.kind).toBe('entry');
		expect((await readDue('entry_bosse'))?.kind).toBe('entry');
	});

	it('writes nothing on a dry run', async () => {
		await writeDue('entry_ermanno', { uid: 'ermanno', kind: 'entry', amount: 1005, note: late });

		await backfillLateEntries(context({ dryRun: true }));

		expect((await readDue('entry_ermanno'))?.kind).toBe('entry');
		expect(output()).toContain('Would move 1 charge(s)');
	});
});

describe('backfill-recap-ready', () => {
	const ENDED = '2020-09-01T18:30:00.000Z';
	const season = async (id: string) => (await getDb().doc(`seasons/${id}`).get()).data();
	const watched = async (uid: string) => (await getDb().doc(`users/${uid}`).get()).data()?.recapsWatched;

	beforeEach(async () => {
		await writeUser('anna');
		await writeUser('bosse');
	});

	it('stamps a season that is already over, marks it watched for everybody who played, and tells nobody', async () => {
		await writeSeason(SEASON_ID);
		await writeGame(SEASON_ID, GAME_ID, { endsAt: ENDED, status: 'played' });
		await writeLedger(GAME_ID);
		const send = vi.spyOn(push, 'sendRecapReady');

		await backfillRecapReady(context());

		expect((await season(SEASON_ID))?.recapReadyAt).toEqual(expect.any(String));
		expect(await watched('anna')).toEqual([SEASON_ID]);
		expect(await watched('bosse')).toEqual([SEASON_ID]);
		expect(send).not.toHaveBeenCalled();
		send.mockRestore();
	});

	it('leaves a season still being played, and one already stamped, alone', async () => {
		await writeSeason(SEASON_ID);
		await writeGame(SEASON_ID, GAME_ID, { endsAt: ENDED, status: 'played' });
		await writeGame(SEASON_ID, 'game-2', { endsAt: ENDED });
		await writeLedger(GAME_ID);

		await writeSeason('season-2', { recapReadyAt: '2026-01-01T00:00:00.000Z' });
		await writeGame('season-2', 'game-3', { endsAt: ENDED, status: 'played' });
		await writeLedger('game-3', { seasonId: 'season-2' });

		await backfillRecapReady(context());

		expect((await season(SEASON_ID))?.recapReadyAt).toBeUndefined();
		expect((await season('season-2'))?.recapReadyAt).toBe('2026-01-01T00:00:00.000Z');
		expect(await watched('anna')).toBeUndefined();
	});

	// A player forgotten since is gone from `users`, and an update would fail
	// the whole batch, while a set would bring back a profile somebody deleted.
	it('skips a player with no profile', async () => {
		await writeSeason(SEASON_ID);
		await writeGame(SEASON_ID, GAME_ID, { endsAt: ENDED, status: 'played' });
		await writeLedger(GAME_ID, { positions: { anna: 0, gone: 1 } });

		await backfillRecapReady(context());

		expect(await watched('anna')).toEqual([SEASON_ID]);
		expect((await getDb().doc('users/gone').get()).exists).toBe(false);
	});

	it('writes nothing on a dry run', async () => {
		await writeSeason(SEASON_ID);
		await writeGame(SEASON_ID, GAME_ID, { endsAt: ENDED, status: 'played' });
		await writeLedger(GAME_ID);

		await backfillRecapReady(context({ dryRun: true }));

		expect((await season(SEASON_ID))?.recapReadyAt).toBeUndefined();
		expect(await watched('anna')).toBeUndefined();
		expect(output()).toContain(SEASON_ID);
	});
});
