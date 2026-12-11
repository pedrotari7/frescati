'use client';

import { createContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import type { AppUser, Season } from '@shared/types';
import { subscribeToSeasons } from '../lib/db/seasons';
import { subscribeToUsers } from '../lib/db/users';
import { useFirestoreSubscription } from '../hooks/useFirestoreSubscription';

const NO_SEASONS: Season[] = [];
const NO_USERS: AppUser[] = [];

interface AppData {
	users: AppUser[];
	usersByUid: Map<string, AppUser>;
	usersLoading: boolean;
	usersError: Error | null;
	seasons: Season[];
	seasonsLoading: boolean;
	seasonsError: Error | null;
}

/** `null` outside the provider, where `useUsers` and `useSeasons` subscribe for themselves. */
export const AppDataContext = createContext<AppData | null>(null);

/**
 * The profiles and the seasons, read once for the whole signed-in app.
 *
 * About twenty components ask for the users and six for the seasons. The SDK
 * already shares one network listener between identical queries, but every
 * reader still got its own snapshot callback, its own sort and its own Map,
 * and profiles change often (visit stamps, ratings), so every roster on screen
 * redid that work on every phone for every change. Here it happens once per
 * change, and every reader gets the same array and the same Map.
 */
const AppDataProvider = ({ children }: { children: ReactNode }) => {
	const users = useFirestoreSubscription<AppUser[]>(
		NO_USERS,
		(onChange, onError) => subscribeToUsers(onChange, onError),
		[],
		'users'
	);
	const seasons = useFirestoreSubscription<Season[]>(
		NO_SEASONS,
		(onChange, onError) => subscribeToSeasons(onChange, onError),
		[],
		'seasons'
	);

	const usersByUid = useMemo(() => new Map(users.data.map(person => [person.uid, person])), [users.data]);

	const value = useMemo(
		() => ({
			users: users.data,
			usersByUid,
			usersLoading: users.loading,
			usersError: users.error,
			seasons: seasons.data,
			seasonsLoading: seasons.loading,
			seasonsError: seasons.error,
		}),
		[users.data, usersByUid, users.loading, users.error, seasons.data, seasons.loading, seasons.error]
	);

	return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
};

export default AppDataProvider;
