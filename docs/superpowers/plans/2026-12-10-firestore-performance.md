# Firestore performance implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut what the app downloads and recomputes on every launch and every profile change, and shorten the wait for a headcount after a cold function start.

**Architecture:** Five independent pieces, shipped as separate PRs because `main` deploys the backend and then the frontend on every merge. (1) Responses get a `seasonId` field, so "my answers" and "the season's answers" become one scoped collection-group query each. This ships as a write PR, a backfill, then a read PR. (2) One app-wide provider holds the users and seasons listeners. (3) `lastSeenAt` moves off the public profile into an admin-only `presence/{uid}` document, so a visit stops waking every roster. (4) `onResponseWrite` keeps one warm instance, if the cost is accepted. (5) Lazy-loading function modules is measured and only built if the numbers justify it.

**Tech Stack:** Next.js 15 client components, Firebase JS SDK (Firestore with persistent cache), Cloud Functions v2 on Node 24, Firestore rules, vitest (frontend, rules, backend against emulators), pnpm workspace.

**Spec:** The findings in this conversation (2026-12-10). In short: `useMyResponses` reads every answer ever given; `fetchSeasonResponses` makes about 30 queries per season; 23 call sites each map and sort their own copy of the users list; `lastSeenAt` writes re-broadcast every profile to everybody; `onResponseWrite` cold starts; every function loads every module.

## Global constraints

- Prose follows AGENTS.md: run the `unslop` skill over comments, test names and docs before committing. No em dashes, straight quotes, sentence case.
- No response document still means "no response". Nothing here writes a placeholder response.
- `counts` and `atRisk` stay function-owned.
- Every rules change runs `pnpm test:rules`; every `backend/src` change runs `pnpm test:backend`; every task runs `pnpm typecheck` and `pnpm format:check`. Port 8080 is taken on this machine (see memory `emulator-ports-taken`): run the emulator suites with the alternate-port scratch `firebase.json`.
- Commit from the repo root, or the fallow hook blocks on bogus `@shared` findings. `pnpm fallow:audit` must pass before each commit.
- `main` is PR-only. Branch each PR off an up-to-date `main`, not off `feat/signups-by-answer-time`.
- An old installed PWA keeps running the previous bundle until its service worker updates. Every rules change below has to accept what the previous bundle writes.

## Review focus

1. **An old client rewrites a backfilled response without `seasonId`.** `setResponse` writes the whole document, so the field disappears. Expected: `onResponseWrite` puts it back, and the answer still shows on the season screens. Pinned in Task 3.
2. **The read PR deploys before the backfill or the index build has finished.** Expected: never happens, because Task 6 starts with a gate step that checks both. Answers vanishing from every older game is the failure being prevented.
3. **The backfill fires `onResponseWrite` for every historic response.** Expected: a stamp-only change does no recount, no team rebuild and no watcher push. Pinned in Task 3.
4. **A component rendered outside `AppDataProvider`** (tests, `/` before sign-in). Expected: `useUsers`/`useSeasons` still work by subscribing themselves. Pinned in Task 8.
5. **An old client signs in after `lastSeenAt` has moved.** `upsertUserDoc` in the old bundle still merges `lastSeenAt` into the profile. Expected: the write is accepted (the field stays on the rules allowlist), so sign-in never breaks. Pinned in Task 9.

---

## PR A: responses carry their season (write side)

### Task 1: `seasonId` on the response type and in the rules

**Files:**

- Modify: `shared/types.ts` (`GameResponse`, around line 662)
- Modify: `firestore.rules` (`responseShapeOk`, around line 976)
- Test: `rules/firestore.test.ts` (`describe('responses')`, line 1708)

**Interfaces:**

- Produces: `GameResponse.seasonId?: string`. Optional because documents written before this change, and by old bundles, lack it.

- [ ] **Step 1: Write the failing rules tests** in `describe('responses')`:
    - `it('takes an answer that names its own season')`: `assertSucceeds` on `aResponse(MEMBER, 'member', { seasonId: SEASON })` at `responseDoc(MEMBER)`.
    - `it('refuses an answer filed under another season')`: `assertFails` with `{ seasonId: 'some-other-season' }`.
    - `it('still takes an answer with no season, from an older copy of the app')`: `assertSucceeds` on plain `aResponse(MEMBER, 'member')`.
    - `it('refuses a season admin filing an answer under another season')`: `assertFails` as `SEASON_ADMIN` on `responseDoc(EXTRA)` with `{ seasonId: 'some-other-season' }`.
- [ ] **Step 2:** Run `pnpm test:rules -t responses`. Expected: the first and fourth fail (key not on the allowlist, so the first is refused; the fourth is refused for the same reason, so check that it still fails for the right reason after Step 3).
- [ ] **Step 3:** In `responseShapeOk`, add `'seasonId'` to `hasOnly` and `&& request.resource.data.get('seasonId', seasonId) == seasonId`. Add `seasonId?: string` to `GameResponse` with a doc comment saying what reads it (the two collection-group queries) and why it is optional.
- [ ] **Step 4:** Run `pnpm test:rules`. Expected: all pass.
- [ ] **Step 5:** Commit: `Let a response name the season it belongs to`.

### Task 2: the app writes `seasonId`

**Files:**

- Modify: `frontend/lib/db/responses.ts` (`setResponse`)
- Test: `frontend/lib/db/responses.test.ts`

**Interfaces:**

- Consumes: `GameResponse.seasonId` (Task 1).
- Produces: every response the current bundle writes carries `seasonId`. `setResponse`'s signature does not change.

- [ ] **Step 1: Write the failing test** `describe('setResponse')` → `it('files the answer under its season')`. Mock `setDoc` and `getDoc` (already mocked at the top of the file), call `setResponse('s1', 'g1', 'u1', 'in', 'member', existingResponse)`, and assert `expect(mockSetDoc.mock.calls[0][1]).toMatchObject({ seasonId: 's1' })`.
- [ ] **Step 2:** Run `pnpm --filter frontend test responses.test`. Expected: FAIL.
- [ ] **Step 3:** Add `seasonId` to the object `setResponse` writes.
- [ ] **Step 4:** Run the test again. Expected: PASS.
- [ ] **Step 5:** Commit: `Write the season onto every answer`.

### Task 3: `onResponseWrite` restores a missing `seasonId` and ignores its own stamp

**Files:**

- Modify: `shared/game.ts` (next to `getAvailabilityChange`)
- Test: `shared/game.test.ts`
- Modify: `backend/src/onResponseWrite.ts`
- Test: `backend/tests/onResponseWrite.test.ts`

**Interfaces:**

- Produces: `isSeasonStampOnly(before: GameResponse | undefined, after: GameResponse | undefined): boolean` in `shared/game.ts`. True only when both exist, `before.seasonId` is absent, `after.seasonId` is present, and every other key is deep-equal.

- [ ] **Step 1: Write the failing shared tests** in a new `describe('isSeasonStampOnly')`:
    - true for `(r, { ...r, seasonId: 's' })`
    - false when `status` also changed
    - false for a first answer (`before` undefined) and for a delete (`after` undefined)
    - false when `seasonId` was already there on both sides
- [ ] **Step 2:** Run `pnpm test -t isSeasonStampOnly`. Expected: FAIL (not exported).
- [ ] **Step 3:** Implement `isSeasonStampOnly` (compare the two objects with `seasonId` taken off `after`).
- [ ] **Step 4:** Run `pnpm test`. Expected: PASS.
- [ ] **Step 5: Write the failing backend tests**, using the file's existing `responseEvent(before, after)` helper:
    - `it('puts the season back on an answer written without one')`: write a response doc with no `seasonId`, run `responseEvent(undefined, thatResponse)`, and expect the stored doc's `seasonId` to equal `SEASON_ID`.
    - `it('does nothing else when the only change is the season being stamped on')`: run `responseEvent(r, { ...r, seasonId: SEASON_ID })`, then expect the game's `teamsGeneration` unchanged, no rebuild task queued, and no push sent (use the same spies the watcher tests use).
- [ ] **Step 6:** Run `pnpm test:backend -t onResponseWrite`. Expected: both FAIL.
- [ ] **Step 7:** In `onResponseWrite`, return before `getSeason` when `isSeasonStampOnly(before, after)`. After the recount and notify, when `after` exists and lacks `seasonId`, `update` the response doc with `{ seasonId }`. Do it after the notify, so the trigger it causes sees a stamp-only change. Comment why the trigger writes back to its own document here, since `types.ts` says confirmation avoids exactly that.
- [ ] **Step 8:** Run `pnpm test:backend`. Expected: PASS.
- [ ] **Step 9:** Commit: `Restore a response's season when an older app drops it`.

### Task 4: seeder and indexes

**Files:**

- Modify: `backend/scripts/seed/write.ts` (line 1341)
- Modify: `firestore.indexes.json`
- Test: `rules/indexes.test.ts`

**Interfaces:**

- Produces: a composite `COLLECTION_GROUP` index on `responses (uid ASC, seasonId ASC)`, and a `fieldOverrides` entry for `responses.seasonId` with `ASCENDING` at both `COLLECTION` and `COLLECTION_GROUP` scope. Tasks 6 and 7 query on these.

- [ ] **Step 1: Write the failing index tests:**
    - Add to `COMPOSITE_QUERIES`: `{ where: 'useMyResponses.ts: my answers in one season', collectionGroup: 'responses', queryScope: 'COLLECTION_GROUP', fields: [uid ASC, seasonId ASC] }`.
    - A new `describe("the collection-group read of one season's answers")` asserting the `seasonId` override exists with a `COLLECTION_GROUP` `ASCENDING` entry, mirroring the existing `uid` block.
- [ ] **Step 2:** Run `pnpm test:rules -t index`. Expected: FAIL.
- [ ] **Step 3:** Add the index and the override to `firestore.indexes.json`. In the seeder, spread `seasonId: entry.season.id` into each response it writes.
- [ ] **Step 4:** Run `pnpm test:rules` and `pnpm --filter backend typecheck:scripts`. Expected: PASS.
- [ ] **Step 5:** Commit: `Index answers by season, and seed them that way`.

### Task 5: `backfill-response-season`

**Files:**

- Create: `backend/scripts/backfillResponseSeason.ts`
- Modify: `backend/package.json` (scripts, next to `backfill-kickoff-millis`)
- Test: `backend/tests/backfills.test.ts`

**Interfaces:**

- Consumes: `runScript`, `applyUpdates`, `ScriptContext` from `backend/scripts/lib/script.ts`.
- Produces: `main(context: ScriptContext): Promise<void>`. It reads `collectionGroup('responses')`, takes the season id from `ref.parent.parent.parent.parent.id`, and updates every doc whose `seasonId` is missing or different. It prints `Nothing to do.` or `Dry run, nothing written.` exactly as `backfillKickoffMillis` does.

- [ ] **Step 1: Write the failing tests**, in `describe('backfill-response-season')`: fills a missing season; corrects a wrong one; prints `Nothing to do.` when all agree; writes nothing on a dry run.
- [ ] **Step 2:** Run `pnpm test:backend -t backfill-response-season`. Expected: FAIL.
- [ ] **Step 3:** Implement, modelled on `backfillKickoffMillis.ts`, header comment included. Register `"backfill-response-season"` in `backend/package.json`.
- [ ] **Step 4:** Run `pnpm test:backend`. Expected: PASS.
- [ ] **Step 5:** Commit: `Add a backfill for the season on old answers`.
- [ ] **Step 6:** Open PR A. After it merges and CI's `deploy-backend` is green, run `pnpm --filter backend backfill-response-season --dry-run`, then the real run, and confirm in the console that both new indexes show **Enabled**.

## PR B: read answers by season

### Task 6: `useMyResponses` reads one season

**Files:**

- Modify: `frontend/hooks/useMyResponses.ts`
- Modify: `frontend/components/SeasonProvider.tsx:100`
- Test: `frontend/hooks/useMyResponses.test.tsx` (create; mock `firebase/firestore` the way `responses.test.ts` does)

**Interfaces:**

- Produces: `useMyResponses(seasonId: string | null)`, with the same return shape as before.

- [ ] **Step 0 (gate):** Confirm that PR A is deployed, that the backfill has run for real, and that both indexes are Enabled. Run `pnpm --filter backend backfill-response-season --dry-run` again right before merging PR B. It must report 0 missing and 0 wrong. If it does not, run it for real first, which closes any leak path, including a transient error in the stamp itself. Stop if any of these is not true.
- [ ] **Step 1: Write the failing tests:**
    - `it('asks for my answers in this season only')`: assert that `where` was called with `('uid', '==', uid)` and `('seasonId', '==', 's1')`.
    - `it('asks for nothing without a season')`: with `null`, `onSnapshot` is not called.
    - `it('listens again when the season changes')`.
- [ ] **Step 2:** Run `pnpm --filter frontend test useMyResponses`. Expected: FAIL.
- [ ] **Step 3:** Add the `seasonId` parameter and filter, add it to the deps, and pass `seasonId` from `SeasonProvider`. Update the JSDoc to say why it is scoped: the old listener downloaded a player's whole history on every reopen.
- [ ] **Step 4:** Run the frontend suite. Expected: PASS.
- [ ] **Step 5:** Commit: `Listen to my answers for this season only`.

### Task 7: `fetchSeasonResponses` is one query

**Files:**

- Modify: `frontend/lib/db/responses.ts` (`fetchSeasonResponses`, `AT_A_TIME`)
- Modify: `frontend/hooks/useSeasonResponses.ts`
- Test: `frontend/lib/db/responses.test.ts`, `frontend/hooks/useSeasonResponses.test.tsx`

**Interfaces:**

- Produces: `fetchSeasonResponses(seasonId: string, gameIds: string[]): Promise<SeasonResponses>`. One `getDocs(query(collectionGroup(db, 'responses'), where('seasonId', '==', seasonId)))`. Results are grouped by `ref.parent.parent.id`, keyed by doc id, and limited to `gameIds`. Every id in `gameIds` gets an entry, `{}` when nobody answered. The `stillWanted` parameter and the `null` return are removed.

- [ ] **Step 1: Rewrite the tests** in `describe('fetchSeasonResponses')`: keep `keys an answer by the document id`; replace the three pacing tests with `it('reads the season in one query')` (`getDocs` called once), `it('leaves out answers to games it was not asked about')`, and `it('hands back an empty answer list for a game nobody answered')`. In `useSeasonResponses.test.tsx`, drop `calls the read off when the screen goes` and `does not take an abandoned read for a season nobody answered`, and keep `drops a read that lands after the screen has gone`.
- [ ] **Step 2:** Run both files. Expected: the new ones FAIL.
- [ ] **Step 3:** Implement. In the hook, keep the `live` flag for discarding a late result and drop the `() => live` argument. Delete `AT_A_TIME` and shorten the long comment to the new reason: one query, so there is no burst left to pace.
- [ ] **Step 4:** Run the frontend suite and `pnpm fallow:audit`. Expected: PASS, with no dead exports left behind.
- [ ] **Step 5:** Run `pnpm test:e2e --project=mobile` (check port 3000 is free first). Expected: green, `respond.spec` included.
- [ ] **Step 6:** Commit: `Read a season's answers in one query`. Open PR B.

## PR C: one users and seasons listener for the app

### Task 8: `AppDataProvider`

**Files:**

- Create: `frontend/components/AppDataProvider.tsx`
- Modify: `frontend/hooks/useData.ts` (`useSeasons`, `useUsers`)
- Modify: `frontend/app/(app)/layout.tsx` (wrap inside `SeasonScopeProvider`)
- Test: `frontend/components/AppDataProvider.test.tsx` (create); `frontend/hooks/useUsersByUid.test.tsx` must stay green unchanged.

**Interfaces:**

- Produces:
    - `AppDataProvider({ children }: { children: ReactNode })`. It subscribes once to `subscribeToUsers` and once to `subscribeToSeasons`, and builds `usersByUid` once.
    - `AppDataContext: Context<{ users; usersByUid; usersLoading; usersError; seasons; seasonsLoading; seasonsError } | null>`, default `null`.
    - `useUsers()` and `useSeasons()` keep their return shapes. Inside the provider they read the context and pass `null` as `subscribe` to their own `useFirestoreSubscription`. Outside it they subscribe as they do today. `useUsersByUid` returns the provider's map when there is one.

- [ ] **Step 1: Write the failing tests:**
    - `it('opens one users listener however many screens read it')`: render three `useUsersByUid` consumers under the provider, and assert `subscribeToUsers` was called once.
    - `it('hands every reader the same map')`: identity equality across the consumers.
    - `it('still works outside the provider')`: one consumer, no provider, and `subscribeToUsers` called once.
    - The same one-listener test for `useSeasons`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Hooks cannot be conditional, so always call `useFirestoreSubscription` and pass `subscribe = shared ? null : …`. Add the provider in `(app)/layout.tsx` inside the signed-in branch.
- [ ] **Step 4:** Run the frontend suite, `pnpm typecheck` and `pnpm fallow:audit`. Expected: PASS.
- [ ] **Step 5:** Commit: `Share one users and seasons listener across the app`. Open PR C.

## PR D: visits leave the public profile

### Task 9: `presence/{uid}`

**Files:**

- Modify: `firestore.rules` (new top-level `match /presence/{uid}`; `lastSeenAt` **stays** on the `userShapeOk` allowlist)
- Test: `rules/firestore.test.ts` (new `describe('presence')`; the existing `lastSeenAt` cases at lines 396-403 stay)
- Modify: `shared/types.ts` (`AppUser.lastSeenAt` becomes optional and deprecated; add `Presence { uid: string; lastSeenAt: string }`)
- Modify: `frontend/lib/db/paths.ts` (`presenceDoc(uid)`, `presenceCol()`), `frontend/lib/db/users.ts` (`recordVisit` writes presence; add `subscribeToPresence`)
- Modify: `frontend/lib/auth.tsx:102` (`upsertUserDoc` stops writing `lastSeenAt` on the profile and writes the presence doc when visible)
- Modify: `frontend/app/(app)/admin/activity/page.tsx` (join users with presence by uid)
- Modify: `backend/src/setAppAdmin.ts:78` (stop writing `lastSeenAt`) and `backend/tests/setAppAdmin.test.ts:89-102`
- Modify: `backend/scripts/seed/write.ts:1194` (write presence docs)
- Create: `backend/scripts/backfillPresence.ts`, with a test in `backend/tests/backfills.test.ts`
- Modify: `docs/notifications.md:25`

**Interfaces:**

- Produces:
    - Rule: `allow read: if isSelf(uid) || isAppAdmin();` and `allow create, update: if isSelf(uid) && keys().hasOnly(['uid', 'lastSeenAt']) && uid field == uid && lastSeenAt is string && size <= 40`.
    - `recordVisit(uid: string, at: string): Promise<void>` with an unchanged signature, now doing `setDoc(presenceDoc(uid), { uid, lastSeenAt: at })`.
    - `subscribeToPresence(onChange: (byUid: Map<string, string>) => void, onError): Unsubscribe`, used only by the activity page.
    - Backfill `main`: for each user with `lastSeenAt`, write `presence/{uid}` unless one already holds a later stamp, then delete the field from the profile.

- [ ] **Step 1: Write the failing rules tests:** a player writes their own presence; they cannot write anybody else's; another player cannot read it; an app admin can list the collection; an extra key is refused; `it('still takes a visit stamped on the profile by an older copy of the app')` keeps the old `updateDoc(users/MEMBER, { lastSeenAt })` passing.
- [ ] **Step 2:** Run `pnpm test:rules`. Expected: the new ones FAIL.
- [ ] **Step 3:** Add the rule. Run `pnpm test:rules`. Expected: PASS.
- [ ] **Step 4: Write the failing backend tests:** `setAppAdmin` no longer stamps `lastSeenAt`. Backfill: copies the stamp, keeps a later presence stamp, deletes the profile field, writes nothing on a dry run.
- [ ] **Step 5:** Implement the backend half and the seeder. Run `pnpm test:backend`. Expected: PASS.
- [ ] **Step 6:** Implement the frontend half. Then write `it('sorts people by the visit on their presence, not their profile')` for the activity page bucketing, with `subscribeToPresence` mocked. Run the frontend suite. Expected: PASS.
- [ ] **Step 7:** Update `docs/notifications.md:25` to name `presence/{uid}` as where the stamp lives and who can read it (app admins only, which also stops a profile showing everybody when a person was last on).
- [ ] **Step 8:** Run `pnpm typecheck`, `pnpm fallow:audit` and `pnpm test:e2e --project=mobile`. Expected: green.
- [ ] **Step 9:** Commit: `Keep visit stamps off the profile everybody downloads`. Open PR D. After deploy, run `pnpm --filter backend backfill-presence --dry-run`, then for real.
- [ ] **Step 10 (follow-up, two weeks after deploy):** Remove `lastSeenAt` from `userShapeOk` and from `AppUser`, rerun the backfill to catch fields old bundles re-added, and run `pnpm test:rules`. Its own small PR.

## PR E: function cold starts

### Task 10: one warm `onResponseWrite` (needs your sign-off on cost)

**Files:**

- Modify: `backend/src/onResponseWrite.ts` (trigger options)
- Test: `backend/tests/index.test.ts`

- [ ] **Step 0 (decision):** Look up the standing cost of one minimum instance of this function on the Cloud Run pricing page (europe-west1, the function's memory and CPU). Write the number in the PR description. Go ahead only if Pedro accepts it. Otherwise close this task as declined.
- [ ] **Step 1: Write the failing test:** `it('keeps one answer counter warm')`. Read `__endpoint` for `onResponseWrite` and expect `minInstances` to be `1`. Check the manifest field name in `firebase-functions` 7.4's `ManifestEndpoint` before writing the assertion.
- [ ] **Step 2:** Run `pnpm test:backend -t index`. Expected: FAIL.
- [ ] **Step 3:** Add `minInstances: 1` to the trigger options, with a comment giving the cost and the reason (a cold start delays the headcount somebody is watching).
- [ ] **Step 4:** Run `pnpm test:backend`. Expected: PASS.
- [ ] **Step 5:** Commit: `Keep one answer counter warm`.

### Task 11: measure before lazy-loading modules

No code unless the measurement says so.

- [ ] **Step 1:** Pull 7 days of `onResponseWrite` and `nudgePlayers` logs with the Firebase MCP `functions_get_logs`. Find the cold-start invocations (the first after a gap of 15 minutes or more) and compare their execution time with warm ones.
- [ ] **Step 2:** Decision rule. If cold minus warm is under 1.5 s, or Task 10 shipped, write the numbers into the PR E description and stop. Otherwise write a separate plan. Lazy-loading means conditional `require` in `index.ts` keyed on `FUNCTION_TARGET`, which `backend/tests/index.test.ts` and fallow's reachability analysis both have to keep seeing. That is too much reshaping to plan blind.

---

## Order and gates

PR A → deploy → backfill → indexes Enabled → PR B. PRs C and D are independent of A/B and of each other. PR E is independent and waits on the cost decision.
