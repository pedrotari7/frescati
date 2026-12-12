'use client';

import { useEffect, useMemo, useState } from 'react';
import { CheckIcon } from '@heroicons/react/24/outline';
import * as stylex from '@stylexjs/stylex';
import type { AppUser } from '@shared/types';
import Sheet from './Sheet';
import Avatar from './Avatar';
import Button from './Button';
import StatusPill from './StatusPill';
import { SearchInput } from './Field';
import { colors } from '../app/tokens.stylex';
import { press, utils } from '../lib/styles';
import { searchByName } from '../lib/people';

const styles = stylex.create({
	blurb: { color: colors.muted, marginTop: 4, fontSize: 14, lineHeight: '20px' },

	field: { marginTop: 16 },

	/* Scrolls inside the sheet rather than growing it past the viewport, a
	   squad of twenty-six on a small phone. */
	list: {
		marginInline: -4,
		marginTop: 12,
		minHeight: 0,
		flexGrow: 1,
		flexBasis: '0%',
		overflowY: 'auto',
		paddingInline: 4,
	},
	none: { color: colors.faint, paddingBlock: 16, fontSize: 14, lineHeight: '20px' },
	option: {
		display: 'flex',
		width: '100%',
		alignItems: 'center',
		gap: 12,
		borderRadius: 12,
		borderWidth: 0,
		backgroundColor: 'transparent',
		paddingInline: 8,
		paddingBlock: 10,
		textAlign: 'left',
		transitionProperty: 'background-color',
		transitionDuration: '0.2s',
	},
	chosen: { opacity: 0.6 },
	name: {
		color: colors.ink,
		minWidth: 0,
		flexGrow: 1,
		flexShrink: 1,
		flexBasis: '0%',
		fontSize: 14,
		lineHeight: '20px',
	},
	check: { width: 12, height: 12 },

	cancel: { marginTop: 16, flexShrink: 0 },
});

type Person = Pick<AppUser, 'uid' | 'displayName' | 'photoURL'>;

/**
 * Picking one person out of a list, with a search box, at the side of a pitch.
 *
 * Search is here rather than a plain list because the list runs to twenty-odd
 * people at the least, and everybody signed up at the most.
 *
 * Whoever already holds the thing being chosen stays in the list, marked and
 * not tappable, rather than being filtered out. Seeing where it stands while
 * choosing is the context for the choice, and a name silently missing from a
 * list reads as a bug.
 *
 * Picking does not close the sheet. The caller decides, because one of them
 * writes first and the other opens a second sheet that must not stack on this.
 */
const PersonPickerSheet = ({
	title,
	blurb,
	searchLabel,
	people,
	chosen,
	open,
	onClose,
	onPick,
}: {
	title: React.ReactNode;
	blurb: React.ReactNode;
	searchLabel: string;
	/** Already sorted the way the caller wants them shown. */
	people: Person[];
	/** The one person who already has it, and what their mark says. */
	chosen?: { uid: string; label: string };
	open: boolean;
	onClose: () => void;
	onPick: (uid: string) => Promise<void> | void;
}) => {
	const [search, setSearch] = useState('');

	// Cleared on open rather than on close, so the list doesn't visibly reflow
	// underneath the closing animation.
	useEffect(() => {
		if (open) setSearch('');
	}, [open]);

	const matches = useMemo(() => searchByName(people, search), [people, search]);

	return (
		<Sheet open={open} onClose={onClose} title={title} scroll>
			<p {...stylex.props(styles.blurb)}>{blurb}</p>

			<SearchInput
				label={searchLabel}
				value={search}
				onChange={e => setSearch(e.target.value)}
				placeholder={searchLabel}
				sx={styles.field}
			/>

			<ul {...stylex.props(styles.list)}>
				{matches.length === 0 && <li {...stylex.props(styles.none)}>Nobody matches that search.</li>}

				{matches.map(person => {
					const isChosen = person.uid === chosen?.uid;

					return (
						<li key={person.uid}>
							<button
								type='button'
								disabled={isChosen}
								onClick={() => onPick(person.uid)}
								{...stylex.props(styles.option, isChosen ? styles.chosen : press.wash)}
							>
								<Avatar displayName={person.displayName} photoURL={person.photoURL} size='sm' />
								<span {...stylex.props(styles.name, utils.truncate)}>{person.displayName}</span>
								{isChosen && (
									<StatusPill tone='brand'>
										<CheckIcon {...stylex.props(styles.check)} aria-hidden='true' />
										{chosen.label}
									</StatusPill>
								)}
							</button>
						</li>
					);
				})}
			</ul>

			<Button variant='ghost' fullWidth onClick={onClose} sx={styles.cancel}>
				Cancel
			</Button>
		</Sheet>
	);
};

export default PersonPickerSheet;
