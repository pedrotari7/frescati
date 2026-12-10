import type { ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';
import { DEFAULT_NOTIFICATION_PREFS } from '@shared/types';
import type { AppUser } from '@shared/types';

/**
 * The activity screen, and `usePresence` through it, the one screen that reads
 * it. Here rather than beside the page because the suite only collects tests
 * under `components`, `hooks` and `lib`, and one under `app/` would never run.
 *
 * The visit stamp moved off the profile into `presence/{uid}`, and an older
 * copy of the app can still leave one on the profile. The activity screen has
 * to sort by the first and ignore the second, or the move would only have
 * changed where the stale number came from.
 */

const mockUsers: AppUser[] = [];
const mockPresence = new Map<string, string>();
const mockSubscribeToPresence = vi.fn();
let mockIsAppAdmin = true;

vi.mock('../lib/db/users', () => ({
	subscribeToUsers: (onChange: (users: AppUser[]) => void) => {
		onChange(mockUsers);
		return () => {};
	},
	subscribeToPresence: (onChange: (byUid: Map<string, string>) => void) => {
		mockSubscribeToPresence();
		onChange(mockPresence);
		return () => {};
	},
}));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { uid: 'admin', isAppAdmin: mockIsAppAdmin } }) }));
vi.mock('../components/PageShell', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../components/AppAdminOnly', () => ({ default: () => <p>App admins only</p> }));

import ActivityAdminPage from '../app/(app)/admin/activity/page';

const NOW = new Date('2026-12-10T12:00:00.000Z');

const person = (uid: string, displayName: string, lastSeenAt?: string): AppUser => ({
	uid,
	displayName,
	photoURL: null,
	createdAt: '2025-01-01T00:00:00.000Z',
	isAppAdmin: false,
	notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS },
	...(lastSeenAt ? { lastSeenAt } : {}),
});

const section = (heading: string) => screen.getByText(heading).closest('section')!;

describe('the activity screen', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(NOW);
		mockSubscribeToPresence.mockClear();
		mockIsAppAdmin = true;
		mockUsers.splice(0);
		mockPresence.clear();
	});

	afterEach(() => vi.useRealTimers());

	it('sorts people by the visit on their presence, not their profile', () => {
		mockUsers.push(
			// A month-old stamp left on the profile by an older copy of the app,
			// and a fresh one in presence. Presence is the answer.
			person('anna', 'Anna', '2026-11-01T12:00:00.000Z'),
			person('bosse', 'Bosse'),
			// Fresh on the profile and nothing in presence, so never seen.
			person('cia', 'Cia', '2026-12-10T11:00:00.000Z')
		);
		mockPresence.set('anna', '2026-12-09T12:00:00.000Z');
		mockPresence.set('bosse', '2026-11-30T12:00:00.000Z');

		render(<ActivityAdminPage />);

		expect(within(section('This week (1)')).getByText('Anna')).toBeInTheDocument();
		expect(within(section('Past four weeks (1)')).getByText('Bosse')).toBeInTheDocument();
		expect(within(section('Never opened it (1)')).getByText('Cia')).toBeInTheDocument();
		expect(within(section('Gone quiet (0)')).queryAllByRole('link')).toHaveLength(0);
	});

	it('orders a section by the presence stamp, freshest first', () => {
		mockUsers.push(person('anna', 'Anna'), person('bosse', 'Bosse'));
		mockPresence.set('anna', '2026-12-05T12:00:00.000Z');
		mockPresence.set('bosse', '2026-12-09T12:00:00.000Z');

		render(<ActivityAdminPage />);

		const names = within(section('This week (2)'))
			.getAllByRole('link')
			.map(link => link.textContent);
		expect(names[0]).toContain('Bosse');
		expect(names[1]).toContain('Anna');
	});

	// The rules refuse the list to everybody else, so asking would only turn a
	// player who followed a link here into an error report.
	it('does not subscribe for somebody who is not an app admin', () => {
		mockIsAppAdmin = false;

		render(<ActivityAdminPage />);

		expect(screen.getByText('App admins only')).toBeInTheDocument();
		expect(mockSubscribeToPresence).not.toHaveBeenCalled();
	});
});
