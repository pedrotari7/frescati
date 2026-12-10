# Frescati

Mobile-first PWA for running a recurring football group. A **season** defines a repeating slot (e.g. every Tuesday 19:00 at Frescati IP) and a date range; **games** are generated from it; players report **In / Out** for each game.

## UI Changes

- Mobile is the primary target. Design for a phone first, then make sure it still works on desktop.
- All UI changes must be responsive. Always consider both mobile and desktop layouts across multiple screen dimensions.
- The app is permanently dark. Colours come from the StyleX tokens in `frontend/app/tokens.stylex.ts`, `colors` for the palette and `tint` for it at less than full strength. Never hardcode hex values in components. `docs/stylex.md` covers the rest of the styling setup.
- **The back chevron goes back; `backHref` is only where it goes when there is no back.** A screen declares its parent, and `AppHistory`, a trail of the paths this document has walked, above the season route in `(app)/layout.tsx`, decides which of the two the chevron means. Up is the right answer only for an arrival with nothing behind it: a notification tap, a pasted link, the first screen of the installed app. It is the wrong answer for a screen reached from one of the several places that lead to it, which is why a player's profile opened off a game's roster used to land you back on the season page. The counting is biased on purpose: a push is counted only when `history.length` grew, so a `router.replace` counts as no step at all, and the failure mode is falling back to `backHref` rather than a `router.back()` that walks out of the app.
- **A new screen that sits below a tab needs a `backHref`, on every one of its loading and error branches too.** A tab root, the season home, Club, `/me` in a season, has none, because the tabs are how you leave it. Everything else is somebody's child.
- **The chevron is drawn on desktop as well**, because the tabs lead to four places and none of them is the screen you came from, and an installed desktop window has no browser Back to fall back on. Above `lg` the tabs live in the top bar, so a screen without a `backHref` holds the slot open rather than letting them slide sideways. `e2e/nav.spec.ts` covers both, since a media query is invisible to a jsdom render.

## Running the app

- Do not start a dev server or run the app yourself. If you need to verify behavior, ask the user to check it (the user typically already has it running locally).
- **`pnpm test:e2e` is the exception, and it is the recommended way to check a journey end to end.** It is a test command, not a dev server: Playwright's `webServer` runs `pnpm dev:e2e`: `scripts/e2e-stack.sh`, which starts a production `next build` in the background, compiles the backend, then boots every emulator, seeds a real scenario, waits out whatever is left of that build and serves it with `next start`. The whole thing is torn down on exit. Run it rather than pushing and waiting on CI. Things to know before starting one: **check port 3000 is free first**, because `reuseExistingServer: !CI` means an already-running `dev:seeded` gets silently reused, skipping the fresh seed and pointing the tests at the user's live working data; a clean run **wipes and reseeds the emulators** and rewrites `frontend/public/dev-users.json`; and `--project=mobile` is the quick first pass. Teardown does not always take the Firestore emulator with it, the `java` process can outlive the run still holding 8080, and the next run dies with "Could not start Firestore Emulator, port taken". Check the port before blaming the change you just made.
- **It serves the built app, not `next dev`, and that is load-bearing twice over.** `next dev` compiled each route the first time a test opened it, so the suite stalled in front of every screen it visited and then re-rendered each one through webpack's eval'd modules, about as long compiling as testing. It is also the more honest thing to run: `next.config.js` says out loud that a dev server is a materially different app from the one that ships, and this is the one suite whose job is to check the halves meet. The catch is that a faster app finds races the slow one hid: the kit handover test picked a squad member **by position** out of a list that re-sorts when the profiles subscription lands, and started handing the ball to whoever sorted first. Anything reading a name out of a list and then clicking it has to click **that person**, not that row.
- **The spec files run in parallel and the two viewports do not.** `workers: 8` with `fullyParallel: false` gives each file a worker and keeps the tests inside it in order, which is what they expect, they hand state to each other on purpose. The files themselves are disjoint (responses on the next game, the kit register, the scoreline and vote on a played one, the dues of two seasons, one season's receipts, one season of its own, copied from a reserved archived source season, which shows as a card on every season home while its draft exists, and two that write nothing at all: the admin calendar and the way back out of a screen), so they can overlap. The viewports cannot: they run the _same_ specs against the _same_ seeded database, so `desktop` declares `dependencies: ['mobile']`. Two consequences: asking for `--project=desktop` runs mobile first, and a red mobile leaves desktop reported as never run. The same goes for a spec filter: `playwright test signup.spec` still runs all of mobile, because a dependency project ignores it, so add `--project=mobile` to run one file. CI does not have the problem. `e2e.yml` gives each viewport a job, a stack and a database of its own and runs them at once with `--no-deps`, and a last job keeps the `e2e / e2e` name branch protection waits for.
- **The suite is three shared files and a spec per journey.** `e2e/fixtures.ts` is who you are: the seeded cast read off `dev-users.json` and the switcher that signs you in as one of them; `e2e/locators.ts` is what a screen is made of, the selectors and URL patterns more than one spec has to agree about; `e2e/helpers.ts` is how you get from one screen to the next. Anything used by exactly one spec stays in that spec. The point of the split is that each of those locators has already been got wrong once, a duplicated one is a fix that lands in a single copy and leaves the other two stale.
- `pnpm dev:seeded` is the whole local stack in one command (emulators + seed + dev server); `pnpm dev:live` is the same against the real project. Both set `NEXT_PUBLIC_USE_EMULATORS` themselves, so `frontend/.env.local` should be left alone.
- Local data comes from `pnpm seed`, which fills the running emulators from a scenario in `backend/scripts/seed/scenarios.ts`. Nothing is mocked: real rules, real triggers. Adding a case worth looking at means adding a season or a `pins` entry there, not writing Firestore by hand.
- The seeder derives everything it can from `shared/` (`tallyResponses`, `pickTeams`, `getStandings`, `getRatingChanges`) so seeded data is exactly what the functions would have produced. Only scorelines are invented. Keep it that way, a hand-written rating column disagrees with the first replay.
- Seeded seasons carry a per-run id suffix. Deleting a season fires a cascade that can still be running a minute later, and stable ids meant it deleted the next seed's data.
- `NEXT_PUBLIC_USE_EMULATORS=1` also turns on the dev user switcher (`DevUserSwitcher`), which signs in as any seeded player without Google.

## Local environment gotchas

- The shell exports an `npm_config_registry` pointing at Spotify's artifactory, which overrides `.npmrc`. Prefix installs with `npm_config_registry=https://registry.npmjs.org/`.
- `firebase-tools` needs **JDK 21+** and the default `java` here is 17. `scripts/emulators.sh` finds a newer one, and every emulator script goes through it, so no `JAVA_HOME` prefix is needed. A raw `firebase emulators:*` still does.
- `pnpm seed` **transpiles rather than typechecks** (`ts-node --transpile-only`), because it sits in front of every `dev:seeded` and every e2e run and `backend/tsconfig.json` excludes `scripts/` from the build. `pnpm --filter backend typecheck:scripts` is where `backend/scripts` gets checked, once, in the backend CI job, the other scripts there still run through a checking `ts-node`, since nobody is waiting on a backfill.
- `pnpm test` runs the pure `shared/` suites **and nothing else**. Green there says nothing about the frontend, the rules or the functions. `pnpm test:all` runs all four; it needs ports 8080/9099, so stop `dev:seeded` first. It does **not** include `pnpm test:e2e`, which is deliberately separate because it starts and stops its own stack, see "Running the app". `pnpm test:rules` after **any** change to `firestore.rules` or `storage.rules`, it runs both rulesets against the Firestore and Storage emulators together, which is what the receipts' cross-service rule needs. `pnpm test:backend` after any change under `backend/src`.
- **No suite above checks a type, so `pnpm typecheck` is its own step.** Vitest and `ts-node` both transpile, eslint here has no `parserOptions.project`, and `next build` checks the app while leaving the test files out, so a green `pnpm test:all` says nothing about whether the repo compiles. Three configs, because each covers what the other two exclude: `pnpm typecheck:root` reads `shared/`'s test files, `e2e/` and `rules/`, which are in no package and were checked nowhere at all until they had a config of their own; the frontend's reads all of `frontend/`, test files included; the backend's adds `backend/scripts`. The pre-commit hook runs whichever the staged files touch. `docs/testing.md` has the table.

## Architecture

- **pnpm workspace**, one lockfile at the root. Packages: `frontend`, `backend`. `shared/` is a plain TS directory (no `package.json`) compiled into both, imported as `@shared/*` in the frontend and `../../shared/*` in the backend.
- **Frontend**: Next.js 15 App Router on Vercel. Reads and writes Firestore **directly** from the client; security rules are the authorization layer. Realtime everywhere via `onSnapshot`. The one thing that is not a document is a season's receipts, which are files in Cloud Storage read and written the same way, directly, with `storage.rules` as their authorization layer.
- **Backend**: Firebase Cloud Functions v2 (`nodejs24`, `europe-west1`). Only privileged work lives here: response counters, push notifications, scheduled reminders, admin claims. There is **no API layer**; do not add one without a reason. The single route handler, `app/api/csp-report`, is not one: it logs a browser's CSP violation report and answers 204, reading and authorizing nothing.
- **Auth**: Google popup only. `admin` is a Firebase custom claim (global app admin). Per-season admins are `adminUids` on the season doc.
- **Anyone signed in can read everything**: there is no allowlist and no approval step, deliberately, because extras have to be able to find a game and put their hand up. Don't "fix" it without reading "Who can see the group" in the README first; the trade-offs are written down there. Two things are held back regardless: email addresses (Firebase Auth only) and push tokens (private to their owner).
- **App Check** attests requests come from the real app rather than a script holding the same public config. Every route into Firebase goes through `frontend/lib/firebaseClient.ts`, which starts it lazily, that is why `app` is not exported and `getFirebaseApp()` is, so nothing can reach a service without it.

## Data model

```
users/{uid}                                  profile + notificationPrefs + client + rating (function-owned)
users/{uid}/pushTokens/{token}               FCM registration tokens, private to their owner
users/{uid}/private/payment                  an admin's Swish number, readable by its owner and app admins
presence/{uid}                               lastSeenAt, when they last opened the app. Readable by its owner and app admins
seasons/{seasonId}                           slot, venue, minPlayers, balance, fees, memberUids[], adminUids[]
seasons/{seasonId}/signups/{uid}                status: 'yes'|'no'. Who is joining a season still signing up (`draft`)
seasons/{seasonId}/kit/{itemId}              a ball, the vests: name, kind, holderUid
seasons/{seasonId}/dues/{dueId}              one charge: uid, kind, amount, status. Id is derived
seasons/{seasonId}/debtors/{uid}             owes this season money (function-owned). Existence is the test
seasons/{seasonId}/expenses/{expenseId}      what the extras' money bought
seasons/{seasonId}/receipts/{receiptId}      the season's paperwork: name, contentType, size. The file is in Cloud Storage
seasons/{seasonId}/games/{gameId}            kickoff, status, counts (function-owned), atRisk
seasons/{seasonId}/games/{gameId}/responses/{uid}   status: 'in'|'out', role: 'member'|'extra', absent?
seasons/{seasonId}/games/{gameId}/watchers/{uid}    following this game, private to its owner
seasons/{seasonId}/games/{gameId}/watcherPings/{uid} how often this player's answer has notified watchers (function-owned)
seasons/{seasonId}/games/{gameId}/tournament/teams  generated lineup (function-owned)
seasons/{seasonId}/games/{gameId}/tournament/result confirmed table + rating deltas (function-owned)
seasons/{seasonId}/games/{gameId}/tournament/motm   counted man-of-the-match vote (function-owned)
seasons/{seasonId}/games/{gameId}/motmVotes/{uid}   one vote, private to its owner
seasons/{seasonId}/games/{gameId}/matches/{order}   one scoreline; doc id is the fixture order
ratingLedger/{gameId}                        one entry per rated game (function-owned)
```

**No response document at all means "no response"**, that is a real third state, not a default. Never write a placeholder response doc.

`counts` and `atRisk` on the game doc are written **only** by the `onResponseWrite` Cloud Function. Security rules reject client writes to them. Don't compute them on the client.

## Feature docs

Each of these is deep and specific to one part of the app, deliberately kept out of this file. Read the one that covers whatever the task touches; don't load them all by default.

- `docs/teams.md` — how squads are built and resized (`MAX_SIDE`, `pickTeams`), and the two hand edits an admin has (`setPlayerTeam`, `setTeamLetter`, reshuffling).
- `docs/ratings.md` — the Elo formula (`shared/rating.ts`), what a replay is and when one is needed, why everybody starts at 50, and what the ledger stores per entry.
- `docs/scoring-and-motm.md` — entering a scoreline, confirming a result and what that locks, the man-of-the-match vote.
- `docs/no-show.md` — the `absent` flag: what it means, who can set it, where it shows.
- `docs/answering-for-somebody.md` — a season admin recording somebody else's answer: when it is offered and when the no-show mark takes over, why the player is the one person nobody tells.
- `docs/season-signup.md`, starting a season. Copying an old one, the `draft` sign-up phase and its answers, quiet seasons, the reminders, and `confirmSeason`, which turns the yeses into the squad, the dues and the kit.
- `docs/kit.md` — the kit register (`seasons/{id}/kit`): coverage, handovers, who can edit what.
- `docs/finances.md` — the season's books (`seasons/{id}/dues`, `seasons/{id}/expenses`, `seasons/{id}/receipts`): the fees on the season, why a charge is a stored document, the sweep that raises the missing ones and the confirmation that raises an extra's without asking and tells them, paying by Swish, who each pot is paid to and how an admin's saved number reaches the season, the lock an unpaid charge puts on signing up for another game, chasing the people it caught, and the receipts a player claims their friskvardsbidrag with, which are the one thing here that is a file in Cloud Storage rather than a document.
- `docs/season-recap.md`, the end-of-season story: when a season counts as over and who decides, the takeover of the season home, what each award measures and the floors on the banter ones, the `recapReady` notification, the debug preview and the backfill for older seasons.
- `docs/matchday.md`, game day around the football: the programme's odds, form, rivalry and storylines and their floors, the full-time card and its highlights, how the card takes over the season home and gives way to the live game and the recap, the per-device seen mark, and sharing the card as an image.
- `docs/notifications.md` — push/email: reach, per-kind preferences, routing a tap to an open window, the `/debug` send paths.
- `docs/error-reporting.md` — the Sentry wiring: what gets reported and from where, the scheduled-sweep monitors, `/debug`'s self-tests.
- `docs/members-vs-extras.md` — member vs extra, and what an extra's In actually does before an admin confirms it.
- `docs/testing.md` — the test suites: which command runs which, how StyleX gets compiled for a unit test, what moving off jest cost and what it bought, and the benchmark behind that claim.
- `docs/stylex.md` — the styling: where the tokens and shared styles live, what the port off Tailwind cost and bought, which compiler builds the styles and why the unit tests use a different one, and the handful of things StyleX will not express.
- `docs/fallow.md` — the static analysis that gates commits, over the whole repo rather than the diff: what fails and what only tells you, what it took to get the gate green and what holds it there, why CRAP is off even after the move to Istanbul coverage, the three dependencies fallow is wrong about, and why it is `pnpm fallow` rather than `pnpm exec fallow`.

## Conventions

- **Run the `unslop` skill over any prose you write here, before you commit it.** That covers every kind of free text in the app: UI copy, notification and email wording, error messages, JSDoc, inline comments, test names. The house style is plain, specific and opinionated, and the one tell it keeps drifting back towards is the em dash. That mark gets used for apposition, causation, contrast and afterthought all at once, so it says nothing about which of them is meant. Use a full stop or a comma and let the sentence carry the join. Straight quotes and `&apos;`, never curly. Sentence case in headings, no decorative emoji, and no bold label that only restates the line after it.
- Arrow-function components with a `default export` at the bottom. Props typed inline in the destructuring position, no `React.FC`, no separate `Props` interface unless it's genuinely shared.
- `import type` is enforced by eslint (`@typescript-eslint/consistent-type-imports`).
- **Styling is StyleX**, not classes. A component declares a `stylex.create` above itself and spreads `stylex.props(...)` onto the element; a conditional style is another argument to that call, `cond && styles.x`, so there is no `classNames`, clsx or cva. Anything two components need is an export in `frontend/lib/styles.ts`, and a component that takes styling from its caller takes an `sx` prop typed `StyleXStyles`. Media queries nest inside a property rather than wrapping a block, and every hover in the app sits inside `bp.hover`. A jsdom test cannot read a colour off a hashed class, so it compares compiled class lists with `stylesOf` and `stylesFor` from `frontend/test/stylex.ts`. Read `docs/stylex.md` before changing the build, the vitest config or anything in `globals.css`.
- Prettier: tabs, width 4, printWidth 120, single quotes (including JSX), `arrowParens: avoid`. YAML is the one exception, two spaces, because YAML cannot use tabs. `pnpm format` writes; the checking form is split per component like lint and typecheck, `pnpm format:shared` and `format:check` in each package, with `pnpm format:check` covering the whole repo including everything in no package. No eslint rule reports formatting, so this is its own step for the same reason `pnpm typecheck` is; `docs/testing.md` has the why and the two gotchas.
- Pure domain logic (dates, game state, sorting) belongs in `shared/` with unit tests, not in components.

## The fallow gate

fallow is the static analysis that gates commits here. `docs/fallow.md` is the long version: what is configured and why, what to do when the gate blocks you, and what has been deliberately turned off.

A commit or a push runs `fallow` over the **whole repo**, from three places that all agree: `.husky/pre-commit` for a human, `scripts/bin/fallow-gate` as a `PreToolUse` hook for Claude Code, and the `fallow` job on every pull request.

Whole repo, not the diff. `fallow audit` is the changed-file command and is what these ran first; a finding does not get to wait out of the way in a file nobody has edited this week.

What fails: an export nothing imports, a file nothing reaches, a dependency nothing needs, an import cycle, an unresolved import, a function over cyclomatic 20 or cognitive 15, and any duplication at all, against a threshold of 0.01. Large functions and styling drift are reported and do not fail. CRAP is off; `docs/fallow.md` says why.

**The gate passes, with nothing suppressed.** Dead code is at zero and holding, duplication is at zero, no function is over either complexity ceiling, and `pnpm fallow suppressions` finds no markers in the repo at all.

That is a state to hold rather than a box ticked. The scope is the whole repo, so the next dead export or clone group blocks the commit that introduces it, and it can just as easily block a commit of yours over something you did not write. When it blocks, the finding is the answer: delete the dead thing, or, if it is live and fallow cannot see the edge, say so in the config or in a `// fallow-ignore-next-line <rule>` comment with a reason. Reach for the suppression second, and never for a finding you have not checked. The five that used to be there each named a piece of work, and all five went by doing it rather than by moving a threshold.

## Running fallow

Use `scripts/bin/fallow`, or `pnpm fallow`, rather than `pnpm exec fallow`. The launcher in `node_modules/.bin` refuses to start when the active node's architecture does not match the installed binary, which is the normal case on this machine unless `nvm use` has run. The script goes straight to the binary.

```
pnpm fallow                       every analysis, whole repo
pnpm fallow:audit                 what the gate runs
pnpm fallow dead-code             unused files, exports, dependencies, cycles
pnpm fallow health --targets      complexity, and what to refactor first
pnpm fallow dupes                 clone groups
pnpm fallow fix --dry-run         what auto-fix would remove
```

`fallow fix` removes an export keyword or a dependency line, nothing else, and it will happily remove a dependency that is used through something other than an import. Three in this repo are exactly that and are listed in `ignoreDependencies`; read that list before trusting a `fix` run.

<!-- fallow:setup-hooks:start -->

## Fallow local gate

Before any `git commit` or `git push`, run `fallow audit --format json --quiet --explain --gate-marker agent`. If the verdict is `fail`, fix the reported findings before retrying. Treat JSON runtime errors like `{ "error": true, ... }` as non-blocking.

Audit defaults to `gate=new-only`: only findings introduced by the current changeset affect the verdict. Inherited findings on touched files are reported under `attribution` and annotated with `introduced: false`, but do not block the commit. Set `[audit] gate = "all"` in `fallow.toml` to gate every finding in changed files.

For non-skill agents, treat the task map below as the local onboarding source: run the listed fallow command before destructive edits, before commits, and before pull request handoff.

## Fallow task map

| When the agent is about to... | Run |
| --- | --- |
| delete an "unused" export or file | `fallow dead-code --trace <file>:<export>` |
| prove a TypeScript symbol's exact consumers before refactoring | `fallow dead-code --type-aware --symbol-impact <file>:<export-or-class.method>` |
| find how one module reaches another | `fallow trace --path <from> <to>` (Reports `reachable: false` instead of failing when no import path exists; type-only hops are reported, not skipped.) |
| delete an "unused" dependency | `fallow dead-code --trace-dependency <name>` |
| commit or open a PR | `fallow audit --base <ref>` |
| read a diff before approving it | `fallow review --base <ref> --brief` (orientation, never gates: deterministic and always exit 0, unlike the audit row) |
| prioritize refactoring | `fallow health --hotspots --targets` |
| ask who owns code | `fallow health --ownership` |
| check untested-but-reachable code | `fallow health --coverage-gaps` |
| consolidate duplication | `fallow dupes --trace dup:<fingerprint>` |
| find feature flags | `fallow flags` |
| check which architecture rules apply to a file before changing it | `fallow guard <files>` |
| surface security candidates | `fallow security` |
| understand a finding | `fallow explain <issue-type>` |
| scope a monorepo | `--workspace <glob> / --changed-workspaces <ref>` (global flags, prefix any command) |

<!-- fallow:setup-hooks:end -->

The block above is generated by `fallow hooks install` and refreshes on upgrade, so it is left as written. Two lines in it are wrong for this repo: the gate is `all`, not `new-only`, and it is set in `.fallowrc.jsonc`, not `fallow.toml`.
