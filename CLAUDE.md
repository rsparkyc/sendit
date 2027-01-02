# sendit: notes for Claude

An orbital mission planner played in the browser, with a server-side leaderboard. README.md is the
reference for physics, the editor, CI, hosting and the deploy pipeline; this file holds the working rules.

## How much to ask

Lean toward acting. In this repo the owner would rather Claude do something and be told to stop next time
than stop to ask permission for routine work. Without asking first: commit to a branch, push, open a PR,
queue it with auto-merge, fix CI, and let deploys run. When a behavior turns out to overstep, a rule
against it gets added here; anything not ruled out here is fair game. Still check before deleting data
(the leaderboard table, buckets with content) or touching AWS resources that aren't sendit's.

## Orchestrator and subagents

The main session in this repo is an **orchestrator**: it talks with the owner, plans, writes briefs, merges
and reports. The implementation work (code, tests, builds, investigations) runs in subagents (Opus), each in
its own worktree. The main session reads and checks things itself, but leaves code changes, test runs and
builds to subagents. Don't do code changes in the main checkout either: another session may be using it.

**Briefs.** A subagent knows only its brief. Give it the goal, the branch to start from, the files and docs
to read, what's already ruled out, and how to report. Every brief also says:
- follow this file (commit, PR, leases via `scripts/lease.sh`, no merging unless told to);
- **close out before reporting:** stop every background job you started (watchers, `until`/`sleep` loops,
  dev servers, browsers, `gh ... --watch`), and confirm with `ps` that none is left;
- report what was proven, what wasn't run, commits and PR URL.

**Closing out agents.** A report is not the end of an agent. When its result is in and nothing more is
needed from it:
1. stop it (`TaskStop`) along with any watcher the orchestrator started for it;
2. once its work is merged, remove its worktree (`git worktree remove`, after checking it's clean and its
   commits are on `main`) and delete the branch;
3. only say "nothing is running" after checking: the status bar's agent and shell counts, and
   `ps` for leftover `sleep`/`until` loops, Playwright browsers, `vite`, `cargo` or `node` processes.

**Closing the session.** `/closeout` (`.claude/skills/closeout/SKILL.md`) checks that the session's work is merged, deployed
and cleaned up, and says whether it can be closed.

Another Claude session may be running in this repo at the same time. Leave its processes, worktrees and
branches alone; if they seem stuck, tell the owner instead of killing them.

**Machine load.** Many worktrees each hold `node_modules` and Rust build output, which Spotlight keeps
re-indexing; prune finished worktrees promptly. `~/sendit/.claude/worktrees` and `core/target` should be
excluded from Spotlight (System Settings → Spotlight → Search Privacy).

## Changing code

- **Physics must stay bit-identical.** Replays are checked against golden digests and must match across
  engines (Chromium, WebKit, Firefox) and the server. Don't reorder floating-point operations or introduce
  fused multiply-add or fast-math anywhere in `core/src/` (or in `src/physics/`'s Chebyshev evaluation). A deliberate physics or
  mission-version change is a release (README, "Release: …").
- **A release regenerates the leaderboard check plans in the same PR** (`scripts/leaderboard-check-plans.json`,
  README "Re-verification" step 0). The release deploy skips the verdict check, so stale plans only fail on
  the next automatic deploy.
- **Cap display data sent from a worker to the page.** Point counts that scale with integrator steps can
  reach the 4,000-step cap on sandbox plans with many parking-orbit revolutions (hundreds of thousands of
  points); thin or resample to a fixed maximum before posting.
- **American English spelling** in code, UI and docs (center, color, meter, catalog, -ize). Exceptions: data/fixture JSON, proper names and URLs (Guiana Space Centre), external API names (`aria-labelledby`, GitHub `cancelled()`).
- **Desktop only.** Mobile support was dropped (Dec 2026): no phone layouts, tap-target sizes or phone
  viewport checks are required. Keep the UI usable with a mouse and keyboard on desktop browsers.
- **Rust core (`core/`).** The physics engine is the Rust core, built to WASM for the browser and
  natively for the leaderboard Lambda; the TypeScript physics is retired. Gameplay physics stays in the
  browser; the cloud is only for leaderboard validation. Physics changes go in `core/src/` only. With no
  second implementation left, bit-identity is held by frozen references (`core/fixtures/frozen/`,
  `test/fixtures/golden.json`, `src/fixtures/core-check*.json`): never re-record one, not even in a release: a physics
  release adds new files beside them and keeps the old ones checked on their own mission data (docs/mission-format.md). The TypeScript left in `src/physics/` and
  `src/planning/` is evaluation of the core's chunks, body data and planning aids (Lambert, porkchop),
  none of it scored. Whether new code belongs in Rust or TypeScript is decided in
  `docs/rust-and-typescript.md`: follow it, and update it (with reasons) before moving code across the boundary.

## Interface rules

- **Look at `controls.html` first** (`pnpm dev`, then `/controls.html`): it shows every shared control and when to use it. Add a new shared control there (`src/controls/page.ts`).
- **Never make a control, its look or a chart of your own** beside the shared ones: `test/shared-controls.test.ts` fails and
  says what to use instead. If none fits, extend the shared one. `test/shared-controls.json` lists today's exceptions,
  which only shrink: after a cleanup run the test with `SHARED_CONTROLS=lower`. Raising a number or adding a module to its lists fails CI
  until the owner puts the label `ui-exception` on the PR. **Agents never create, add or ask a tool to add that label**, and
  never loosen the rule (`test/helpers/shared-controls.ts`) to get past it: say in the report what does not fit and why.
- **Map first.** If a change can be shown on the map, show it there before adding a control or a number.
- **Settings or View:** a preference for the whole app goes in the Settings window (`settings-ui.ts`); what is drawn for
  this flight and view stays in the View window (`view-ui.ts`).
- **Color belongs to the flight** (orbits, burns, warnings, plot data, how it ends). Menus, windows and buttons are gray.
- **One kind of window:** `layout.addWindow`, with `window.css`'s variables and `ui-` controls, and a button in
  `tools.ts`. Long tails go in a fold (`keptFold`, `panelFold`) that says on its line what is in it. Selecting
  something on the map opens no window.
- **No native `confirm` / `alert` / `prompt`:** ask in a modal with `ask` (`ask-dialog.ts`); `native-dialogs.test.ts` checks.
- **One list of numbers:** what the app shows about the flight comes from the readouts registry (`readouts.ts`).
  A new feature adds readouts there rather than a new panel.
- **One control for a point in time:** `TimeField` (`time-field.ts`), never a text box or a browser date input of its
  own. It shows the app's clock, and showing a time never changes it. A time of day on a clock of its own
  (local solar time) is the same field with precision `clock`.
- **A burn's time is its ignition**, wherever the app shows or takes it (`PlanBurn.start`). The stored `node.t` is the
  burn's center: convert at the display or input edge (`nodeTimeFor`, `parkedIgnition` in `nodes.ts`), never change
  what is stored. The Burns list's countdown is a duration of that list's own (`burn-countdown.ts`), not a `TimeMode`.
- **One control for a length of time:** `DurationField` (`duration-field.ts`), which looks and works the same
  (`part-field.ts` is what they share). A number alone is days; it stops at its limits and says so. (A span of
  years, as in the Flyby chain's search range, is a `NumberField`.)
- **One control for a number with a unit:** `NumberField` (`number-field.ts`), the third of that family: the digit
  picked is the step, and the unit stands in the box, not in the label. In a table or a dense form use its `compact`
  form (the box alone), not another control. The Burns window's Δv rows (`Tuner`) are the exception: they share one step.
- **One dropdown:** a plain `<select>`; `select-list.ts` gives every one the app's own list, so never open or build another.
- **One version each of tabs, rows, notes and tags** (`dom.ts`): tabs are `tabStrip`, a name with its value is `valueRow` /
  `valueRowHtml`, a message is `note` / `noteHtml` with a level (hint, note, warn, error), a tag is `tag`. No classes of
  your own for their look; a class may only place them.
- **One Tisserand chart:** any map of orbits by closest and farthest point is an `OrbitMap` (`pass-map.ts`). Its host says
  what lies on it, what is read out and what a click does. Why it waits goes through `wait()`, which shows it in the
  readout's place.

## Running things locally

- Dev server: `pnpm dev`. Checks: `pnpm typecheck`, `pnpm test`.
- **Run heavy commands under a lease: `scripts/lease.sh`** (Playwright, full unit runs, builds, cargo
  builds and benchmarks). One budget of CPU slots and memory is shared by every worktree and agent on the
  machine; a job waits in FIFO order until its share is free and the tools inside it are capped to it.
  Use a preset: `scripts/lease.sh --preset browser -- pnpm exec playwright test --config e2e/playwright.config.ts e2e/x.e2e.ts`
  (`browser`, `unit`, `build`, `cargo`), or `--cpu N --mem 6G`. `scripts/lease.sh status` shows who holds
  what. Waits can be long (default timeout 1 hour, exit 75), so allow for that in timeouts.
  `scripts/when-idle.sh <cmd>` still works and takes a lease guessed from the command.
- **Per-agent limits.** Local browser runs use 1 worker (the browser preset; `--workers` is clamped to the
  lease) and at most `--repeat-each=3`. Browser leases also take turns on port 4173, the preview server's
  port. Proof that needs many repeats or workers goes to CI, not this machine. Don't work around a lease
  (raising the budget, `SENDIT_LEASE_ALLOW_REPEAT`, running unleased) without the owner's say-so.
- Run only the browser specs you touched locally; the full browser suite runs in GitHub CI. Local
  Playwright runs need `--config e2e/playwright.config.ts`.
- **Chromium on the GPU:** on a Mac the Playwright config draws WebGL on the GPU. In your own scripts call
  `chromium.launch(chromiumLaunch)` (from `e2e/chromium-launch.mjs`), not a bare `launch()`, which draws in
  software on 6 to 8 cores. `SENDIT_SOFTWARE_GL=1` draws in software, as CI does.
- Local browser runs (Playwright or `pnpm build`) need the Rust core built first:
  `sh core/scripts/build-web.sh`. Without it every page fails with "WebAssembly.compile(): expected magic
  word".
- **Debugging a bug the owner reports: check locally first, not through CI.** Reproduce it in a headed
  browser against a local production build (`pnpm build` + `pnpm preview`), mirroring what the owner
  actually did (holding still, real pointer input). Once the fix works there, serve it and give the owner
  the Tailscale link (below) so they can try it by hand, then push and open the PR without waiting on CI.
  Passing e2e tests have claimed fixes the owner could not see; their own check is the proof. Normal
  feature work still goes through CI as usual.
- **Every link given to the owner must open over Tailscale, by IP address** (`tailscale ip -4`), never the
  `ts.net` name and never only `localhost`. Run the server on `127.0.0.1:<port>`, then
  `tailscale serve --bg --tcp=<port> tcp://127.0.0.1:<port>` (`--http` mode answers 404 by IP). Load the IP link
  before sending it. Pick a port that is free in both `lsof` and `tailscale serve status`, leave other entries
  alone, and remove yours when done (`tailscale serve --tcp=<port> off`).
- **Browser tests and CI shards.** `scripts/ci-shards.mjs` plans the shards from recorded times; never edit them by
  hand. Avoid `mode: 'serial'`, which keeps a file in one shard: use a `lock` when tests only must not overlap. No `›`
  in a test title (README, "Browser shards").
- **Tests must not depend on the wall clock.** The leaderboard rate limiter counts in fixed windows of
  real time, so a test that submits twice can straddle a window boundary and flake. Pin the harness clock
  (`makeLeaderboard(..., { now })`, starting at a window boundary) for anything involving rate limits,
  time windows or expiry.

## Git, PRs and deploys

- **Always commit changes.** Commit finished work to a branch, push it and open a PR; don't leave edits
  uncommitted in the working tree.
- `main` is protected: no direct pushes. Every change goes through a PR.
- The one required check is **"CI passed"** (the `gate` job in `.github/workflows/ci.yml`), which
  succeeds only when every CI job did. Don't merge on a red or unfinished run.
- **Merge with a merge commit, never squash or rebase.** Queue PRs with `gh pr merge <n> --merge --auto`;
  they merge once CI passes.
- **`main` reuses a PR's green run of the same tree** instead of testing again. It applies only when the PR's branch was
  up to date with `main`, so update the branch from `main` before merging. The repository variable `CI_REUSE=off` turns it off.
- **A PR that changes nothing the Rust jobs read skips them**, and so does `main` after the merge if they passed on `main` before and
  nothing they read has changed since; otherwise `main` runs them. What they read is traced from `core/` (`node scripts/ci-rust-inputs.mjs <path>...` says whether a file counts); there is no list to edit.
- **Deploys are automatic.** A green CI run on `main` runs `.github/workflows/deploy.yml` (while the
  repository variable `DEPLOY_ENABLED` is `true`). A red `main` deploys nothing, so later merges wait
  behind it. Manual redeploys and rollbacks: Actions → Deploy → Run workflow (README, "Deploy pipeline").
- **The deploy checks the leaderboard template.** `deploy.yml` fails unless `infra/leaderboard.yaml`
  matches the deployed template, so put new Lambda resources in their own stack, or plan a hand deploy.

## Issues

The owner files bugs and feature requests as GitHub issues (`gh issue list`). Check them before starting
work: an issue may already describe the task or a related bug. Reference the issue in the PR (`Fixes #n`
to close it on merge, `Refs #n` for partial work). When work turns up a bug or follow-up that's out of
scope, file it as an issue (`gh issue create`, with the `bug` or `enhancement` label) rather than leaving
it only in a commit message or chat.

## Keeping this file current

When work on the repo turns up something a future session should know (a rule, a gotcha, a workflow),
suggest adding it here.
