import { render, screen } from '@testing-library/react';
import type { Season } from '@shared/types';
import type { SeasonDebt } from '../lib/db/finances';
import OtherSeasonDebts from './OtherSeasonDebts';

const seasons: Season[] = [];
const debts: SeasonDebt[] = [];

vi.mock('../hooks/useData', () => ({
	useSeasons: () => ({ seasons }),
	useMySeasonDebts: () => ({ debts }),
}));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { uid: 'me' } }) }));

const season = (id: string, name: string) => ({ id, name }) as Season;

const given = (nextSeasons: Season[], nextDebts: SeasonDebt[]) => {
	seasons.splice(0, seasons.length, ...nextSeasons);
	debts.splice(0, debts.length, ...nextDebts);
};

describe('OtherSeasonDebts', () => {
	it('says nothing to somebody who owes no other season', () => {
		given([season('spring', 'Spring 2027'), season('autumn', 'Autumn 2026')], []);

		const { container } = render(<OtherSeasonDebts skip='spring' />);

		expect(container).toBeEmptyDOMElement();
	});

	// The open season has its own notice, with the charges and the codes, and
	// naming it twice would say the same debt is owed twice.
	it('leaves the open season to its own notice', () => {
		given([season('spring', 'Spring 2027')], [{ seasonId: 'spring', outstanding: 140 }]);

		const { container } = render(<OtherSeasonDebts skip='spring' />);

		expect(container).toBeEmptyDOMElement();
	});

	it("names each other season owed and leads to that season's book", () => {
		given(
			[season('spring', 'Spring 2027'), season('autumn', 'Autumn 2026'), season('spring26', 'Spring 2026')],
			[
				{ seasonId: 'spring26', outstanding: 70 },
				{ seasonId: 'autumn', outstanding: 350 },
			]
		);

		render(<OtherSeasonDebts skip='spring' />);

		expect(screen.getByRole('heading', { name: 'You still owe other seasons' })).toBeInTheDocument();

		const links = screen.getAllByRole('link');
		// Newest season first, the order the seasons are listed in everywhere else.
		expect(links.map(link => link.getAttribute('href'))).toEqual(['/s/autumn/finances', '/s/spring26/finances']);
		expect(links[0]).toHaveTextContent('Autumn 2026');
		expect(links[0]).toHaveTextContent('350 kr');
	});

	it('speaks of one season when there is one', () => {
		given(
			[season('spring', 'Spring 2027'), season('autumn', 'Autumn 2026')],
			[{ seasonId: 'autumn', outstanding: 350 }]
		);

		render(<OtherSeasonDebts skip='spring' />);

		expect(screen.getByRole('heading', { name: 'You still owe another season' })).toBeInTheDocument();
	});

	// A deleted season has no book left to open, so a row for it would lead nowhere.
	it('leaves out a debt whose season is gone', () => {
		given([season('spring', 'Spring 2027')], [{ seasonId: 'deleted', outstanding: 70 }]);

		const { container } = render(<OtherSeasonDebts skip='spring' />);

		expect(container).toBeEmptyDOMElement();
	});
});
