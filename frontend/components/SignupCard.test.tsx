import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Season, Signup } from '@shared/types';
import SignupCard from './SignupCard';

const mockSetSignup = vi.fn();
const mockClearSignup = vi.fn();

vi.mock('../lib/db/signups', () => ({
	setSignup: (...args: unknown[]) => mockSetSignup(...args),
	clearSignup: (...args: unknown[]) => mockClearSignup(...args),
}));

vi.mock('./Toast', () => ({
	useToast: () => ({ notify: vi.fn(), warn: vi.fn() }),
}));

const debts: { seasonId: string; outstanding: number }[] = [];

vi.mock('../hooks/useData', () => ({
	useMySeasonDebts: () => ({ debts }),
	useSeasons: () => ({ seasons: [{ id: 'last', name: 'Autumn 2026' }] }),
}));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { uid: 'me' } }) }));

const season = (overrides: Partial<Season> = {}) =>
	({
		id: 'next',
		name: 'Spring 2027',
		status: 'draft',
		startDate: '2027-03-02',
		endDate: '2027-06-01',
		venue: { name: 'Frescati IP' },
		slot: { weekday: 2, time: '19:00', durationMinutes: 60, timezone: 'Europe/Stockholm' },
		...overrides,
	}) as Season;

const answer = (status: Signup['status']): Signup => ({
	uid: 'me',
	status,
	answeredAt: '2026-11-22T10:00:00.000Z',
	updatedAt: '2026-11-22T10:00:00.000Z',
});

const draw = (props: { season?: Season; signup?: Signup; yesCount?: number } = {}) =>
	render(
		<SignupCard season={props.season ?? season()} signup={props.signup} yesCount={props.yesCount ?? 0} uid='me' />
	);

describe('SignupCard', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		debts.splice(0, debts.length);
	});

	// The rule refuses the yes, so the card holds Join rather than letting it be
	// pressed and fail, and says where to pay.
	it('holds Join while the season it was copied from is owed, and leaves Not this time open', () => {
		debts.push({ seasonId: 'last', outstanding: 350 });
		draw({ season: season({ copiedFrom: 'last', adminUids: ['admin'] }) });

		expect(screen.getByRole('button', { name: 'Join' })).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Not this time' })).toBeEnabled();
		expect(screen.getByText(/You still owe Autumn 2026 350 kr/)).toBeInTheDocument();
		expect(screen.getByRole('link', { name: /Pay Autumn 2026/ })).toHaveAttribute('href', '/s/last/finances');
	});

	it('leaves Join open for a debt to some other season, and for an admin of this one', () => {
		debts.push({ seasonId: 'older', outstanding: 70 });
		const { unmount } = draw({ season: season({ copiedFrom: 'last', adminUids: ['admin'] }) });
		expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled();
		unmount();

		debts.splice(0, debts.length, { seasonId: 'last', outstanding: 350 });
		draw({ season: season({ copiedFrom: 'last', adminUids: ['me'] }) });
		expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled();
	});

	it('asks with both buttons when there is no answer yet, and Join says yes', async () => {
		mockSetSignup.mockResolvedValue(undefined);
		draw();

		expect(screen.getByText('Spring 2027')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Not this time' })).toBeInTheDocument();

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Join' }));
		});

		expect(mockSetSignup).toHaveBeenCalledWith('next', 'me', 'yes');
	});

	it('says no with Not this time', async () => {
		mockSetSignup.mockResolvedValue(undefined);
		draw();

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Not this time' }));
		});

		expect(mockSetSignup).toHaveBeenCalledWith('next', 'me', 'no');
	});

	it('folds to one line once answered, and Change brings both buttons back', () => {
		draw({ signup: answer('no') });

		expect(screen.getByText('You said not this time')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Join' })).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole('button', { name: 'Change' }));

		expect(screen.getByRole('button', { name: 'Join' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Not this time' })).toBeInTheDocument();
	});

	it('says you are in when the answer is yes', () => {
		draw({ signup: answer('yes') });

		expect(screen.getByText("You're in")).toBeInTheDocument();
	});

	it('shows the bill and what each pays in a squad of the usual size', () => {
		draw({ season: season({ fees: { total: 31240, perGame: 0 } }), yesCount: 1 });

		expect(screen.getByText(/31 240 kr for the season, about 1 420 kr each with 22 players/)).toBeInTheDocument();
	});

	it('prices against the real count once more than that have said yes', () => {
		draw({ season: season({ fees: { total: 31240, perGame: 0 } }), yesCount: 26 });

		expect(screen.getByText(/about 1 202 kr each with 26 players/)).toBeInTheDocument();
	});

	it('shows the estimate before anybody has said yes', () => {
		draw({ season: season({ fees: { total: 31240, perGame: 0 } }), yesCount: 0 });

		expect(screen.getByText(/1 420 kr each/)).toBeInTheDocument();
	});

	it('keeps the price once you have answered', () => {
		draw({ season: season({ fees: { total: 31240, perGame: 0 } }), signup: answer('yes'), yesCount: 6 });

		expect(screen.getByText("You're in")).toBeInTheDocument();
		expect(screen.getByText(/31 240 kr for the season, about 1 420 kr each with 22 players/)).toBeInTheDocument();
	});

	it('opens the draft from the answered line when it is shown elsewhere', () => {
		render(<SignupCard season={season()} signup={answer('yes')} yesCount={6} uid='me' href='/s/next' />);

		expect(screen.getByRole('link', { name: /You're in/ })).toHaveAttribute('href', '/s/next');
		expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument();
	});

	it("is no link on the draft's own page", () => {
		draw({ signup: answer('yes') });

		expect(screen.queryByRole('link')).not.toBeInTheDocument();
	});

	it('shows no amount without a fee', () => {
		draw({ yesCount: 3 });
		expect(screen.queryByText(/kr/)).not.toBeInTheDocument();
	});
});
