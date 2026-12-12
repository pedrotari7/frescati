'use client';

import type { AppUser, KitItem } from '@shared/types';
import PersonPickerSheet from './PersonPickerSheet';

/**
 * Handing a piece of kit to somebody else.
 *
 * The squad and only the squad. The security rules refuse a holder who isn't
 * on `memberUids`, so offering an extra here would be offering a tap that
 * fails. The current holder stays in the list, marked.
 */
const KitTransferSheet = ({
	item,
	squad,
	open,
	onClose,
	onTransfer,
}: {
	item: KitItem | null;
	/** Season members, already sorted by name. */
	squad: Pick<AppUser, 'uid' | 'displayName' | 'photoURL'>[];
	open: boolean;
	onClose: () => void;
	onTransfer: (holderUid: string) => Promise<void>;
}) => (
	<PersonPickerSheet
		open={open && !!item}
		onClose={onClose}
		title={<>Who has {item?.name}?</>}
		blurb='Pick whoever is taking it home. Anyone in the squad can change this later.'
		searchLabel='Search the squad'
		people={squad}
		chosen={item?.holderUid ? { uid: item.holderUid, label: 'Has it' } : undefined}
		onPick={async holderUid => {
			await onTransfer(holderUid);
			onClose();
		}}
	/>
);

export default KitTransferSheet;
