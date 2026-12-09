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

/** The people who gave this answer, by name. */
const answeredWith = (signups: Signup[], status: SignupStatus, usersByUid: Map<string, AppUser>) =>
	signups
		.filter(signup => signup.status === status)
		.map(signup => ({ uid: signup.uid, person: usersByUid.get(signup.uid) }))
		.sort((a, b) => byDisplayName(a.person ?? {}, b.person ?? {}));

const People = ({ people }: { people: ReturnType<typeof answeredWith> }) =>
	people.map(({ uid, person }) => (
		<div key={uid} {...stylex.props(listRow, styles.row)}>
			<Person person={person ?? { displayName: displayNameOf(null), photoURL: null }} />
		</div>
	));

/**
 * Who has answered so far, by name. A draft's page shows it under the question.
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
