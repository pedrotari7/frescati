import * as stylex from '@stylexjs/stylex';
import { placeLabel } from '@shared/format';
import type { FormLine, FormMark } from '@shared/matchday';
import { colors, tint } from '../../app/tokens.stylex';
import type { PersonRow } from '../../lib/people';
import Avatar from '../Avatar';
import Section from './Section';

const styles = stylex.create({
	list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 },
	row: { display: 'flex', alignItems: 'center', gap: 10 },
	name: {
		color: colors.ink,
		fontSize: 14,
		flexGrow: 1,
		minWidth: 0,
		overflow: 'hidden',
		textOverflow: 'ellipsis',
		whiteSpace: 'nowrap',
	},
	results: { display: 'flex', gap: 4, flexShrink: 0 },
	chip: {
		minWidth: 22,
		paddingInline: 3,
		boxSizing: 'border-box',
		height: 22,
		borderRadius: 6,
		display: 'inline-flex',
		alignItems: 'center',
		justifyContent: 'center',
		fontSize: 11,
		fontWeight: 800,
	},
	W: { backgroundColor: colors.in, color: colors.canvas },
	D: { backgroundColor: tint.pending25, color: colors.pending },
	L: { backgroundColor: tint.out15, color: colors.out },
	second: { backgroundColor: tint.silver15, color: colors.silver },
	third: { backgroundColor: tint.bronze15, color: colors.bronze },
	place: { fontSize: 10 },
	debut: { color: colors.extra, fontSize: 12, fontWeight: 700 },
});

/**
 * One game as a chip. A loss of two teams is just a loss, but out of three or
 * four, second and last are different evenings, so those show the place.
 */
const chipFor = ({ result, place, teams }: FormMark) => {
	if (result === 'W') return { text: 'W', label: 'won', style: styles.W };
	if (result === 'D') return { text: 'D', label: 'drew', style: styles.D };
	if (teams <= 2) return { text: 'L', label: 'lost', style: styles.L };

	const text = placeLabel(place - 1);
	const colour = place === 2 ? styles.second : place === 3 ? styles.third : styles.L;

	return { text, label: `came ${text} of ${teams}`, style: [styles.place, colour] };
};

/** Everybody's last five, oldest first, the way a printed programme lists form. */
const FormGuide = ({ form, personOf }: { form: FormLine[]; personOf: (uid: string) => PersonRow }) => (
	<Section title='Form' tone={{ ink: colors.in, wash: tint.in15 }} order={3}>
		<ul {...stylex.props(styles.list)}>
			{form.map(({ uid, results }) => {
				const person = personOf(uid);

				return (
					<li key={uid} aria-label={person.displayName} {...stylex.props(styles.row)}>
						<Avatar displayName={person.displayName} photoURL={person.photoURL} size='sm' />
						<span {...stylex.props(styles.name)}>{person.displayName}</span>
						{results.length === 0 ? (
							<span {...stylex.props(styles.debut)}>Debut</span>
						) : (
							<span {...stylex.props(styles.results)}>
								{results.map((mark, index) => {
									const chip = chipFor(mark);

									return (
										<span
											key={index}
											aria-label={chip.label}
											{...stylex.props(styles.chip, chip.style)}
										>
											{chip.text}
										</span>
									);
								})}
							</span>
						)}
					</li>
				);
			})}
		</ul>
	</Section>
);

export default FormGuide;
