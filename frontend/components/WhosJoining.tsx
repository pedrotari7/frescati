'use client';

import * as stylex from '@stylexjs/stylex';
import type { AppUser, Signup, SignupStatus } from '@shared/types';
import { byDisplayName } from '@shared/format';
import { displayNameOf } from '../lib/people';
import Person from './Person';
import { ListCard, ListEmpty, SectionHeading, listRow } from './Section';

const styles = stylex.create({
	sections: { display: 'flex', flexDirection: 'column', gap: 24 },
	heading: { marginBottom: 8, paddingInline: 4 },
	row: { display: 'flex', alignItems: 'center', gap: 12, paddingBlock: 10 },
});

/**
 * The people who gave this answer, first to answer at the top. `answeredAt`
 * is kept when somebody changes their mind, so a no turned yes keeps its place.
 * A tie, which only a seed or a script produces, falls back to the name.
 */
const answeredWith = (signups: Signup[], status: SignupStatus, usersByUid: Map<string, AppUser>) =>
	signups
		.filter(signup => signup.status === status)
		.map(signup => ({ uid: signup.uid, answeredAt: signup.answeredAt, person: usersByUid.get(signup.uid) }))
		.sort((a, b) => a.answeredAt.localeCompare(b.answeredAt) || byDisplayName(a.person ?? {}, b.person ?? {}));

const People = ({ people }: { people: ReturnType<typeof answeredWith> }) =>
	people.map(({ uid, person }) => (
		<div key={uid} {...stylex.props(listRow, styles.row)}>
			<Person person={person ?? { displayName: displayNameOf(null), photoURL: null }} />
		</div>
	));

/**
 * Who has answered so far, in the order they answered. A draft's page shows it under the question.
 *
 * The yeses always show, with "Nobody yet." when there are none, because that
 * list is the squad. The noes show only once somebody has said no. Somebody
 * who has not answered is in neither, a missing answer being its own state.
 */
const WhosJoining = ({ signups, usersByUid }: { signups: Signup[]; usersByUid: Map<string, AppUser> }) => {
	const joining = answeredWith(signups, 'yes', usersByUid);
	const notJoining = answeredWith(signups, 'no', usersByUid);

	return (
		<div {...stylex.props(styles.sections)}>
			<section>
				<SectionHeading sx={styles.heading}>Who&apos;s joining ({joining.length})</SectionHeading>
				<ListCard>
					{joining.length === 0 ? <ListEmpty>Nobody yet.</ListEmpty> : <People people={joining} />}
				</ListCard>
			</section>
			{notJoining.length > 0 && (
				<section>
					<SectionHeading sx={styles.heading}>Not joining ({notJoining.length})</SectionHeading>
					<ListCard>
						<People people={notJoining} />
					</ListCard>
				</section>
			)}
		</div>
	);
};

export default WhosJoining;
