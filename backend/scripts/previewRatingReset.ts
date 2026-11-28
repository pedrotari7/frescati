/**
 * What resetting the ladder to 50 would do to everyone, before it does it.
 *
 * `resetRatingsFromScratch` takes every rating off every profile and re-rates
 * the whole ledger in kickoff order, so each player's first game rates them at
 * 50 whatever they were before. It cannot be taken back except from a backup, so
 * whoever runs it reads this table first and approves it.
 *
 * **It writes nothing.** The ledger is walked in memory with a ladder that
 * starts empty, using the same `loadRatedGame` and `rateGame` the reset uses and
 * the same `finalisedAt` for each game, so the "after" column is what the reset
 * will produce rather than an estimate of it. The test that holds this to its
 * word runs both and compares. Safe to point at the live project.
 *
 * Columns are display points, whole numbers, as the app shows them. "Diff" is
 * the difference of the two rounded numbers, so the row adds up when read. A
 * dash means unrated: no rating now, or none after, because the ledger never
 * rates them. "Games" is the count the reset will leave, or the stored count for
 * somebody it will unrate.
 *
 * Two things are listed under the table. Anomalies are players holding a rating
 * with games played that no re-rated ledger entry accounts for, whose rating the reset
 * simply deletes. Skipped is the number of ledger entries whose game or season
 * has been deleted, which the reset retires without rating.
 *
 * Usage:
 *   pnpm --filter backend preview-rating-reset
 *
 * Against the local emulator instead of the real project:
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 pnpm --filter backend preview-rating-reset
 *
 * Credentials, in order of preference:
 *   1. `gcloud auth application-default login` (no key file on disk)
 *   2. GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json
 */

import type { Firestore } from 'firebase-admin/firestore';
import type { AppUser, PlayerRating, RatingLedgerEntry, Season } from '../../shared/types';
import { toDisplayRating } from '../../shared/rating';
import { runScript } from './lib/script';
import type { ScriptContext } from './lib/script';

export interface ResetRow {
	uid: string;
	name: string;
	games: number;
	/** Display points, `null` when unrated. */
	now: number | null;
	after: number | null;
	/** `after - now` on the rounded numbers, `null` unless both exist. */
	diff: number | null;
}

const displayOf = (rating: PlayerRating | undefined): number | null => (rating ? toDisplayRating(rating.elo) : null);

export const previewRatingReset = async (
	db: Firestore
): Promise<{ rows: ResetRow[]; anomalies: string[]; skipped: number; cleared: string[] }> => {
	// Imported here rather than at the top: the module reaches for a Firestore
	// handle as it loads, and `runScript` has only just initialised the app.
	const { loadRatedGame, rateGame } = await import('../src/lib/finalise');

	const [entriesSnap, usersSnap] = await Promise.all([
		db.collection('ratingLedger').orderBy('kickoffMillis', 'asc').get(),
		db.collection('users').get(),
	]);

	const entries = entriesSnap.docs.map(doc => doc.data() as RatingLedgerEntry);
	const ladder = new Map<string, PlayerRating>();
	const inLedger = new Set<string>();
	let skipped = 0;
	const cleared: string[] = [];

	for (const entry of entries) {
		const [gameSnap, seasonSnap] = await Promise.all([
			db.doc(`seasons/${entry.seasonId}/games/${entry.gameId}`).get(),
			db.doc(`seasons/${entry.seasonId}`).get(),
		]);

		// Same test the reset applies: a game or season that has gone is retired
		// and rates nobody.
		if (!gameSnap.exists || !seasonSnap.exists) {
			skipped++;
			continue;
		}

		const season = { ...seasonSnap.data(), id: seasonSnap.id } as Season;
		const inputs = await loadRatedGame(entry.seasonId, entry.gameId, season);

		// Nothing to rate. Nobody's rating moves, but the reset is not idle: it
		// clears the game's ratings, which deletes the ledger entry and the
		// result and puts the game back to scheduled. Counted so it is seen.
		if (!inputs) {
			cleared.push(`${entry.seasonId}/${entry.gameId}`);
			continue;
		}

		// Only entries that are really re-rated count as accounting for a player.
		for (const uid of [...Object.keys(entry.before ?? {}), ...Object.keys(entry.after ?? {})]) inLedger.add(uid);

		for (const [uid, rating] of Object.entries(rateGame(inputs, uid => ladder.get(uid), entry.finalisedAt).after)) {
			ladder.set(uid, rating);
		}
	}

	const users = new Map(usersSnap.docs.map(doc => [doc.id, doc.data() as AppUser]));

	const anomalies = [...users]
		.filter(([uid, user]) => (user.rating?.games ?? 0) > 0 && !inLedger.has(uid))
		.map(
			([uid, user]) =>
				`${user.displayName ?? uid} (${uid}) has ${user.rating?.games} rated games and is in no ledger entry`
		);

	const rows = [...new Set([...users.keys(), ...ladder.keys()])]
		.map((uid): ResetRow => {
			const user = users.get(uid);
			const now = displayOf(user?.rating);
			const after = displayOf(ladder.get(uid));

			return {
				uid,
				name: user?.displayName ?? uid,
				games: ladder.get(uid)?.games ?? user?.rating?.games ?? 0,
				now,
				after,
				diff: now !== null && after !== null ? after - now : null,
			};
		})
		.filter(row => row.now !== null || row.after !== null)
		.sort((a, b) => (b.diff ?? -Infinity) - (a.diff ?? -Infinity) || a.name.localeCompare(b.name));

	return { rows, anomalies, skipped, cleared };
};

const cell = (value: number | null, signed = false): string =>
	value === null ? '-' : signed && value > 0 ? `+${value}` : String(value);

export const main = async ({ db }: ScriptContext) => {
	const { rows, anomalies, skipped, cleared } = await previewRatingReset(db);

	const width = Math.max(4, ...rows.map(row => row.name.length));
	const line = (name: string, ...rest: string[]) =>
		`${name.padEnd(width)}  ${rest.map(value => value.padStart(5)).join('  ')}`;

	console.log(line('Name', 'Games', 'Now', 'After', 'Diff'));

	for (const row of rows) {
		console.log(line(row.name, String(row.games), cell(row.now), cell(row.after), cell(row.diff, true)));
	}

	console.log(`\n${rows.length} players listed. Nothing was written.`);
	console.log(`${skipped} ledger entries skipped because their game or season has been deleted.`);

	if (cleared.length > 0) {
		console.log('\nGames the reset will un-confirm, deleting their results and ledger entries:');
		for (const game of cleared) console.log(`  ${game}`);
	}

	if (anomalies.length > 0) {
		console.log('\nRatings the ledger cannot account for, which the reset deletes:');
		for (const anomaly of anomalies) console.log(`  ${anomaly}`);
	}
};

// Only when run as a command, so a test can import `main` and drive it
// against the emulators without `runScript` reaching for real credentials.
if (require.main === module) runScript(main);
