const mockGetDocs = vi.fn();
const mockGetDoc = vi.fn();
const mockSetDoc = vi.fn();
const mockWhere = vi.fn();
const mockCollectionGroup = vi.fn();
const DB = { db: true };

vi.mock('firebase/firestore', () => ({
	getDocs: (...args: unknown[]) => mockGetDocs(...args),
	onSnapshot: vi.fn(),
	deleteDoc: vi.fn(),
	deleteField: vi.fn(),
	getDoc: (...args: unknown[]) => mockGetDoc(...args),
	setDoc: (...args: unknown[]) => mockSetDoc(...args),
	updateDoc: vi.fn(),
	collectionGroup: (...args: unknown[]) => mockCollectionGroup(...args),
	query: vi.fn(),
	where: (...args: unknown[]) => mockWhere(...args),
}));

vi.mock('../firebaseClient', () => ({ getDb: () => DB }));

vi.mock('./paths', () => ({
	responseDoc: () => ({}),
	responsesCol: (_seasonId: string, gameId: string) => ({ gameId }),
}));

import type { GameResponse } from '@shared/types';
import { fetchSeasonResponses, setResponse } from './responses';

const gameIds = (count: number) => Array.from({ length: count }, (_, at) => `g${at + 1}`);

const answer = (gameId: string, id: string, data: object) => ({
	id,
	ref: { parent: { parent: { id: gameId } } },
	data: () => data,
});

beforeEach(() => {
	vi.clearAllMocks();
	mockSetDoc.mockResolvedValue(undefined);
});

describe('setResponse', () => {
	it('files the answer under its season', async () => {
		const existingResponse = { uid: 'u1', status: 'out', role: 'member', respondedAt: '2026-12-01T10:00:00.000Z' };

		await setResponse('s1', 'g1', 'u1', 'in', 'member', existingResponse as GameResponse);

		expect(mockSetDoc.mock.calls[0][1]).toMatchObject({ seasonId: 's1' });
	});
});

describe('fetchSeasonResponses', () => {
	it('keys an answer by the document id, not the uid field beside it', async () => {
		mockGetDocs.mockResolvedValue({ docs: [answer('g1', 'ana', { uid: 'nina', status: 'in' })] });

		await expect(fetchSeasonResponses('s1', ['g1'])).resolves.toEqual({
			g1: { ana: { uid: 'nina', status: 'in' } },
		});
	});

	it('reads the season in one query', async () => {
		mockGetDocs.mockResolvedValue({ docs: [] });

		await fetchSeasonResponses('s1', gameIds(20));

		expect(mockGetDocs).toHaveBeenCalledTimes(1);
		expect(mockCollectionGroup).toHaveBeenCalledWith(DB, 'responses');
		expect(mockWhere).toHaveBeenCalledWith('seasonId', '==', 's1');
	});

	it('leaves out answers to games it was not asked about', async () => {
		mockGetDocs.mockResolvedValue({
			docs: [answer('g1', 'ana', { status: 'in' }), answer('g9', 'ben', { status: 'out' })],
		});

		await expect(fetchSeasonResponses('s1', ['g1'])).resolves.toEqual({ g1: { ana: { status: 'in' } } });
	});

	it('hands back an empty answer list for a game nobody answered', async () => {
		mockGetDocs.mockResolvedValue({ docs: [answer('g1', 'ana', { status: 'in' })] });

		await expect(fetchSeasonResponses('s1', ['g1', 'g2'])).resolves.toEqual({
			g1: { ana: { status: 'in' } },
			g2: {},
		});
	});
});
