import { render, screen, within } from '@testing-library/react';
import type { AppUser, Signup } from '@shared/types';
import WhosJoining from './WhosJoining';

const signup = (uid: string, status: Signup['status'], answeredAt = '2026-12-09T10:00:00.000Z'): Signup => ({
	uid,
	status,
	answeredAt,
	updatedAt: answeredAt,
});

const usersByUid = new Map(
	(['Oscar', 'André', 'Nelson', 'Dayan'] as const).map(name => [
		name.toLowerCase(),
		{ uid: name.toLowerCase(), displayName: name, photoURL: null } as AppUser,
	])
);

const draw = (signups: Signup[]) => render(<WhosJoining signups={signups} usersByUid={usersByUid} />);

const section = (heading: RegExp) => screen.getByText(heading).closest('section')!;

describe('WhosJoining', () => {
	it('lists the yeses and the noes apart, each by name', () => {
		draw([signup('oscar', 'yes'), signup('nelson', 'no'), signup('andré', 'yes'), signup('dayan', 'no')]);

		const joining = within(section(/Who's joining \(2\)/));
		expect(joining.getByText('André')).toBeInTheDocument();
		expect(joining.getByText('Oscar')).toBeInTheDocument();
		expect(joining.queryByText('Nelson')).not.toBeInTheDocument();

		const notJoining = within(section(/Not joining \(2\)/));
		expect(notJoining.getByText('Dayan')).toBeInTheDocument();
		expect(notJoining.getByText('Nelson')).toBeInTheDocument();
		expect(notJoining.queryByText('Oscar')).not.toBeInTheDocument();
	});

	it('puts whoever answered first at the top, the name settling a tie', () => {
		draw([
			signup('oscar', 'yes', '2026-12-09T12:00:00.000Z'),
			signup('nelson', 'yes', '2026-12-09T08:00:00.000Z'),
			signup('dayan', 'yes', '2026-12-09T10:00:00.000Z'),
			signup('andré', 'yes', '2026-12-09T10:00:00.000Z'),
		]);

		const names = within(section(/Who's joining \(4\)/))
			.getAllByText(/^(Oscar|André|Nelson|Dayan)$/)
			.map(el => el.textContent);
		expect(names).toEqual(['Nelson', 'André', 'Dayan', 'Oscar']);
	});

	it('leaves the noes out until somebody has said no', () => {
		draw([signup('oscar', 'yes')]);

		expect(screen.queryByText(/Not joining/)).not.toBeInTheDocument();
	});

	it('says nobody yet when there are no yeses', () => {
		draw([signup('nelson', 'no')]);

		expect(within(section(/Who's joining \(0\)/)).getByText('Nobody yet.')).toBeInTheDocument();
		expect(within(section(/Not joining \(1\)/)).getByText('Nelson')).toBeInTheDocument();
	});
});
