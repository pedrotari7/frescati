# Rating reset to 50: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every player starts at 50 (Elo `BASE_ELO` = 1000), every confirmed game is re-rated from there, the data can be restored exactly, and 50 is the only way in from now on.

**Architecture:** The seed becomes a constant, so "unrated" means 1000. `computeGameRatings` is split into a Firestore read and a pure rating step, so a preview script and the real replay share one code path. A new `fromScratch` replay clears every stored rating under the ladder lock and re-rates the whole ledger forward. Backup and restore are two scripts around a JSON snapshot. The starting-rating feature is deleted.

**Tech Stack:** TypeScript, Firebase Admin SDK, Cloud Functions v2, vitest against the emulators, Next.js 15.

**Spec:** `docs/superpowers/specs/2026-11-28-rating-reset-to-50-design.md`

## Global Constraints

- Unrated always means `BASE_ELO` (1000, displayed 50). No other seed anywhere.
- Formula unchanged: `K_FACTOR`, `PROVISIONAL_K_FACTOR`, `RATE_WEIGHT`, `RESULT_WEIGHT`, `MOTM_BONUS_ELO` untouched.
- Confirmed lineups (`tournament/teams`) are never rewritten, including their `elos` snapshot.
- Nothing writes to the ladder outside the ladder lock (`withLadderLock` / `withDrainedLadderLock`).
- No hand edits to ledger documents. Every ledger and result write goes through `commitGameRatings`.
- Backups hold uids, so they are written outside the repo. Default directory `~/frescati-backups/`.
- House style for all prose (comments, test names, docs): plain, no em dashes, straight quotes. Run the `unslop` skill over new prose before each commit.
- Tests: `pnpm test:backend`, `pnpm test` (shared), `pnpm --filter frontend test`, `pnpm typecheck`, `pnpm fallow:audit`. On this machine 8080 is taken: run emulator suites with the alternate-port scratch `firebase.json` (see memory `emulator-ports-taken`). Commit from the repo root.
- Commit only when the user has said to go ahead with execution. Each task's commit step assumes that.

## Review Focus

1. **A replay request arriving while the scratch reset runs** (someone confirms a game or a vote closes). Expected: it is recorded as a pending floor and drained by the same lock holder after the scratch pass, re-rating from the new numbers, never from the old starting ratings. Test in Task 3.
2. **A user with a stored rating who appears in no ledger entry** (a `games: 0` starting rating, or an anomaly with `games > 0`). Expected: the reset deletes it. The preview lists the `games > 0` ones as anomalies so you see them before approving. Tests in Tasks 3 and 4.
3. **A ledger entry whose game or season has been deleted.** Expected: the scratch pass retires it exactly as a normal replay does, and the preview skips it the same way, so the two agree. Test in Task 4.
4. **Restoring after a game was confirmed between backup and restore.** Expected: restore refuses without `--force` and names the game. Test in Task 6.
5. **Running the reset twice, or a plain replay after it.** Expected: identical ladder, nothing moves. Test in Task 3.

---

### Task 1: Unrated means 50

**Files:**

- Modify: `shared/rating.ts` (remove `getSeedElo`, `createStartingRating`; change `getElo`; drop the `seedElo` parameter from `getRatingChanges` and its helpers around lines 430-470)
- Modify: `backend/src/lib/finalise.ts:110-145`, `backend/src/lib/rebuild.ts:160-180`, `backend/src/editLineup.ts:95-112`, `backend/scripts/seed/write.ts:830-1010`, `backend/scripts/rateReplayReport.ts:185-210`
- Modify: `shared/types.ts:160-168` (the `rating?` comment: "seeded from the group average" becomes "rated at 50")
- Test: `shared/rating.test.ts`, `backend/tests/rebuildTeams.test.ts`, `backend/tests/finaliseTournament.test.ts:150-170`
- Docs: `docs/ratings.md` (first bullet's "Unrated players seed at the live average of the season's rated members", the `seedElo` bullet's "seeded them at the live average")

**Interfaces:**

- Produces: `getElo(rating: PlayerRating | undefined): number`, which returns `rating?.elo ?? BASE_ELO`. `getRatingChanges(players: RatingInput[], matches: TournamentMatch[], positions: Record<string, number>): RatingDelta[]`, with no seed argument.
- `GameRatings.seedElo` stays `number | null`: `BASE_ELO` when anyone arrived unrated, otherwise `null`. Ledger `seedElo?` keeps its meaning and readers (`shared/leaderboard.ts`, `shared/player.ts`, `shared/recap.ts`) are untouched.

- [ ] **Step 1: Update the tests first**
    - `shared/rating.test.ts`: delete the `createStartingRating` and `getSeedElo` blocks and the `hasPlayed(createStartingRating(...))` case (use `{ elo: 1200, games: 0, updatedAt }` inline instead). Add `it('rates an unrated player at 50')`: `expect(getElo(undefined)).toBe(BASE_ELO)` and `expect(toDisplayRating(getElo(undefined))).toBe(50)`. Update every `getRatingChanges(..., seed)` call to drop the seed.
    - `backend/tests/rebuildTeams.test.ts:41,48,197`: replace `getSeedElo([])` with `BASE_ELO` and `getElo(undefined, …)` with `getElo(undefined)`.
    - `backend/tests/finaliseTournament.test.ts:154`: the case that expected `seedElo` 1100 off rated members now expects `1000`. Rename the test to say an unrated player is rated at 50 however the season's members are rated.
- [ ] **Step 2: Run and see them fail.** `pnpm test` and `pnpm test:backend -- rebuildTeams finaliseTournament`. Expected: type errors or a failing assertion on 1100 vs 1000.
- [ ] **Step 3: Implement.** In `rating.ts` delete `getSeedElo` and `createStartingRating`, change `getElo`, and drop the seed parameter through `getRatingChanges`. In each caller, remove the member-average computation and the extra `season.memberUids` profile reads that existed only for it. In `finalise.ts`, keep reading `season` (other code needs it), set `seedElo: Object.values(before).some(r => r === null) ? BASE_ELO : null`, and delete the "Seeded from the season's rated members" comment. In `rebuild.ts`, `getProfiles` reads only the pool's uids now. Rewrite the comment there too. In `rateReplayReport.ts`, the rated-off-the-ledger path keeps using `entry.seedElo ?? BASE_ELO` as the recorded input for old entries, passed through `rating` rather than as a seed argument. In `seed/write.ts`, drop `seedElo` from the build and use `BASE_ELO` where it was written.
- [ ] **Step 4: Update `docs/ratings.md`** to say unrated players are rated at 50.
- [ ] **Step 5: Verify.** `pnpm test`, `pnpm test:backend`, `pnpm typecheck`, `pnpm fallow:audit` all pass.
- [ ] **Step 6: Commit** `Rate every unrated player at 50`.

### Task 2: Split reading a game from rating it

**Files:**

- Modify: `backend/src/lib/finalise.ts:67-160` (`computeGameRatings`)
- Test: `backend/tests/finaliseTournament.test.ts` (existing suite must stay green unchanged)

**Interfaces:**

- Produces, exported from `backend/src/lib/finalise.ts`:
    - `interface RatedGameInputs { lineup: TournamentTeams; matches: TournamentMatch[]; motm: string[] }`
    - `loadRatedGame(seasonId: string, gameId: string, season: Season): Promise<RatedGameInputs | null>`, which reads teams, matches and the counted vote and applies `selectPlayedMatches`. Returns `null` for no lineup or no played matches.
    - `rateGame(inputs: RatedGameInputs, ratingOf: (uid: string) => PlayerRating | undefined, at: string): GameRatings`, which is pure: standings, positions, changes, MOTM, before, after, seedElo, teams, rate, expected.
    - `computeGameRatings` keeps its signature and becomes `loadRatedGame` → `getProfiles(uids)` → `rateGame`.

- [ ] **Step 1: Add a pure test.** In `backend/tests/finaliseTournament.test.ts` add `it('rates the same game the same way from an in-memory ladder')`. Seed a game, call `loadRatedGame`, then `rateGame` with `ratingOf` reading a `Map`, and assert `toEqual` against `computeGameRatings` for the same state.
- [ ] **Step 2: Run, expect failure** (`loadRatedGame` is not exported).
- [ ] **Step 3: Implement the split.** Move code; change no behaviour. `rateGame` must not touch `db`.
- [ ] **Step 4: Verify.** `pnpm test:backend`, `pnpm typecheck`, `pnpm fallow:audit` (watch for dupes) all pass.
- [ ] **Step 5: Commit** `Split reading a rated game from rating it`.

### Task 3: Replay from scratch

**Files:**

- Modify: `backend/src/lib/finalise.ts` (`replayRatingsFrom`, new `resetRatingsFromScratch`)
- Test: `backend/tests/finaliseTournament.test.ts`, new `describe('resetRatingsFromScratch')`

**Interfaces:**

- Consumes: `getElo` (Task 1).
- Produces:
    - `replayRatingsFrom(fromMillis: number, options?: { fromScratch?: boolean }): Promise<number>`. With `fromScratch`, `fromMillis` must be `0` (throw otherwise). The latest-first rewind is replaced by deleting `rating` from **every** user document that has one, read as `db.collection('users').get()` filtered in memory (the group is small). The forward pass is unchanged.
    - `resetRatingsFromScratch(): Promise<number | null>`, which is `withLadderLock(async () => (await replayRatingsFrom(0, { fromScratch: true })) + (await drainRatingReplays()))`. `null` when the lock never came free. Waits rather than defers, because a person is running it.

- [ ] **Step 1: Write the failing tests**
    - `it('starts everybody at 50 whatever they started on')`: three players, one with an admin starting rating `{ elo: 1200, games: 0 }`, one unrated, one whose first ledger `before` is a starting rating of 900. Two confirmed games. After `resetRatingsFromScratch()` every player's ratings equal those from a control run in which the same games were confirmed with nobody rated beforehand. Build the control by clearing Firestore, writing the same games with nobody rated, and confirming them in kickoff order through the same finalise path the existing tests use.
    - `it('clears a starting rating nobody has played on')`: a user with `{ elo: 1300, games: 0 }` and no ledger entry has no `rating` afterwards.
    - `it('clears a rating the ledger cannot account for')`: a user with `{ elo: 1300, games: 4 }` and no ledger entry has no `rating` afterwards.
    - `it('lands on the same ladder run twice, and a plain replay moves nothing')`: snapshot users and ledger after one reset, run it again, then `requestRatingReplay(0)`, and all are deep-equal to the snapshot.
    - `it('drains a replay requested while it runs, from the new numbers')`: set `pendingFrom` on the lock doc inside the task (call `withDrainedLadderLock(t, …)` from a concurrent promise, or write the floor directly as `ladderLock.test.ts` does) and assert the final ladder equals the plain reset result.
    - `it('refuses a scratch replay from anywhere but the start')`: `replayRatingsFrom(5, { fromScratch: true })` rejects.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement** as in Interfaces. Log `'Reset the ladder from scratch'` with the counts of cleared ratings and replayed games.
- [ ] **Step 4: Verify.** `pnpm test:backend`, `pnpm typecheck`, `pnpm fallow:audit`.
- [ ] **Step 5: Commit** `Replay the ladder from scratch`.

### Task 4: Preview the reset

**Files:**

- Create: `backend/scripts/previewRatingReset.ts`
- Modify: `backend/package.json` (script `preview-rating-reset`, same ts-node form as `replay-ratings`)
- Test: `backend/tests/previewRatingReset.test.ts`

**Interfaces:**

- Consumes: `loadRatedGame`, `rateGame` (Task 2), `resetRatingsFromScratch` (Task 3, test only).
- Produces:
    - `interface ResetRow { uid: string; name: string; games: number; now: number | null; after: number | null; diff: number | null }`, display points, `null` for unrated.
    - `previewRatingReset(db: Firestore): Promise<{ rows: ResetRow[]; anomalies: string[]; skipped: number }>`. Walks the ledger in `kickoffMillis` order with an in-memory `Map<uid, PlayerRating>` starting empty, `loadRatedGame` then `rateGame`, writing `after` into the map. A missing game or season is skipped and counted. Users with a stored rating `games > 0` who appear in no ledger entry go in `anomalies`. Rows cover every user with a rating now or after, sorted by `diff` descending.
    - `main(context: ScriptContext)` prints a fixed-width table (name, games, now, after, diff), then the anomalies and the skipped count. It writes nothing; `--dry-run` is irrelevant.

- [ ] **Step 1: Write the failing tests**
    - `it('predicts exactly what the reset writes')`: seed three games with mixed starting ratings and one deleted-game ledger entry, run `previewRatingReset`, then `resetRatingsFromScratch`, and assert each row's `after` equals `toDisplayRating(users/{uid}.rating.elo)` read back, and `skipped === 1`.
    - `it('writes nothing')`: users and ledger are deep-equal before and after the preview.
    - `it('names a rating the ledger cannot account for')`: a `{ games: 4 }` user with no entries appears in `anomalies`.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.** Header comment in the style of `rateReplayReport.ts`: what it answers, that it writes nothing, usage lines including the emulator form.
- [ ] **Step 4: Verify.** Tests, `pnpm --filter backend typecheck:scripts`, `pnpm typecheck`, `pnpm fallow:audit`.
- [ ] **Step 5: Commit** `Preview what a reset to 50 does to everyone`.

### Task 5: `replay-ratings --from-scratch`, and re-picking upcoming lineups

**Files:**

- Modify: `backend/scripts/lib/script.ts` (`ScriptContext` gains `flags: ReadonlySet<string>`: every `--x` in argv except `--dry-run`)
- Modify: `backend/scripts/replayRatings.ts`
- Modify: `backend/src/lib/teams.ts` (extract `bumpTeamsGeneration`)
- Test: `backend/tests/replayRatings.test.ts` (its `context()` helper gains `flags`)

**Interfaces:**

- Consumes: `resetRatingsFromScratch` (Task 3), `runTeamRebuild` from `backend/src/lib/rebuild.ts`.
- Produces: `bumpTeamsGeneration(seasonId: string, gameId: string): Promise<number | null>` in `teams.ts`, the transaction currently inside `invalidateTeams`, which now calls it.
- `replay-ratings --from-scratch`: a date argument with it is a `UsageError`. A dry run prints the ledger summary plus "and clears every stored rating first", then stops. A real run calls `resetRatingsFromScratch()`. A `null` result exits with "The ladder is busy, try again in a minute." Afterwards it re-picks lineups in-process: for each season, games with `kickoff > now`, `status !== 'cancelled'` and no `resultFinalisedAt` get `bumpTeamsGeneration` then `runTeamRebuild({ seasonId, gameId, generation })`, not forced, so a hand-edited lineup is left alone. It prints how many were re-picked. In-process rather than the task queue because a script has no queue to rely on.

- [ ] **Step 1: Write the failing tests** in `replayRatings.test.ts`:
    - `it('resets from scratch when asked')`: a player with a 1200 starting rating ends at the same rating as the control in Task 3.
    - `it('refuses a date with --from-scratch')`: rejects with `UsageError`.
    - `it('re-picks an upcoming lineup, and leaves a confirmed or hand-edited one alone')`: one future game with a lineup, one future game with `edited: true`, one confirmed game. Only the first gets a new `generation`.
    - `it('writes nothing on a dry run')`.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.** Extend the script's header comment with the `--from-scratch` usage and "deploy first".
- [ ] **Step 4: Verify.** `pnpm test:backend`, `pnpm --filter backend typecheck:scripts`, `pnpm typecheck`, `pnpm fallow:audit`.
- [ ] **Step 5: Commit** `Let replay-ratings start everybody from 50`.

### Task 6: Backup and restore

**Files:**

- Create: `backend/scripts/backupRatings.ts`, `backend/scripts/restoreRatings.ts`, `backend/scripts/lib/ratingSnapshot.ts` (the shared shape and the read)
- Modify: `backend/package.json` (scripts `backup-ratings`, `restore-ratings`)
- Test: `backend/tests/ratingSnapshot.test.ts`

**Interfaces:**

- Produces:
    - `interface RatingSnapshot { takenAt: string; projectId: string; users: Record<string, PlayerRating | null>; ledger: Record<string, RatingLedgerEntry>; results: Record<string, TournamentResult>; counts: { users: number; rated: number; ledger: number; results: number } }`. `results` is keyed by full document path. `users` covers every user document, with `null` for unrated.
    - `readRatingSnapshot(db: Firestore, projectId: string): Promise<RatingSnapshot>`. Results come from `collectionGroup('tournament')`, filtered to doc id `result`. It throws if any value is not plain JSON (a Firestore `Timestamp`, for instance), naming the path, so a snapshot can never silently lose a type.
    - `backup-ratings [dir]` writes `<dir or ~/frescati-backups>/ratings-<projectId>-<takenAt>.json`, reads the file back and checks its counts match, then prints the path and counts. It refuses a directory inside the repo.
    - `restore-ratings <file> [--force] [--dry-run]`, run under `withLadderLock`: (a) refuses unless the file's `projectId` matches; (b) refuses without `--force` if any ledger entry now has `finalisedAt > takenAt`, naming those games; (c) `set` (not merge) every ledger entry and result in the snapshot; (d) for each user in the snapshot, sets `rating` or deletes it when `null`; (e) deletes ledger entries and result documents not in the snapshot; (f) prints counts for each. A dry run prints (c) to (e) as counts and writes nothing.

- [ ] **Step 1: Write the failing tests**
    - `it('restores exactly what it backed up')`: seed mixed ratings, back up, run `resetRatingsFromScratch`, restore, then `readRatingSnapshot` deep-equals the original apart from `takenAt`.
    - `it('removes a ledger entry and a result the snapshot did not have')`.
    - `it('refuses a game confirmed after the backup unless forced')`.
    - `it('refuses a snapshot from another project')`.
    - `it('refuses to write a backup inside the repo')`.
- [ ] **Step 2: Run, expect failure.**
- [ ] **Step 3: Implement.** Headers explain that this is the undo for a reset and that the managed export is the last resort behind it.
- [ ] **Step 4: Verify.** Tests, `pnpm --filter backend typecheck:scripts`, `pnpm typecheck`, `pnpm fallow:audit`.
- [ ] **Step 5: Commit** `Back up and restore the ladder`.

### Task 7: Remove starting ratings

**Files:**

- Delete: `backend/src/setStartingRating.ts`, `backend/tests/setStartingRating.test.ts`, `frontend/app/(app)/admin/ratings/page.tsx` (the whole page is the editor), `frontend/lib/db/ratings.ts`
- Modify: `backend/src/index.ts:24` (drop the export), `backend/tests/index.test.ts:85` (drop the name), `frontend/app/(app)/me/page.tsx:355-360` (drop the "Starting ratings" `LinkCard`), `frontend/app/(app)/u/[uid]/page.tsx:165` (comment mentions `/admin/ratings`), `backend/src/lib/teams.ts` (`invalidateTeams` loses its only caller, so delete it and keep `bumpTeamsGeneration`)
- Docs: `docs/ratings.md` (delete the "starting rating" bullet and replace it with one line: everybody starts at 50, there is no override, and why: the group decided an estimate was a worse start than an even one)

- [ ] **Step 1: Delete and edit as listed.** Grep the frontend for anything left importing them (`hasPlayed` stays used elsewhere; check).
- [ ] **Step 2: Verify.** `pnpm test:all` (stop `dev:seeded` first), `pnpm typecheck`, `pnpm fallow:audit` (expect it to catch any orphan), and `pnpm test:e2e --project=mobile` after checking port 3000 is free, since the `/me` admin card list changed.
- [ ] **Step 3: Commit** `Drop starting ratings: everybody starts at 50`.

### Task 8: The run (with you, in one sitting)

Not code. Do it on a day with no game, after Tasks 1 to 7 are merged to `main`.

- [ ] **Pre-flight.** No game today; no game played but not yet confirmed; no open man-of-the-match vote. Check in the app's admin views, or with a quick Firestore query for `resultFinalisedAt` missing on past non-cancelled games.
- [ ] **Managed export.** `gcloud firestore export gs://<bucket>/rating-reset-<date> --project <project>`. You choose the bucket. Wait for "Export completed".
- [ ] **JSON backup.** `pnpm --filter backend backup-ratings` and note the printed path and counts.
- [ ] **Deploy.** `firebase deploy --only functions` (confirm deleting `setStartingRating`), then the frontend through the usual Vercel path.
- [ ] **Preview.** `pnpm --filter backend preview-rating-reset`. You review the table and the anomalies. Stop here if anything looks wrong.
- [ ] **Reset.** `pnpm --filter backend replay-ratings --from-scratch`.
- [ ] **Check.** Run `preview-rating-reset` again: every `diff` is 0. Spot-check the season table and two profiles in the app.
- [ ] **If wrong.** `pnpm --filter backend restore-ratings <file>`, then roll back the deploy to the previous commit if the code is at fault. The managed export (`gcloud firestore import`) is the last resort.
