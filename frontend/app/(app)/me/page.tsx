'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowRightStartOnRectangleIcon, BellIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import * as stylex from '@stylexjs/stylex';
import { signOutOfApp, useAuth } from '../../../lib/auth';
import { buildCommitUrl, buildLabel } from '../../../lib/build';
import type { PushSupport } from '../../../lib/push';
import { disablePush, enablePush } from '../../../lib/push';
import { usePushRegistration } from '../../../hooks/usePushRegistration';
import { DEFAULT_NOTIFICATION_PREFS } from '@shared/types';
import type { NotificationPrefs } from '@shared/types';
import { useSeasons, useUser } from '../../../hooks/useData';
import { useWrite } from '../../../hooks/useWrite';
import { setNotificationPrefs } from '../../../lib/db/users';
import SwishNumberField from '../../../components/SwishNumberField';
import Toggle from '../../../components/Toggle';
import { seasonNavItems } from '../../../components/BottomNav';
import { useSeasonScope } from '../../../components/SeasonScope';
import PageShell from '../../../components/PageShell';
import Avatar from '../../../components/Avatar';
import Button from '../../../components/Button';
import StatusPill from '../../../components/StatusPill';
import { bp, colors, tint } from '../../tokens.stylex';
import { focus, surfaces, utils } from '../../../lib/styles';

const styles = stylex.create({
	page: { display: 'flex', flexDirection: 'column', gap: 16, padding: 16 },

	profile: {
		display: 'flex',
		alignItems: 'center',
		gap: 16,
		borderRadius: 16,
		padding: 20,
		backgroundColor: { default: null, [bp.hover]: { default: null, ':hover': tint.white5 } },
		transitionProperty: 'background-color',
		transitionDuration: '0.2s',
	},
	body: { minWidth: 0, flexGrow: 1, flexShrink: 1, flexBasis: '0%' },
	name: { color: colors.ink, fontSize: 16, lineHeight: '24px', fontWeight: 600 },
	email: { color: colors.faint, fontSize: 12, lineHeight: '16px' },
	pill: { marginTop: 6 },
	chevron: { color: colors.faint, width: 20, height: 20, flexShrink: 0 },

	card: { borderRadius: 16, padding: 20 },
	cardTitle: { color: colors.ink, marginBottom: 4, fontSize: 16, lineHeight: '24px', fontWeight: 600 },
	/* No blurb under it, so the heading owns the gap the blurb would have. */
	titleAlone: { marginBottom: 12 },
	blurb: { color: colors.muted, marginBottom: 12, fontSize: 14, lineHeight: 1.625 },

	bellRow: { marginBottom: 4, display: 'flex', alignItems: 'center', gap: 8 },
	bell: { color: colors.muted, width: 20, height: 20 },
	notifyBlurb: { color: colors.muted, marginBottom: 16, fontSize: 14, lineHeight: 1.625 },
	install: { color: colors.pending, marginBottom: 16, fontSize: 14, lineHeight: '20px' },
	unsupported: { color: colors.faint, marginBottom: 16, fontSize: 14, lineHeight: '20px' },
	message: { color: colors.muted, marginTop: 12, fontSize: 12, lineHeight: '16px' },
	/* The switches carry their own hairlines. This only draws the line above the
	   first one, which is the join to the button over it. */
	switches: {
		marginTop: 16,
		borderTopWidth: 1,
		borderTopStyle: 'solid',
		borderTopColor: tint.white5,
		paddingTop: 4,
	},

	out: { width: 16, height: 16 },
	build: { color: colors.faint, paddingTop: 4, textAlign: 'center', fontSize: 12, lineHeight: '16px' },
	/*
	 * Underlined rather than tinted, because at this size and this colour a
	 * shade of green is not enough to say "this is a link". The padding is a
	 * thumb: seven characters of 12px type is a target nobody hits.
	 */
	buildLink: {
		color: { default: 'inherit', [bp.hover]: { default: 'inherit', ':hover': colors.muted } },
		textDecorationLine: 'underline',
		textDecorationColor: tint.white20,
		textUnderlineOffset: 3,
		padding: 8,
	},
});

/**
 * One of the screens that hangs off this one, with the sentence saying what it
 * is for.
 *
 * A component rather than the six near-identical blocks the class-name version
 * carried, where a heading, a blurb and a full-width button were kept in step
 * by hand.
 */
const LinkCard = ({ title, blurb, label, href }: { title: string; blurb?: string; label: string; href: string }) => {
	const router = useRouter();

	return (
		<section {...stylex.props(surfaces.glass, styles.card)}>
			<h2 {...stylex.props(styles.cardTitle, !blurb && styles.titleAlone)}>{title}</h2>
			{blurb && <p {...stylex.props(styles.blurb)}>{blurb}</p>}

			<Button variant='secondary' fullWidth onClick={() => router.push(href)}>
				{label}
			</Button>
		</section>
	);
};

/**
 * Which build this is, and a way to go and read it.
 *
 * Shown to everybody rather than only to admins, because the point of it is to
 * be readable off somebody else's phone: "the app is broken" and "which build
 * are you on" are the same question, and an admin-only version could never be
 * asked of the person it is broken for. Faint and last. Nobody needs it until
 * they are asked for it.
 *
 * Plain text on a local build, where there is no commit page to open. See
 * `lib/build.ts`.
 */
const BuildStamp = () => {
	const url = buildCommitUrl();

	return (
		<p {...stylex.props(styles.build)}>
			Build{' '}
			{url ? (
				<a {...stylex.props(focus.ring, styles.buildLink)} href={url} target='_blank' rel='noopener noreferrer'>
					{buildLabel()}
				</a>
			) : (
				buildLabel()
			)}
		</p>
	);
};

/**
 * Turning notifications on for this device, and saying what happened.
 *
 * Both halves report, because a registration that failed and one that worked
 * look identical on a phone otherwise.
 */
const useDeviceSwitch = (uid: string, setEnabled: (next: boolean) => void) => {
	const [message, setMessage] = useState<string | null>(null);

	const enable = async () => {
		setMessage(null);

		const result = await enablePush(uid);

		setEnabled(result.ok);
		setMessage(result.ok ? 'Notifications are on for this device.' : (result.reason ?? 'Something went wrong.'));
	};

	const disable = async () => {
		setMessage(null);
		await disablePush(uid);
		setEnabled(false);
		setMessage('This device will no longer get notifications.');
	};

	return { message, enable, disable };
};

/**
 * Whether this device gets notifications at all, or why it cannot.
 *
 * `enabled` is `null` while the answer is still being asked for, which is not
 * the same as off, so neither button is drawn until it lands.
 */
const DeviceSwitch = ({
	support,
	enabled,
	emailFallback,
	onEnable,
	onDisable,
}: {
	support: PushSupport | null;
	enabled: boolean | null;
	emailFallback: boolean;
	onEnable: () => Promise<void>;
	onDisable: () => Promise<void>;
}) => {
	if (support === 'needs-install') {
		return (
			<p {...stylex.props(styles.install)}>
				On iPhone and iPad, add Frescati to your home screen first. Safari only allows notifications for
				installed apps.
				{emailFallback && ' Until then these go to your email instead.'}
			</p>
		);
	}

	if (support === 'unsupported') {
		return (
			<p {...stylex.props(styles.unsupported)}>
				This browser doesn&apos;t support notifications.
				{emailFallback && ' These go to your email instead.'}
			</p>
		);
	}

	if (enabled === null) return null;

	return enabled ? (
		<Button variant='secondary' fullWidth onClick={onDisable}>
			Turn off on this device
		</Button>
	) : (
		<Button variant='primary' fullWidth onClick={onEnable}>
			Turn on notifications
		</Button>
	);
};

/**
 * Which kinds of notification you want at all, on every device you have
 * registered. Separate from the per-device switch above it.
 */
const PrefSwitches = ({
	prefs,
	ready,
	email,
	isAppAdmin,
	onSavePref,
}: {
	prefs: NotificationPrefs;
	ready: boolean;
	email: string | null;
	isAppAdmin: boolean;
	onSavePref: (key: keyof NotificationPrefs, next: boolean) => void;
}) => (
	<div {...stylex.props(styles.switches)}>
		<Toggle
			label='Reminders'
			description="Before a game you haven't answered yet."
			checked={prefs.reminders}
			disabled={!ready}
			onChange={next => onSavePref('reminders', next)}
		/>

		<Toggle
			label='Game changes'
			description='Cancellations, a moved kick-off, or a game short of players.'
			checked={prefs.gameChanges}
			disabled={!ready}
			onChange={next => onSavePref('gameChanges', next)}
		/>

		<Toggle
			label='Man of the match'
			description='When a game is confirmed and it is time to vote.'
			checked={prefs.motm}
			disabled={!ready}
			onChange={next => onSavePref('motm', next)}
		/>

		{/* Nobody else is ever sent one, so showing this to them would be a switch
		    with nothing behind it. */}
		{isAppAdmin && (
			<Toggle
				label='New players'
				description='When somebody signs into the app for the first time.'
				checked={prefs.newPlayers}
				disabled={!ready}
				onChange={next => onSavePref('newPlayers', next)}
			/>
		)}

		{isAppAdmin && (
			<Toggle
				label='Sign-up replies'
				description='Every time somebody answers a season that is signing up, a no as well as a yes.'
				checked={prefs.signupReplies}
				disabled={!ready}
				onChange={next => onSavePref('signupReplies', next)}
			/>
		)}

		{/* A channel rather than a kind, and the last row for that reason: it
		    decides how the switches above travel, never what they cover. */}
		<Toggle
			label='Email me if notifications fail'
			description={
				email
					? `Sends to ${email} when a notification can't reach your devices.`
					: "Sends an email when a notification can't reach your devices."
			}
			checked={prefs.emailFallback}
			disabled={!ready}
			onChange={next => onSavePref('emailFallback', next)}
		/>
	</div>
);

/** The whole notifications card: this device, then every device. */
const NotificationsCard = ({
	uid,
	email,
	isAppAdmin,
	prefs,
	ready,
	support,
	enabled,
	setEnabled,
	onSavePref,
}: {
	uid: string;
	email: string | null;
	isAppAdmin: boolean;
	prefs: NotificationPrefs;
	ready: boolean;
	support: PushSupport | null;
	enabled: boolean | null;
	setEnabled: (next: boolean) => void;
	onSavePref: (key: keyof NotificationPrefs, next: boolean) => void;
}) => {
	const { message, enable, disable } = useDeviceSwitch(uid, setEnabled);

	return (
		<section {...stylex.props(surfaces.glass, styles.card)}>
			<div {...stylex.props(styles.bellRow)}>
				<BellIcon {...stylex.props(styles.bell)} aria-hidden='true' />
				<h2 {...stylex.props(styles.cardTitle)}>Notifications</h2>
			</div>

			<p {...stylex.props(styles.notifyBlurb)}>
				Get a nudge when it&apos;s time to say whether you&apos;re playing, and a heads-up if a game is short or
				called off.
			</p>

			<DeviceSwitch
				support={support}
				enabled={enabled}
				emailFallback={prefs.emailFallback}
				onEnable={enable}
				onDisable={disable}
			/>

			{message && <p {...stylex.props(styles.message)}>{message}</p>}

			<PrefSwitches prefs={prefs} ready={ready} email={email} isAppAdmin={isAppAdmin} onSavePref={onSavePref} />
		</section>
	);
};

/**
 * The only way into the app-admin screens. Hidden rather than
 * shown-and-denied: nobody else has anything to do there.
 */
const AdminLinks = ({ show }: { show: boolean }) => {
	if (!show) return null;

	return (
		<>
			<LinkCard
				title='App admins'
				blurb='Manage who can create seasons and promote other admins.'
				label='Manage app admins'
				href='/admin'
			/>

			<LinkCard
				title='Who gets notified'
				blurb="Every account's notification settings, the devices they have registered, and who never added the app to their home screen."
				label='Notification status'
				href='/admin/notifications'
			/>

			<LinkCard
				title='Activity'
				blurb='When everybody last opened the app, so you can see who has quietly stopped turning up before a season is planned around them.'
				label="See who's still around"
				href='/admin/activity'
			/>

			<LinkCard
				title='Debug'
				blurb='Send each notification to your own devices, without staging the game state that would normally trigger it, and break things on purpose to check error reporting is working.'
				label='Open debug'
				href='/debug'
			/>
		</>
	);
};

const MePage = () => {
	const { user } = useAuth();
	const { seasonId } = useSeasonScope();
	const write = useWrite();

	const uid = user?.uid;

	// `enabled` is `null` while we're still asking. It reflects whether this
	// device holds a registered token, not whether the browser has granted
	// permission, those diverge the moment somebody turns notifications off.
	const { support, enabled, setEnabled } = usePushRegistration(uid);

	// The stored preferences, which apply to the account rather than this
	// device. The backend checks them before sending anything.
	//
	// Merged over the defaults rather than swapped for them: a profile written
	// before a preference existed is missing that key, and the backend reads
	// absent as opted in. Falling back only when the whole map is missing would
	// draw those switches off while notifications kept arriving, and saving any
	// other row would then write the wrong value in.
	const { user: profile, loading: profileLoading } = useUser(uid ?? null);
	const prefs = { ...DEFAULT_NOTIFICATION_PREFS, ...profile?.notificationPrefs };

	/**
	 * Every switch writes the whole map, so none of them may be touched before
	 * the profile has arrived.
	 *
	 * Until the first snapshot lands, `prefs` above is five hard-coded defaults
	 * rather than what this account chose, so a tap during that window saved
	 * the one preference asked for and silently turned the other four back on.
	 * Somebody who muted reminders months ago and came here to switch off the
	 * email fallback got both back, with nothing on screen to say so.
	 *
	 * One helper rather than the guard repeated per row: a sixth switch added
	 * below inherits it instead of having to remember it.
	 */
	const savePref = (key: keyof NotificationPrefs, next: boolean) => {
		if (!uid || profileLoading) return;

		void write(() => setNotificationPrefs(uid, { ...prefs, [key]: next }), "Couldn't save that preference.");
	};

	// Anybody a season could name as its payee: an app admin, or an admin of any season.
	const { seasons } = useSeasons();
	const canReceive = user?.isAppAdmin === true || (!!uid && seasons.some(season => season.adminUids?.includes(uid)));

	if (!user) return null;

	// Me is a tab of the season the user came from, so the bar it was tapped on
	// stays exactly as it was. Opened cold with no season, it's a leaf screen.
	return (
		<PageShell
			title='You'
			navItems={seasonId ? seasonNavItems(seasonId) : undefined}
			backHref={seasonId ? undefined : '/seasons'}
		>
			<div {...stylex.props(styles.page)}>
				{/* The card is the way to your own player screen, the same tap as
				    on your name anywhere else, rather than a row saying "Your
				    record" that would only ever be about you. */}
				<Link href={`/u/${user.uid}`} {...stylex.props(surfaces.glass, styles.profile)}>
					<Avatar displayName={user.displayName} photoURL={user.photoURL} size='lg' />
					<div {...stylex.props(styles.body)}>
						<p {...stylex.props(styles.name, utils.truncate)}>{user.displayName}</p>
						<p {...stylex.props(styles.email, utils.truncate)}>{user.email}</p>
						{user.isAppAdmin && (
							<StatusPill tone='brand' sx={styles.pill}>
								App admin
							</StatusPill>
						)}
					</div>
					<ChevronRightIcon {...stylex.props(styles.chevron)} aria-hidden='true' />
				</Link>

				<NotificationsCard
					uid={user.uid}
					email={user.email}
					isAppAdmin={user.isAppAdmin === true}
					prefs={prefs}
					ready={!!uid && !profileLoading}
					support={support}
					enabled={enabled}
					setEnabled={setEnabled}
					onSavePref={savePref}
				/>

				{canReceive && <SwishNumberField uid={user.uid} />}

				<LinkCard title='Seasons' label='Switch season' href='/seasons?browse=1' />

				<AdminLinks show={user.isAppAdmin === true} />

				<Button variant='ghost' fullWidth onClick={() => signOutOfApp('/')}>
					<ArrowRightStartOnRectangleIcon {...stylex.props(styles.out)} aria-hidden='true' />
					Sign out
				</Button>

				<BuildStamp />
			</div>
		</PageShell>
	);
};

export default MePage;
