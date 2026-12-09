'use client';

import Link from 'next/link';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import * as stylex from '@stylexjs/stylex';
import { formatSek } from '@shared/format';
import { useAuth } from '../lib/auth';
import { useMySeasonDebts, useSeasons } from '../hooks/useData';
import { bp, colors, tint } from '../app/tokens.stylex';
import { animations, elevation, focus, nudge, surfaces } from '../lib/styles';
import DebtHead from './DebtHead';

const styles = stylex.create({
	card: { display: 'flex', flexDirection: 'column', gap: 12, borderRadius: 24, padding: 20 },

	title: { color: colors.ink, fontSize: 16, lineHeight: '24px', fontWeight: 600 },

	rows: { display: 'flex', flexDirection: 'column' },
	/* Bleeds into the card's padding so a pressed row reaches its edge, like `MoreLink`. */
	row: {
		marginInline: -8,
		display: 'flex',
		alignItems: 'center',
		gap: 12,
		borderRadius: 12,
		paddingInline: 8,
		paddingBlock: 10,
		backgroundColor: { default: null, [bp.hover]: { default: null, ':hover': tint.white5 } },
		transitionProperty: 'background-color',
		transitionDuration: '0.2s',
	},
	name: {
		color: colors.brand,
		minWidth: 0,
		flexGrow: 1,
		flexBasis: '0%',
		overflow: 'hidden',
		textOverflow: 'ellipsis',
		whiteSpace: 'nowrap',
		fontSize: 14,
		lineHeight: '20px',
		fontWeight: 600,
	},
	amount: {
		color: colors.ink,
		flexShrink: 0,
		fontSize: 14,
		lineHeight: '20px',
		fontWeight: 600,
		fontVariantNumeric: 'tabular-nums',
	},
	chevron: { color: colors.faint, width: 16, height: 16, flexShrink: 0 },
});

/**
 * Money still owed to a season other than the one open.
 *
 * `SeasonDebtNotice` covers the open season, and only that one, because the
 * lock it explains is per season. Once the next season was under way, a debt
 * left in the last one sat in books nobody opened again, and the player who
 * owed it was never shown it anywhere they looked. This puts it on the screen
 * they do look at.
 *
 * A row per season leading to that season's book rather than the charges and
 * payment codes inline. The codes pay a season's own admin with that season's
 * reference, and the book is where both already are, one tap away.
 *
 * `skip` is the open season, which has its own notice. Seasons that have since
 * been deleted are left out, since there is no book left to open.
 */
const OtherSeasonDebts = ({ skip }: { skip: string }) => {
	const { user } = useAuth();
	const { debts } = useMySeasonDebts(user?.uid ?? null);
	const { seasons } = useSeasons();

	// In the seasons list's own order, newest first, so the rows read the same
	// way the seasons do everywhere else.
	const owed = seasons.flatMap(season => {
		const debt = season.id === skip ? undefined : debts.find(candidate => candidate.seasonId === season.id);

		return debt ? [{ season, outstanding: debt.outstanding }] : [];
	});

	if (owed.length === 0) return null;

	return (
		<section {...stylex.props(surfaces.glass, elevation.glass, animations.rise, styles.card)}>
			<DebtHead
				title={
					<h2 {...stylex.props(styles.title)}>
						{owed.length === 1 ? 'You still owe another season' : 'You still owe other seasons'}
					</h2>
				}
				blurb='It still needs paying. Open the season to see the charges and pay.'
			/>

			<ul {...stylex.props(styles.rows)}>
				{owed.map(({ season, outstanding }) => (
					<li key={season.id}>
						<Link href={`/s/${season.id}/finances`} {...stylex.props(focus.ring, nudge.row, styles.row)}>
							<span {...stylex.props(styles.name)}>{season.name}</span>
							<span {...stylex.props(styles.amount)}>{formatSek(outstanding)}</span>
							<ChevronRightIcon {...stylex.props(styles.chevron, nudge.chevron)} aria-hidden='true' />
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
};

export default OtherSeasonDebts;
