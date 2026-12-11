'use client';

import { useMemo } from 'react';
import { collectionGroup, onSnapshot, query, where } from 'firebase/firestore';
import type { GameResponse } from '@shared/types';
import { getDb } from '../lib/firebaseClient';
import { useAuth } from '../lib/auth';
import { useFirestoreSubscription } from './useFirestoreSubscription';

/** gameId -> the signed-in user's response to it. */
export type MyResponses = Record<string, GameResponse>;

const NONE: MyResponses = {};

/**
 * Every answer the signed-in user has given in one season, keyed by game id.
 *
 * One collection-group listener rather than a document listener per game. The
 * games list needs to show "you haven't answered this one" on every row, and
 * that would otherwise be a listener per row.
 *
 * Scoped to the season because the unscoped listener downloaded a player's
 * whole history on every reopen, for screens that only draw the current
 * season. `seasonId` is stamped on each answer when it is written.
 */
export const useMyResponses = (seasonId: string | null) => {
	const { user } = useAuth();
	const uid = user?.uid ?? null;

	const { data, loading, error, retry } = useFirestoreSubscription<MyResponses>(
		NONE,
		uid && seasonId
			? (onChange, onError) =>
					onSnapshot(
						query(
							collectionGroup(getDb(), 'responses'),
							where('uid', '==', uid),
							where('seasonId', '==', seasonId)
						),
						snapshot => {
							const byGame: MyResponses = {};

							for (const responseDoc of snapshot.docs) {
								// .../games/{gameId}/responses/{uid}
								const gameId = responseDoc.ref.parent.parent?.id;
								if (gameId) byGame[gameId] = responseDoc.data() as GameResponse;
							}

							onChange(byGame);
						},
						onError
					)
			: null,
		[uid, seasonId],
		'myResponses'
	);

	return useMemo(() => ({ myResponses: data, loading, error, retry }), [data, loading, error, retry]);
};
