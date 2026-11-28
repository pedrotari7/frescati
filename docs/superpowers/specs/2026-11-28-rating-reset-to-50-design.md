# Rating reset: everyone starts at 50

## Intent

The ladder should have started with every player on 50 (Elo `BASE_ELO`, 1000). Instead, players began from an admin-set starting rating (`setStartingRating`) or from the live average of the season's rated members (`getSeedElo`). This rewrites history so that every rated player begins at 50 and every confirmed game is re-rated from there, and it makes 50 the only way in from now on.

## Decisions

- **Replay, not shift.** Every game is re-rated from 50 with the formula as shipped. Results and scorelines stay the same; the per-game deltas get recomputed, because an Elo change depends on the ratings going in. Rejected: keeping the old deltas and offsetting each player by a constant. That leaves ledger `before` values that the formula would not produce, and the next correction that triggers a replay would quietly unpick it.
- **Scope: everyone in the ledger.** All career history, every season.
- **Unplayed starting ratings (`games: 0`) are deleted.** Those players become unrated, which now means 50.
- **Going forward, always 50.** The starting-rating feature is removed outright, not hidden.
- **Backup: both.** A managed Firestore export to GCS as the last resort, plus a focused JSON snapshot with a matching restore script as the tool we'd actually reach for.
- **Verify with a dry-run report** that you approve before anything is written.
- **One sitting, in a quiet window**: back up, deploy, report, approve, replay, check.
- **Telling the group is out of scope.** You'll do it yourself.

## Goals, non-goals, anti-goals

- Goal: after the run, replaying from the start with the deployed code gives the same ladder (the replay is a fixed point).
- Goal: the rating data can be restored exactly to its state before the run.
- Non-goal: changing the formula (K, weights, MOTM pot), lineups of confirmed games, or recaps.
- Anti-goal: hand-editing ledger documents. Anti-goal: any window where production functions rate games with different seeding from the replay.

## Design

### 1. Seeding is always 50 (code)

- `shared/rating.ts`: drop `getSeedElo`. An unrated player's Elo is `BASE_ELO`; `getElo(rating)` falls back to it. Drop `createStartingRating`. `hasPlayed` stays, since the ladder and the provisional K still read `games`.
- Callers updated: `backend/src/lib/finalise.ts`, `backend/src/lib/rebuild.ts`, `backend/src/editLineup.ts`, `backend/scripts/rateReplayReport.ts`, `backend/scripts/seed/write.ts`.
- `seedElo` on ledger entries stays in the type and is still written. It will read 1000 on every entry after the replay, and the season table and profile already rely on it to score a first appearance. Removing it is a later cleanup if you want one. (Builder's call.)
- Delete `backend/src/setStartingRating.ts` and its export in `backend/src/index.ts`, the starting-rating UI in `frontend/app/(app)/admin/ratings/page.tsx` (or the whole page if that is all it does), the client wrapper in `frontend/lib/db/ratings.ts`, and their tests. The deployed callable is deleted on the next `firebase deploy --only functions` (it asks to confirm).
- `docs/ratings.md`: rewrite the "starting rating" bullet and the "unrated players seed at the live average" lines. `backend/scripts/backfillLedgerSeed.ts` is now obsolete for new data; delete it or leave it, builder's call, the fallow gate decides.

### 2. Replay from scratch (code)

`replayRatingsFrom` rewinds latest-first to each player's earliest `before`, which is exactly the starting ratings being removed. Add a "from scratch" option, used only by the script:

- `replay-ratings --from-scratch`: same ladder lock and `requestRatingReplay` path. After the rewind and before the forward pass, delete `rating` from every user in the rewound set **and** from every user whose rating has `games: 0`. Then replay as usual. The forward pass rewrites `before`, `after`, `seedElo`, `rate`, `expected` and `tournament/result` on every entry.
- Mutually exclusive with a date argument. A scratch start only means something from the beginning.
- The pending-floor mechanism carries a millis value. The scratch flag has to be carried alongside it, or applied before calling `requestRatingReplay(0)` in a way that a concurrently drained request cannot undo. The builder picks how and the plan explains the choice. Clearing ratings _after_ the rewind is the requirement.
- Tests against the emulator: an admin starting rating, a season-average seed and an unplayed `games: 0` player all end at the same ratings as a world where everyone began unrated; running it twice gives the same ladder; a plain replay afterwards changes nothing.

### 3. Backup and restore (scripts)

- **Managed export**: `gcloud firestore export gs://<bucket>/rating-reset-2026-11-28` of the whole database, run by hand and documented in the runbook. The bucket and project come from you at run time.
- **`backup-ratings`** script: writes a timestamped JSON file **outside the repo** (it holds uids) with every `users/{uid}.rating` (and which users had none), every `ratingLedger` document, and every `seasons/*/games/*/tournament/result` document. Records the counts and a checksum.
- **`restore-ratings <file>`** script: takes the ladder lock, writes every saved document back exactly, deletes `rating` from users that had none, deletes ledger entries and results that are not in the snapshot, and refuses to run if any game was confirmed after the snapshot's timestamp unless forced. `--dry-run` prints what it would change.
- Tested round-trip on the emulator: back up, replay from scratch, restore, then the data is byte-equal to the backup.

### 4. Dry-run report

Extend `rate-replay-report` (or add `--from-scratch` to it) to rate the ledger in memory from 50 without writing anything, and print per player: name, games, current display rating, display rating after the reset, the difference. Sorted by difference. This is the table you approve.

### 5. Runbook (in the plan, run together)

1. Pre-flight: no game is waiting on confirmation, no man-of-the-match vote is open, no game today.
2. Managed export, then `backup-ratings`; check the counts.
3. Deploy functions and frontend with the seeding change.
4. `rate-replay-report --from-scratch` and review the table.
5. `replay-ratings --from-scratch`.
6. Check: a second `rate-replay-report` shows nothing left to change; spot-check the season table and two profiles; re-pick lineups for upcoming games (Reshuffle, or a small loop over open games through the existing invalidation).
7. Restore path if anything is wrong: `restore-ratings <file>`, then redeploy the previous commit if needed.

## Left to the builder

How the scratch flag rides through the pending floor; whether `seedElo` and `backfillLedgerSeed` go now or later; whether the admin ratings page survives with what is left on it; how upcoming lineups get re-picked in step 6.
