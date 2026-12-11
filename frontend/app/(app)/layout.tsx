'use client';

import type { ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useAuth } from '../../lib/auth';
import { useLastSeen } from '../../hooks/useLastSeen';
import Login from '../../components/Login';
import Spinner from '../../components/Spinner';
import { SeasonScopeProvider } from '../../components/SeasonScope';
import AppDataProvider from '../../components/AppDataProvider';
import { AppHistoryProvider } from '../../components/AppHistory';
import { colors } from '../../app/tokens.stylex';

const styles = stylex.create({
	restoring: { display: 'flex', minHeight: '100dvh', alignItems: 'center', justifyContent: 'center' },
	spinner: { color: colors.brand, width: 32, height: 32 },
});

/**
 * Auth gate for every signed-in screen.
 *
 * There is no server-side guard, and there doesn't need to be: Firestore
 * security rules reject unauthenticated reads, so an unauthorised client sees
 * nothing even if it renders the markup.
 */
const AppLayout = ({ children }: { children: ReactNode }) => {
	const { user } = useAuth();

	// Here rather than in `AuthProvider`, which also wraps the login screen:
	// this layout is the boundary somebody is either inside the app or not, and
	// it survives every navigation within it, so returning to the foreground is
	// noticed from whichever screen they left open.
	useLastSeen(user?.uid);

	// `null` = Firebase is still restoring the session. Showing the login screen
	// here would flash it on every refresh.
	if (user === null) {
		return (
			<div {...stylex.props(styles.restoring)}>
				<Spinner sx={styles.spinner} />
			</div>
		);
	}

	if (user === undefined) return <Login />;

	// Both above the season route: the tabs survive a trip to /me and back, and
	// so does the record of how somebody got there. Every screen with a back
	// chevron is below this, and the login screen has none.
	return (
		<AppHistoryProvider>
			<SeasonScopeProvider>
				<AppDataProvider>{children}</AppDataProvider>
			</SeasonScopeProvider>
		</AppHistoryProvider>
	);
};

export default AppLayout;
