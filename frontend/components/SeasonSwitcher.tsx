'use client';

import Link from 'next/link';
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react';
import { CheckIcon, ChevronDownIcon } from '@heroicons/react/20/solid';
import * as stylex from '@stylexjs/stylex';
import { SEASON_STATUS_LABELS } from '@shared/format';
import { useSeasons } from '../hooks/useData';
import { bp, colors, tint } from '../app/tokens.stylex';
import { animations, elevation, focus, surfaces, utils } from '../lib/styles';

const styles = stylex.create({
	/* Sized to the text, so the rest of the title column is not a hidden button. */
	trigger: {
		display: 'flex',
		maxWidth: '100%',
		alignItems: 'center',
		gap: 4,
		marginInline: -6,
		paddingInline: 6,
		borderRadius: 8,
		color: colors.ink,
		backgroundColor: {
			default: null,
			':active': tint.white5,
			[bp.hover]: { default: null, ':hover': tint.white5 },
		},
		transitionProperty: 'background-color',
		transitionDuration: '0.2s',
	},
	heading: { minWidth: 0, fontSize: 16, lineHeight: '24px', fontWeight: 600 },
	caret: { width: 16, height: 16, flexShrink: 0, color: colors.faint },

	panel: { zIndex: 50, width: 260, borderRadius: 16, padding: 6 },
	item: {
		display: 'flex',
		alignItems: 'center',
		gap: 12,
		borderRadius: 10,
		paddingInline: 10,
		paddingBlock: 8,
	},
	/* Pointer and keyboard both, which Headless UI reports as one `focus`. */
	itemFocus: { backgroundColor: tint.white5 },
	body: { minWidth: 0, flexGrow: 1 },
	name: { display: 'block', color: colors.ink, fontSize: 14, lineHeight: '20px', fontWeight: 500 },
	status: { display: 'block', color: colors.faint, fontSize: 12, lineHeight: '16px' },
	check: { width: 16, height: 16, flexShrink: 0, color: colors.brand },
	divider: { height: 1, marginBlock: 6, marginInline: 4, backgroundColor: tint.white8 },
	all: { color: colors.muted, fontSize: 14, lineHeight: '20px' },
	quiet: { color: colors.faint, paddingInline: 10, paddingBlock: 8, fontSize: 14, lineHeight: '20px' },
});

/**
 * The seasons to jump to. Its own component so the subscription to every
 * season starts when the menu opens rather than on every screen that has a
 * title.
 */
const SeasonOptions = ({ currentId }: { currentId: string }) => {
	const { seasons, loading } = useSeasons();

	return (
		<>
			{loading && seasons.length === 0 && <p {...stylex.props(styles.quiet)}>Loading seasons</p>}

			{seasons.map(season => (
				<MenuItem key={season.id}>
					{({ focus: lit }) => (
						<Link
							href={`/s/${season.id}`}
							aria-current={season.id === currentId ? 'page' : undefined}
							{...stylex.props(styles.item, lit && styles.itemFocus)}
						>
							<span {...stylex.props(styles.body)}>
								<span {...stylex.props(styles.name, utils.truncate)}>{season.name}</span>
								<span {...stylex.props(styles.status)}>{SEASON_STATUS_LABELS[season.status]}</span>
							</span>
							{season.id === currentId && (
								<CheckIcon {...stylex.props(styles.check)} aria-hidden='true' />
							)}
						</Link>
					)}
				</MenuItem>
			))}

			<div {...stylex.props(styles.divider)} aria-hidden='true' />

			<MenuItem>
				{({ focus: lit }) => (
					<Link href='/seasons?browse=1' {...stylex.props(styles.item, styles.all, lit && styles.itemFocus)}>
						All seasons
					</Link>
				)}
			</MenuItem>
		</>
	);
};

/**
 * The season's name in the top bar, which opens a list of the other seasons.
 *
 * Changing season was a card at the bottom of your profile, a long way from
 * the name that tells you which season you are in. The name is where you look
 * to see it, so it is where you change it. The caret is small and faint so the
 * title still reads as a title.
 */
const SeasonSwitcher = ({ title, seasonId }: { title: string; seasonId: string }) => (
	<Menu>
		<MenuButton {...stylex.props(styles.trigger, focus.ring)}>
			<h1 {...stylex.props(styles.heading, utils.truncate)}>{title}</h1>
			<ChevronDownIcon {...stylex.props(styles.caret)} aria-hidden='true' />
		</MenuButton>

		<MenuItems
			anchor={{ to: 'bottom start', gap: 6 }}
			{...stylex.props(surfaces.glassOpaque, elevation.lift, animations.rise, styles.panel, focus.ring)}
		>
			<SeasonOptions currentId={seasonId} />
		</MenuItems>
	</Menu>
);

export default SeasonSwitcher;
