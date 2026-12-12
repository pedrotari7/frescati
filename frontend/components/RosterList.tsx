'use client';

import { useState } from 'react';
import Link from 'next/link';
import { PencilSquareIcon, UserPlusIcon } from '@heroicons/react/24/outline';
import * as stylex from '@stylexjs/stylex';
import type { AppUser, GameResponse, ResponseStatus } from '@shared/types';
import { isAbsent, isConfirmed, sortResponses } from '@shared/game';
import { personRow } from '../lib/people';
import type { AnswerChoice } from './AnswerSheet';
import AnswerSheet from './AnswerSheet';
import PersonPickerSheet from './PersonPickerSheet';
import Avatar from './Avatar';
import StatusPill from './StatusPill';
import Button from './Button';
import { useConfirm } from './ConfirmDialog';
import { bp, colors, tint } from '../app/tokens.stylex';
import { animations, text, utils } from '../lib/styles';
import { useArrivals } from '../lib/utils/arrivals';

const styles = stylex.create({
	sections: { display: 'flex', flexDirection: 'column', gap: 20 },

	head: { marginBottom: 4, display: 'flex', alignItems: 'center', gap: 8, paddingInline: 4 },
	note: { color: colors.faint, marginBottom: 4, paddingInline: 4, fontSize: 12, lineHeight: '16px' },

	row: {
		/* The line between two people, drawn on the lower of them. `divide-y`,
		   which StyleX cannot express from the container. */
		borderTopWidth: { default: 1, ':first-child': 0 },
		borderTopStyle: 'solid',
		borderTopColor: tint.white5,
		display: 'flex',
		alignItems: 'center',
		gap: 12,
		paddingBlock: 8,
		paddingRight: 4,
	},
	person: {
		display: 'flex',
		minWidth: 0,
		flexGrow: 1,
		flexShrink: 1,
		flexBasis: '0%',
		alignItems: 'center',
		gap: 12,
		borderRadius: 12,
		backgroundColor: { default: null, [bp.hover]: { default: null, ':hover': tint.white5 } },
		paddingInline: 4,
		paddingBlock: 4,
		transitionProperty: 'background-color',
		transitionDuration: '0.2s',
	},
	name: { minWidth: 0, flexGrow: 1, flexShrink: 1, flexBasis: '0%', fontSize: 14, lineHeight: '20px' },
	struck: { textDecorationLine: 'line-through' },

	pencil: { width: 16, height: 16 },
	addIcon: { width: 20, height: 20 },
});

export interface RosterEntry {
	uid: string;
	displayName: string;
	photoURL: string | null;
	response: GameResponse | undefined;
}

/**
 * Build the full picture for a game: everyone on the season roster (answered or
 * not) plus any extras who put their hand up.
 *
 * Members with no response are included deliberately: "who hasn't answered" is
 * half the reason to open this screen.
 *
 * A no-show comes out of the group they answered into and into one of its own,
 * members before extras like every other list here. Leaving them among the
 * people who turned up, marked, was the first thing tried and it reads as a
 * footnote, the whole point of recording this is that it is not one.
 */
export const buildRoster = (
	memberUids: string[],
	responses: GameResponse[],
	usersByUid: Map<string, AppUser>
): {
	playing: RosterEntry[];
	absent: RosterEntry[];
	out: RosterEntry[];
	awaiting: RosterEntry[];
	extras: RosterEntry[];
} => {
	const byUid = new Map(responses.map(response => [response.uid, response]));

	const entry = (uid: string): RosterEntry => ({ ...personRow(usersByUid, uid), response: byUid.get(uid) });

	const members = memberUids.map(entry);
	const extraResponses = sortResponses(responses.filter(response => response.role === 'extra'));

	const noShow = (candidate: RosterEntry): boolean => !!candidate.response && isAbsent(candidate.response);

	return {
		playing: members.filter(member => member.response?.status === 'in' && !noShow(member)),
		out: members.filter(member => member.response?.status === 'out'),
		awaiting: members.filter(member => !member.response),
		extras: extraResponses
			.filter(response => response.status === 'in' && !isAbsent(response))
			.map(response => entry(response.uid)),
		absent: [...members.filter(noShow), ...extraResponses.filter(isAbsent).map(response => entry(response.uid))],
	};
};

const Row = ({
	entry,
	tone,
	struck = false,
	trailing,
	answer,
	arrived = false,
}: {
	entry: RosterEntry;
	/** Joined this group while the screen was open, and slides in to say so. */
	arrived?: boolean;
	tone: 'in' | 'out' | 'pending' | 'extra';
	struck?: boolean;
	trailing?: React.ReactNode;
	/**
	 * The way into somebody else's answer, drawn after whatever that group's own
	 * control is. Its own slot rather than part of `trailing`, because every group
	 * has a different one of those and this is the same wherever it is drawn.
	 */
	answer?: React.ReactNode;
}) => (
	<div {...stylex.props(styles.row, arrived && animations.arrive)}>
		{/* Only the name is the link, not the whole row: an admin's Drop button
		    sits in `trailing`, and a <button> inside an <a> is invalid and breaks
		    keyboard navigation. */}
		<Link href={`/u/${entry.uid}`} {...stylex.props(styles.person)}>
			<Avatar displayName={entry.displayName} photoURL={entry.photoURL} size='sm' />
			<span
				{...stylex.props(
					styles.name,
					utils.truncate,
					tone === 'out' || tone === 'pending' ? text.muted : text.ink,
					struck && styles.struck
				)}
			>
				{entry.displayName}
			</span>
		</Link>
		{trailing}
		{answer}
	</div>
);

const Section = ({
	title,
	tone,
	entries,
	struck = false,
	note,
	renderTrailing,
	renderAnswer,
}: {
	title: string;
	tone: 'in' | 'out' | 'pending' | 'extra';
	entries: RosterEntry[];
	struck?: boolean;
	note?: string;
	renderTrailing?: (entry: RosterEntry) => React.ReactNode;
	renderAnswer?: (entry: RosterEntry) => React.ReactNode;
}) => {
	const arrived = useArrivals(entries.map(entry => entry.uid));

	if (entries.length === 0) return null;

	return (
		<section>
			<div {...stylex.props(styles.head)}>
				<h3 {...stylex.props(text.sectionHeading)}>{title}</h3>
				<StatusPill tone={tone}>{entries.length}</StatusPill>
			</div>
			{note && <p {...stylex.props(styles.note)}>{note}</p>}
			<div>
				{entries.map(entry => (
					<Row
						key={entry.uid}
						entry={entry}
						tone={tone}
						struck={struck}
						trailing={renderTrailing?.(entry)}
						answer={renderAnswer?.(entry)}
						arrived={arrived(entry.uid)}
					/>
				))}
			</div>
		</section>
	);
};

/**
 * Ask one person, once.
 *
 * The state is deliberately this component's and nothing more: it lasts as long
 * as the screen is open and is gone on a reload. There is nowhere to store it.
 * The natural home would be a mark on their response document, and these are
 * exactly the people who have no response document, which is the third state
 * the whole app rests on. A placeholder written to carry a timestamp would
 * break that for a footnote, so the button remembers instead.
 *
 * It stops the obvious misuse anyway, which is not a second admin an hour later
 * but the same thumb on the same row twice, half a second apart, wondering
 * whether the first one worked.
 */
const NudgeButton = ({ uid, onNudge }: { uid: string; onNudge: (uid: string) => Promise<boolean> }) => {
	const [nudged, setNudged] = useState(false);

	if (nudged) return <StatusPill tone='neutral'>Nudged</StatusPill>;

	return (
		<Button
			size='sm'
			variant='ghost'
			onClick={async () => {
				if (await onNudge(uid)) setNudged(true);
			}}
		>
			Nudge
		</Button>
	);
};

/**
 * Everybody signed up who has no row above, by name: not in the squad, and not
 * an extra who said In. An extra who said Out is here too, because no group
 * lists them, and this is the only way an admin can reach their answer.
 *
 * Somebody who joined the app this morning is the case this is for. They are
 * not a member, have not answered, and so have no row and no pencil.
 */
const getOutsiders = (memberUids: string[], responses: GameResponse[], usersByUid: Map<string, AppUser>): AppUser[] => {
	const listed = new Set([
		...memberUids,
		...responses.filter(response => response.status === 'in').map(response => response.uid),
	]);

	return [...usersByUid.values()]
		.filter(person => !listed.has(person.uid))
		.sort((a, b) => a.displayName.localeCompare(b.displayName));
};

/**
 * What the dialog asks before an admin answers for somebody.
 *
 * Every one of them ends on the same sentence, and it is the one worth saying:
 * `notifyWatchers` leaves the player out of the push about their own answer,
 * because normally they are the one who just gave it. Answering on their behalf
 * is the case where that silence is wrong, and nothing in the app fills it, so
 * the dialog says so rather than letting an admin assume a text went out.
 */
const PROMPTS: Record<
	ResponseStatus | 'none',
	{ title: (who: string) => string; message: string; confirmLabel: string }
> = {
	in: {
		title: who => `Say ${who} is in?`,
		message:
			'The headcount goes up and anyone following the game hears about it. They are not told, so tell them yourself.',
		confirmLabel: 'Say they are in',
	},
	out: {
		title: who => `Say ${who} is out?`,
		message:
			'The headcount goes down and anyone following the game hears about it. They are not told, so tell them yourself.',
		confirmLabel: 'Say they are out',
	},
	none: {
		title: who => `Take back ${who}'s answer?`,
		message:
			'Back to nobody having said anything, so the reminders start chasing a member again. They are not told, so tell them yourself.',
		confirmLabel: 'Take it back',
	},
};

const RosterList = ({
	memberUids,
	responses,
	usersByUid,
	canManageExtras = false,
	canReportAbsence = false,
	played = false,
	onToggleExtra,
	onToggleAbsent,
	onNudge,
	onSetAnswer,
}: {
	memberUids: string[];
	responses: GameResponse[];
	usersByUid: Map<string, AppUser>;
	canManageExtras?: boolean;
	/**
	 * Whether a no-show is something anybody could yet know about: from
	 * kick-off onwards, and a season admin's call. `canReportAbsence` in
	 * `shared/game.ts` is the half of that about the clock.
	 */
	canReportAbsence?: boolean;
	/**
	 * That the game is behind us. Two of these groups are open questions until
	 * then and neither survives it: nobody is going to answer now, and nobody
	 * is going to be given a spot. Both say what happened instead.
	 */
	played?: boolean;
	onToggleExtra?: (uid: string, confirmed: boolean) => Promise<void>;
	onToggleAbsent?: (uid: string, absent: boolean) => Promise<void>;
	/**
	 * Ask one person whether they are playing. Absent unless an admin is looking
	 * at a game that can still be answered, which is the only time the question
	 * means anything: the handler is the permission, the same way `onToggleAbsent`
	 * is, so there is no second boolean to get out of step with it.
	 *
	 * Reports whether the send landed, unlike its two neighbours, because this is
	 * the one row action with an afterwards. Nothing anywhere records that a
	 * player was nudged, see `nudgePlayers`, so the button's own memory of it is
	 * the whole of the record, and a failed send must not leave the row claiming
	 * one happened.
	 */
	onNudge?: (uid: string) => Promise<boolean>;
	/**
	 * Answer for somebody else. Absent unless a season admin is looking at a game
	 * that has not kicked off, which is `canAnswerFor` on the page: the handler is
	 * the permission, the same way `onToggleAbsent` and `onNudge` are.
	 *
	 * `null` is the answer being taken away entirely, back to the third state
	 * where no document exists at all.
	 */
	onSetAnswer?: (uid: string, answer: AnswerChoice) => Promise<void>;
}) => {
	const { playing, extras, absent, out, awaiting } = buildRoster(memberUids, responses, usersByUid);
	const byUid = new Map(responses.map(response => [response.uid, response]));
	const confirm = useConfirm();

	// Who the sheet is open about, or nobody. Held as the uid rather than the
	// row, so the answer the sheet draws comes off the live subscription instead
	// of a copy taken when the icon was tapped.
	const [answeringFor, setAnsweringFor] = useState<string | null>(null);
	const [pickingOutsider, setPickingOutsider] = useState(false);

	// The handler itself rather than a boolean beside it, so every use below is
	// narrowed by the same check that decides whether to offer the button at all.
	const reportAbsence = canReportAbsence ? onToggleAbsent : undefined;

	/**
	 * Weighted like the thing it is, and asked about before it lands.
	 *
	 * This sits at the end of a row for every single person who said they were
	 * in, on a screen an admin is thumbing through with a game going on, and it
	 * writes a public mark against a named person. As a ghost button it was the
	 * lightest thing on the row and a mistap away from accusing the wrong one.
	 * So it carries the same rose as the section it moves people into, and a
	 * second tap has to agree. Taking one back stays a single tap: nobody ever
	 * regretted clearing a mark.
	 */
	const noShowButton = (entry: RosterEntry) =>
		reportAbsence ? (
			<Button
				size='sm'
				variant='danger'
				onClick={async () => {
					const ok = await confirm({
						title: `Mark ${entry.displayName} as a no-show?`,
						message:
							'They said they were in. This says they never turned up, and the whole group can see it. Nothing else about the game moves, and you can take it back.',
						confirmLabel: 'Mark as a no-show',
						tone: 'danger',
					});

					if (ok) await reportAbsence(entry.uid, true);
				}}
			>
				No-show
			</Button>
		) : null;

	/**
	 * The way into somebody else's answer, the same on every row that offers one.
	 *
	 * An icon rather than a word, for the reason `RemoveButton` is one: the groups
	 * below already end in controls of their own, and a second labelled button
	 * beside one of those takes the width the name needs. That leaves the label
	 * carrying everything, including who the row is about, since it is also all a
	 * screen reader gets.
	 *
	 * It opens the sheet rather than writing anything, because the row cannot know
	 * which of the three answers the admin came to give.
	 */
	const answerButton = (entry: RosterEntry) =>
		onSetAnswer ? (
			<Button
				size='sm'
				variant='ghost'
				aria-label={`Answer for ${entry.displayName}`}
				onClick={() => setAnsweringFor(entry.uid)}
			>
				<PencilSquareIcon {...stylex.props(styles.pencil)} aria-hidden='true' />
			</Button>
		) : null;

	/**
	 * The sheet comes down before the dialog goes up, so the two are never stacked
	 * on a phone, and cancelling leaves the roster rather than the sheet it was
	 * chosen from. Going back on that costs one tap, which is the pencil again.
	 */
	const pickAnswer = async (uid: string, displayName: string, answer: AnswerChoice) => {
		setAnsweringFor(null);

		const prompt = PROMPTS[answer ?? 'none'];
		const ok = await confirm({
			title: prompt.title(displayName),
			message: prompt.message,
			confirmLabel: prompt.confirmLabel,
			tone: answer === null ? 'danger' : 'primary',
		});

		if (ok) await onSetAnswer?.(uid, answer);
	};

	const answeringAbout = answeringFor === null ? null : personRow(usersByUid, answeringFor);

	return (
		<div {...stylex.props(styles.sections)}>
			<Section
				title='Squad in'
				tone='in'
				entries={playing}
				renderTrailing={noShowButton}
				renderAnswer={answerButton}
			/>

			<Section
				title='Extras'
				tone='extra'
				entries={extras}
				renderTrailing={entry => {
					const response = byUid.get(entry.uid);
					const confirmed = response ? isConfirmed(response) : true;

					// Past kick-off the row offers one question rather than two
					// buttons in the width of a phone, but which one depends on
					// whether they hold a spot, and that is also what tells the two
					// kinds of extra apart on a screen an admin is counting heads
					// from. Somebody who never held a spot cannot have failed to
					// use it, so the live question about them is still whether they
					// get one: they are the person who turned up in boots at five
					// past. For a confirmed extra it is whether they turned up at
					// all.
					if (reportAbsence && confirmed) return noShowButton(entry);

					if (!canManageExtras || !onToggleExtra) {
						return confirmed ? (
							<StatusPill tone='extra'>Extra</StatusPill>
						) : (
							<StatusPill tone='neutral'>{played ? 'No spot' : 'Awaiting a spot'}</StatusPill>
						);
					}

					return (
						<Button size='sm' variant='ghost' onClick={() => onToggleExtra(entry.uid, !confirmed)}>
							{confirmed ? 'Drop' : 'Give a spot'}
						</Button>
					);
				}}
				renderAnswer={answerButton}
			/>

			{/* Straight after the people who did turn up, because that is the list
			    it is the exception to, and above the people who never answered,
			    which is a different failure and a much smaller one.

			    The one group with no way into the answer, and the omission is the
			    point: a no-show is a mark beside an In, so rewriting what they
			    said is precisely what it exists not to do. `canAnswerFor` closes
			    at the same whistle this group opens at, so the slot would be
			    empty here anyway. */}
			<Section
				title="Didn't show"
				tone='out'
				entries={absent}
				struck
				note='Said they were in.'
				renderTrailing={entry =>
					reportAbsence ? (
						<Button size='sm' variant='ghost' onClick={() => reportAbsence(entry.uid, false)}>
							Undo
						</Button>
					) : (
						<StatusPill tone='out'>No-show</StatusPill>
					)
				}
			/>

			{/* The one group on this screen that is an open question rather than a
			    report, and until now the only one an admin could do nothing about.
			    The hourly sweep asks these people at the season's fixed distances
			    from kickoff; this is the same question aimed by hand, for the
			    evening before a game that is two short and the next window a day
			    off or already behind. */}
			<Section
				title={played ? 'Never answered' : 'Yet to answer'}
				tone='pending'
				entries={awaiting}
				renderTrailing={onNudge ? entry => <NudgeButton uid={entry.uid} onNudge={onNudge} /> : undefined}
				renderAnswer={answerButton}
			/>

			<Section title='Out' tone='out' entries={out} renderAnswer={answerButton} />

			{/* Everybody else signed up to the app, for the player who joined
			    today and texted rather than finding their way to the game. The
			    same sheet and dialog as the pencil, so they join as an extra
			    and the admin is told they will not hear about it. The picker
			    comes down before the answer sheet goes up, as with the dialog. */}
			{onSetAnswer && (
				<>
					<Button variant='ghost' fullWidth onClick={() => setPickingOutsider(true)}>
						<UserPlusIcon {...stylex.props(styles.addIcon)} aria-hidden='true' />
						Add somebody
					</Button>

					<PersonPickerSheet
						open={pickingOutsider}
						onClose={() => setPickingOutsider(false)}
						title='Add somebody'
						blurb='Anyone signed up who is not on the list above. They come in as an extra.'
						searchLabel='Search by name'
						people={getOutsiders(memberUids, responses, usersByUid)}
						onPick={uid => {
							setPickingOutsider(false);
							setAnsweringFor(uid);
						}}
					/>
				</>
			)}

			{answeringAbout && (
				<AnswerSheet
					open
					displayName={answeringAbout.displayName}
					status={byUid.get(answeringAbout.uid)?.status}
					onClose={() => setAnsweringFor(null)}
					onPick={answer => pickAnswer(answeringAbout.uid, answeringAbout.displayName, answer)}
				/>
			)}
		</div>
	);
};

export default RosterList;
