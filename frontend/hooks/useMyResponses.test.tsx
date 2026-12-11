import { renderHook } from '@testing-library/react';

const mockOnSnapshot = vi.fn();
const mockWhere = vi.fn((...args: unknown[]) => ({ where: args }));
const mockUid = vi.hoisted(() => ({ current: 'anna' as string | null }));

vi.mock('firebase/firestore', () => ({
	collectionGroup: (_db: unknown, name: string) => ({ group: name }),
	query: (...parts: unknown[]) => ({ parts }),
	where: (...args: unknown[]) => mockWhere(...args),
	onSnapshot: (...args: unknown[]) => mockOnSnapshot(...args),
}));
vi.mock('../lib/firebaseClient', () => ({ getDb: () => ({}) }));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: mockUid.current ? { uid: mockUid.current } : null }) }));
vi.mock('../lib/sentry', () => ({ captureError: vi.fn() }));

import { useMyResponses } from './useMyResponses';

describe('useMyResponses', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockUid.current = 'anna';
		mockOnSnapshot.mockReturnValue(() => {});
	});

	it('asks for my answers in this season only', () => {
		renderHook(() => useMyResponses('s1'));

		expect(mockWhere).toHaveBeenCalledWith('uid', '==', 'anna');
		expect(mockWhere).toHaveBeenCalledWith('seasonId', '==', 's1');
		expect(mockOnSnapshot).toHaveBeenCalledTimes(1);
	});

	it('asks for nothing without a season', () => {
		renderHook(() => useMyResponses(null));

		expect(mockOnSnapshot).not.toHaveBeenCalled();
	});

	it('listens again when the season changes', () => {
		const unsubscribe = vi.fn();
		mockOnSnapshot.mockReturnValue(unsubscribe);

		const { rerender } = renderHook(({ seasonId }) => useMyResponses(seasonId), {
			initialProps: { seasonId: 's1' },
		});
		rerender({ seasonId: 's2' });

		expect(unsubscribe).toHaveBeenCalledTimes(1);
		expect(mockOnSnapshot).toHaveBeenCalledTimes(2);
		expect(mockWhere).toHaveBeenCalledWith('seasonId', '==', 's2');
	});
});
