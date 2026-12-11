import {
	collectionGroup,
	deleteDoc,
	deleteField,
	getDoc,
	getDocs,
	query,
	setDoc,
	updateDoc,
	where,
} from 'firebase/firestore';
import type { Unsubscribe } from 'firebase/firestore';
import type { GameResponse, PlayerRole, ResponseStatus } from '@shared/types';
import type { SeasonResponses } from '@shared/availability';
import { getDb } from '../firebaseClient';
import { callFunction } from './call';
import { responseDoc, responsesCol } from './paths';
import { asData, subscribeToCollection } from './subscribe';

export const subscribeToResponses = (
	seasonId: string,
	gameId: string,
	onChange: (responses: GameResponse[]) => void,
	onError: (error: Error) => void
): Unsubscribe => subscribeToCollection(responsesCol(seasonId, gameId), asData<GameResponse>(), onChange, onError);

/**
 * Who said what, across a whole season, read once.
 *
 * One collection-group query on the `seasonId` stamped on every answer, rather
 * than a query per game. It is a read and not a listener because what the strip
 * draws is a season of history plus a handful of games ahead, and none of that
 * moves while somebody is looking at it. The one answer on that screen that does
 * is your own, and `useMyResponses` is already live for it.
 *
 * One query, so there is no burst left to pace. The season's answers still come
 * down as one message each, but a single read is not the thirty that used to
 * outlive the tab that asked for them.
 *
 * Grouped by the game in the path and limited to `gameIds`, which leaves out
 * answers to games the caller does not draw. Every game asked about gets an
 * entry, empty when nobody answered it.
 *
 * Keyed by the document id rather than the `uid` field beside it. The two are
 * pinned together by the rules for anybody writing their own answer, but a
 * season admin writes through a rule that checks neither, so the id is the half
 * that cannot be wrong.
 */
export const fetchSeasonResponses = async (seasonId: string, gameIds: string[]): Promise<SeasonResponses> => {
	const responses: SeasonResponses = Object.fromEntries(gameIds.map(gameId => [gameId, {}]));
	const read = await getDocs(query(collectionGroup(getDb(), 'responses'), where('seasonId', '==', seasonId)));

	read.docs.forEach(answer => {
		const gameId = answer.ref.parent.parent?.id;

		if (gameId && Object.hasOwn(responses, gameId)) responses[gameId][answer.id] = answer.data() as GameResponse;
	});

	return responses;
};

/**
 * Record an answer. `role` is snapshotted here and re-checked by security rules
 * against real season membership, so a client can't promote itself.
 *
 * Writes the whole document rather than merging: a response is small and
 * self-contained, and a full write keeps `updatedAt` honest.
 *
 * `existing` is an optimisation, not a requirement. When the caller doesn't
 * have it, someone taps In before the collection-group listener has caught up
 * it is read back rather than assumed absent. Guessing wrong would resend a
 * fresh `respondedAt` over a document that already has one, which the rules
 * reject outright to stop extras backdating their way up the queue.
 */
export const setResponse = async (
	seasonId: string,
	gameId: string,
	uid: string,
	status: ResponseStatus,
	role: PlayerRole,
	existing?: GameResponse
): Promise<void> => {
	const ref = responseDoc(seasonId, gameId, uid);
	const current = existing ?? ((await getDoc(ref)).data() as GameResponse | undefined);
	const now = new Date().toISOString();

	await setDoc(ref, {
		uid,
		// Read by the collection-group queries that find answers by season, which
		// cannot see the path. The rules refuse any other season's id.
		seasonId,
		status,
		role,
		// Keep the original signup time so changing your mind doesn't send an
		// extra to the back of the queue. Frozen by the rules once written.
		respondedAt: current?.respondedAt ?? now,
		updatedAt: now,
		// Only a season admin may write these, so preserve rather than resend
		// them. The rules freeze both against a self write, so dropping one on
		// the way past is not a quiet loss: it is a denial, and the answer this
		// was sent to record never lands.
		...(current?.confirmOverride === undefined ? {} : { confirmOverride: current.confirmOverride }),
		...(current?.absent === undefined ? {} : { absent: current.absent }),
	});
};

/** Back to "no response": the third state is the absence of a document. */
export const clearResponse = (seasonId: string, gameId: string, uid: string) =>
	deleteDoc(responseDoc(seasonId, gameId, uid));

/**
 * Season admin only: report that somebody said they were coming and didn't turn
 * up, or take that back.
 *
 * Deleted rather than written `false`, so undoing leaves the document exactly as
 * it was. There is no third state to hold here: a game where nobody has said
 * anything and one where the admin looked and everybody turned up are the same
 * fact, so a stored `false` would only be a second way of spelling the absence
 * of the field.
 *
 * Nothing else moves. `counts` describes what people answered and the lineup is
 * whatever the admin has decided it is; by the time this can be written, neither
 * is a question anybody is still asking.
 */
export const setAbsent = (seasonId: string, gameId: string, uid: string, absent: boolean) =>
	updateDoc(responseDoc(seasonId, gameId, uid), {
		absent: absent ? true : deleteField(),
		updatedAt: new Date().toISOString(),
	});

/** Season admin only: give an extra a spot or take it away. */
export const setConfirmOverride = (seasonId: string, gameId: string, uid: string, confirmed: boolean) =>
	updateDoc(responseDoc(seasonId, gameId, uid), {
		confirmOverride: confirmed,
		updatedAt: new Date().toISOString(),
	});

/** What one nudge did. Zero on both counts means it reached nobody. */
export interface NudgeResult {
	/** How many were sent to, after anybody who had answered was dropped. */
	asked: number;
	/** Devices FCM accepted it for. */
	pushed: number;
	/** People it reached by email instead, having reached none of their devices. */
	emailed: number;
}

/**
 * Ask named people whether they are playing.
 *
 * A callable because sending is an FCM call, which only the Admin SDK can make,
 * and because who still owes an answer has to be decided by something the
 * client cannot write. `uids` says who and nothing else: every word of the copy
 * is built from the game at the far end, so this is a way to aim a reminder and
 * never a way to send somebody a sentence.
 *
 * Anybody on the list who has answered since the screen drew is silently
 * dropped, so a stale roster nudges fewer people rather than chasing somebody
 * for an answer they have given. A list where nobody is still waiting is
 * refused outright, which is the screen and the game disagreeing and worth
 * seeing.
 */
export const nudgePlayers = (seasonId: string, gameId: string, uids: string[]): Promise<NudgeResult> =>
	callFunction<{ seasonId: string; gameId: string; uids: string[] }, NudgeResult>('nudgePlayers', {
		seasonId,
		gameId,
		uids,
	});
