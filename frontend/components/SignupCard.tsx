'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import * as stylex from '@stylexjs/stylex';
import type { Season, Signup, SignupStatus } from '@shared/types';
import { formatCivilDate, formatSek, weekdayName } from '@shared/format';
import { feesFor } from '@shared/finances';
import { signupEstimate } from '@shared/signup';
import { setSignup } from '../lib/db/signups';
import { useAuth } from '../lib/auth';
import { useMySeasonDebts, useSeasons } from '../hooks/useData';
import { useWrite } from '../hooks/useWrite';
import { bp, colors, tint } from '../app/tokens.stylex';
import { animations, elevation, focus, nudge, surfaces, text } from '../lib/styles';
import Button from './Button';
import StatusPill from './StatusPill';
import MoreLink from './MoreLink';

const styles = stylex.create({
	card: { display: 'flex', flexDirection: 'column', gap: 12, borderRadius: 24, padding: 20 },
	head: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
	title: { color: colors.ink, fontSize: 16, lineHeight: '24px', fontWeight: 600 },
	facts: { display: 'flex', flexDirection: 'column', gap: 2, color: colors.muted, fontSize: 14, lineHeight: '20px' },
	actions: { display: 'flex', gap: 12 },
	grow: { flexGrow: 1, flexBasis: '0%' },
	line: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 16 },
	lineBody: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
	/* Bleeds into the card's padding so a pressed row reaches its edge, as `MoreLink` does. */
	lineLink: {
		display: 'flex',
		alignItems: 'center',
		gap: 8,
		minWidth: 0,
		flexGrow: 1,
		flexBasis: '0%',
		margin: -8,
		padding: 8,
		borderRadius: 12,
		backgroundColor: { default: null, [bp.hover]: { default: null, ':hover': tint.white5 } },
		transitionProperty: 'background-color',
		transitionDuration: '0.2s',
	},
	chevron: { color: colors.faint, width: 16, height: 16, flexShrink: 0, marginInlineStart: 'auto' },
	lineText: { color: colors.ink, fontSize: 14, lineHeight: '20px' },
	linePrice: { color: colors.muted, fontSize: 13, lineHeight: '18px' },
	lineName: { color: colors.muted },
});

/**
 * The bill and what each pays in a squad of the usual size, see
 * `signupEstimate`. Nothing without a bill.
 */
const priceOf = (season: Season, yesCount: number): string | null => {
	const { total } = feesFor(season);

	if (total <= 0) return null;

	const { players, share } = signupEstimate(season, yesCount);

	return `${formatSek(total)} for the season, about ${formatSek(share)} each with ${players} players`;
};

/**
 * What the viewer still owes the season this one was copied from, or null.
 *
 * The same test the sign-up rule makes, so Join is held here rather than
 * pressed and refused. Admins pass at the rule, so they pass here too.
 */
const useLastSeasonDebt = (season: Season, uid: string) => {
	const { user } = useAuth();
	const { debts } = useMySeasonDebts(uid);
	const { seasons } = useSeasons();

	const from = season.copiedFrom;
	const isAdmin = user?.isAppAdmin === true || season.adminUids?.includes(uid);
	const debt = from && !isAdmin ? debts.find(candidate => candidate.seasonId === from) : undefined;

	if (!debt) return null;

	return {
		seasonId: debt.seasonId,
		name: seasons.find(candidate => candidate.id === debt.seasonId)?.name ?? 'the last season',
		outstanding: debt.outstanding,
	};
};

/**
 * The question a season that is signing up puts to everybody: are you joining?
 *
 * Unanswered it is the whole card, so the answer can be given without leaving
 * the screen. Answered it folds to one line and the price, with Change to open
 * the two buttons again. The price stays because what it costs is still the
 * question somebody comes back with after saying yes.
 *
 * `href` is the draft's own page, passed where the card shows on some other
 * season's home. Answered, the line then opens it, to see who else has said
 * yes and no. The draft's page leaves it out, because the lists are under it. A missing answer is a real third state, so nothing here ever
 * writes a placeholder.
 *
 * `yesCount` is passed in rather than counted here, because the screen already
 * holds the signups for its list of who is joining.
 */
const SignupCard = ({
	season,
	signup,
	yesCount,
	uid,
	href,
}: {
	season: Season;
	signup: Signup | undefined;
	yesCount: number;
	uid: string;
	href?: string;
}) => {
	const write = useWrite();
	const [changing, setChanging] = useState(false);

	const price = priceOf(season, yesCount);
	const owed = useLastSeasonDebt(season, uid);

	const answer = async (status: SignupStatus) => {
		const saved = await write(() => setSignup(season.id, uid, status), "Couldn't save your answer.");

		if (saved) setChanging(false);
	};

	if (signup && !changing) {
		const body = (
			<div {...stylex.props(styles.lineBody)}>
				<p {...stylex.props(styles.lineText)}>
					{signup.status === 'yes' ? "You're in" : 'You said not this time'}
					<span {...stylex.props(styles.lineName)}> · {season.name}</span>
				</p>
				{price && <p {...stylex.props(styles.linePrice)}>{price}</p>}
			</div>
		);

		return (
			<section {...stylex.props(surfaces.glass, elevation.glass, styles.line)}>
				{href ? (
					<Link href={href} {...stylex.props(focus.ring, nudge.row, styles.lineLink)}>
						{body}
						<ChevronRightIcon {...stylex.props(styles.chevron, nudge.chevron)} aria-hidden='true' />
					</Link>
				) : (
					body
				)}
				<Button variant='ghost' size='sm' onClick={() => setChanging(true)}>
					Change
				</Button>
			</section>
		);
	}

	return (
		<section {...stylex.props(surfaces.glass, elevation.glass, animations.rise, styles.card)}>
			<div {...stylex.props(styles.head)}>
				<h2 {...stylex.props(styles.title)}>{season.name}</h2>
				<StatusPill tone='brand'>Signing up</StatusPill>
			</div>

			<div {...stylex.props(styles.facts)}>
				<p>
					{weekdayName(season.slot.weekday)}s at {season.slot.time}, {season.venue.name}
				</p>
				<p>
					{formatCivilDate(season.startDate)} to {formatCivilDate(season.endDate)}
				</p>
				{price && <p>{price}</p>}
			</div>

			<p {...stylex.props(text.note)}>
				{owed
					? `You still owe ${owed.name} ${formatSek(owed.outstanding)}. You can join once an admin has marked it paid.`
					: 'Are you joining? The squad is whoever says yes.'}
			</p>

			{owed && <MoreLink href={`/s/${owed.seasonId}/finances`}>Pay {owed.name}</MoreLink>}

			<div {...stylex.props(styles.actions)}>
				<Button
					variant='primary'
					size='lg'
					sx={styles.grow}
					disabled={Boolean(owed)}
					onClick={() => answer('yes')}
				>
					Join
				</Button>
				<Button size='lg' sx={styles.grow} onClick={() => answer('no')}>
					Not this time
				</Button>
			</div>
		</section>
	);
};

export default SignupCard;
