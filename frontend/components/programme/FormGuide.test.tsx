import { render, screen, within } from '@testing-library/react';
import FormGuide from './FormGuide';

const two = { place: 1, teams: 2 };

const names = new Map([
	['ana', 'Ana'],
	['rui', 'Rui'],
]);

describe('FormGuide', () => {
	it('lists each result with a label a screen reader can say', () => {
		render(
			<FormGuide
				form={[
					{
						uid: 'ana',
						results: [
							{ result: 'W', ...two },
							{ result: 'D', ...two },
							{ result: 'L', place: 2, teams: 2 },
						],
					},
				]}
				personOf={uid => ({ uid, displayName: names.get(uid)!, photoURL: null })}
			/>
		);

		const row = screen.getByRole('listitem', { name: 'Ana' });
		expect(within(row).getByLabelText('won')).toHaveTextContent('W');
		expect(within(row).getByLabelText('drew')).toHaveTextContent('D');
		expect(within(row).getByLabelText('lost')).toHaveTextContent('L');
	});

	it('gives the place for a middle finish and an L for last, whatever the number of teams', () => {
		render(
			<FormGuide
				form={[
					{
						uid: 'ana',
						results: [
							{ result: 'L', place: 2, teams: 3 },
							{ result: 'L', place: 3, teams: 3 },
							{ result: 'L', place: 3, teams: 4 },
							{ result: 'L', place: 4, teams: 4 },
						],
					},
				]}
				personOf={uid => ({ uid, displayName: names.get(uid)!, photoURL: null })}
			/>
		);

		const row = screen.getByRole('listitem', { name: 'Ana' });
		expect(within(row).getByLabelText('came 2nd of 3')).toHaveTextContent('2nd');
		expect(within(row).getByLabelText('came 3rd of 4')).toHaveTextContent('3rd');
		expect(within(row).getAllByLabelText('lost')).toHaveLength(2);
		expect(within(row).queryByText('4th')).not.toBeInTheDocument();
	});

	it('says debut for somebody who has never played', () => {
		render(
			<FormGuide
				form={[{ uid: 'rui', results: [] }]}
				personOf={uid => ({ uid, displayName: names.get(uid)!, photoURL: null })}
			/>
		);

		expect(within(screen.getByRole('listitem', { name: 'Rui' })).getByText('Debut')).toBeInTheDocument();
	});
});
