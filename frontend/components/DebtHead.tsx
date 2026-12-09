import type { ReactNode } from 'react';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import * as stylex from '@stylexjs/stylex';
import { colors } from '../app/tokens.stylex';

const styles = stylex.create({
	head: { display: 'flex', alignItems: 'flex-start', gap: 12 },
	warnIcon: { color: colors.pending, marginTop: 2, width: 20, height: 20, flexShrink: 0 },
	body: { minWidth: 0, flexGrow: 1, flexBasis: '0%' },
	blurb: { color: colors.muted, marginTop: 4, fontSize: 14, lineHeight: 1.625 },
});

/**
 * The top of a card about money owed: the warning, a title and the line under it.
 *
 * Shared by the open season's notice and the one about other seasons, so the
 * two read as the same kind of card when they sit one above the other.
 */
const DebtHead = ({ title, blurb }: { title: ReactNode; blurb: string }) => (
	<div {...stylex.props(styles.head)}>
		<ExclamationTriangleIcon {...stylex.props(styles.warnIcon)} aria-hidden='true' />
		<div {...stylex.props(styles.body)}>
			{title}
			<p {...stylex.props(styles.blurb)}>{blurb}</p>
		</div>
	</div>
);

export default DebtHead;
