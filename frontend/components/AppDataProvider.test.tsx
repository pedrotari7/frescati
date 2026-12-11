import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import type { AppUser, Season } from '@shared/types';

const anna = { uid: 'anna', displayName: 'Anna' } as AppUser;
const marco = { uid: 'marco', displayName: 'Marco' } as AppUser;
const spring = { id: 'spring', status: 'active' } as Season;

const { subscribeToUsers, subscribeToSeasons } = vi.hoisted(() => ({
	subscribeToUsers: vi.fn(),
	subscribeToSeasons: vi.fn(),
}));

vi.mock('../lib/db/users', () => ({ subscribeToUsers, subscribeToUser: vi.fn() }));
vi.mock('../lib/db/seasons', () => ({ subscribeToSeasons, subscribeToSeason: vi.fn() }));

import AppDataProvider from './AppDataProvider';
import { useSeasons, useUsersByUid } from '../hooks/useData';

beforeEach(() => {
	subscribeToUsers.mockReset().mockImplementation(onChange => {
		onChange([anna, marco]);
		return vi.fn();
	});
	subscribeToSeasons.mockReset().mockImplementation(onChange => {
		onChange([spring]);
		return vi.fn();
	});
});

const wrapper = ({ children }: { children: ReactNode }) => <AppDataProvider>{children}</AppDataProvider>;

describe('AppDataProvider', () => {
	it('opens one users listener however many screens read it', () => {
		renderHook(
			() => {
				useUsersByUid();
				useUsersByUid();
				useUsersByUid();
			},
			{ wrapper }
		);

		expect(subscribeToUsers).toHaveBeenCalledTimes(1);
	});

	it('hands every reader the same map', () => {
		const { result } = renderHook(() => [useUsersByUid(), useUsersByUid(), useUsersByUid()], { wrapper });

		expect(result.current[0].usersByUid.get('anna')).toBe(anna);
		expect(result.current[1].usersByUid).toBe(result.current[0].usersByUid);
		expect(result.current[2].usersByUid).toBe(result.current[0].usersByUid);
	});

	it('builds the map once per users snapshot however many screens read it', () => {
		const people = [anna, marco];
		const mapSpy = vi.spyOn(people, 'map');
		subscribeToUsers.mockImplementation(onChange => {
			onChange(people);
			return vi.fn();
		});

		renderHook(() => [useUsersByUid(), useUsersByUid(), useUsersByUid()], { wrapper });

		expect(mapSpy).toHaveBeenCalledTimes(1);
	});

	it('reports loading until the users arrive', () => {
		subscribeToUsers.mockImplementation(() => vi.fn());

		const { result } = renderHook(() => useUsersByUid(), { wrapper });

		expect(result.current.loading).toBe(true);
	});

	it('opens one seasons listener however many screens read it', () => {
		const { result } = renderHook(() => [useSeasons(), useSeasons(), useSeasons()], { wrapper });

		expect(subscribeToSeasons).toHaveBeenCalledTimes(1);
		expect(result.current[2].seasons).toEqual([spring]);
		expect(result.current[2].loading).toBe(false);
	});

	it('still works outside the provider', () => {
		const { result } = renderHook(() => useUsersByUid());

		expect(subscribeToUsers).toHaveBeenCalledTimes(1);
		expect(result.current.usersByUid.get('marco')).toBe(marco);
	});
});
