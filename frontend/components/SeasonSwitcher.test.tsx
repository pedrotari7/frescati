import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Season } from '@shared/types';
import SeasonSwitcher from './SeasonSwitcher';

let mockSeasons: Partial<Season>[] = [];
const mockUseSeasons = vi.fn(() => ({ seasons: mockSeasons, loading: false, error: null }));

vi.mock('../hooks/useData', () => ({ useSeasons: () => mockUseSeasons() }));

const open = async () => {
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: /Autumn 2026/ }));
	});
};

describe('SeasonSwitcher', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockSeasons = [
			{ id: 'spring', name: 'Spring 2027', status: 'draft' },
			{ id: 'autumn', name: 'Autumn 2026', status: 'active' },
			{ id: 'spring26', name: 'Spring 2026', status: 'archived' },
		];
	});

	it('is the season name as the heading, and reads no seasons until it is opened', () => {
		render(<SeasonSwitcher title='Autumn 2026' seasonId='autumn' />);

		expect(screen.getByRole('heading', { name: 'Autumn 2026' })).toBeInTheDocument();
		expect(mockUseSeasons).not.toHaveBeenCalled();
	});

	it('lists every season with its status, marks the current one, and links to the full list', async () => {
		render(<SeasonSwitcher title='Autumn 2026' seasonId='autumn' />);
		await open();

		const items = screen.getAllByRole('menuitem');
		expect(items.map(item => item.getAttribute('href'))).toEqual([
			'/s/spring',
			'/s/autumn',
			'/s/spring26',
			'/seasons?browse=1',
		]);
		expect(items[0]).toHaveTextContent('Signing up');
		expect(items[1]).toHaveAttribute('aria-current', 'page');
		expect(items[0]).not.toHaveAttribute('aria-current');
		expect(items[3]).toHaveTextContent('All seasons');
	});

	it('says it is loading before the seasons arrive', async () => {
		mockSeasons = [];
		mockUseSeasons.mockReturnValueOnce({ seasons: [], loading: true, error: null });
		render(<SeasonSwitcher title='Autumn 2026' seasonId='autumn' />);
		await open();

		expect(screen.getByText('Loading seasons')).toBeInTheDocument();
	});
});
