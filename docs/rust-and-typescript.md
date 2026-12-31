# Rust or TypeScript: where code belongs

sendit has two languages. The Rust core (`core/`) is the physics and mission engine: compiled to
WebAssembly for the browser's workers and natively for the leaderboard's verifier Lambda. Everything
else is TypeScript. This document is where the boundary between them is decided. Read it before
adding code that computes anything physical, scored or rule-like.

## The one-minute check

Ask in order; the first "yes" decides.

1. **Does it produce, or feed, a number that is scored or verified?** (trajectory, events, objectives,
   score, the leaderboard verdict) → **Rust core.** Nothing in TypeScript may compute a number that
   feeds a score.
2. **Does the core already compute it?** → **Call the core.** No TypeScript copy, not even for display
   or a preview.
3. **Is it a rule the editor must show instantly** (synchronously, before the wasm has loaded, on a
   half-edited plan)? → **TypeScript mirror, pinned by a parity test against the core.** The core stays
   the authority.
4. **Is it a guess, a search, display geometry, UI, networking or storage?** → **TypeScript.**

Mission data is the one exception in the other direction: it is defined in TypeScript and generated
into the core (below).

## 1. The core is the single authority for anything scored or verified

**Rule.** Integration, gravity, ephemerides, body orientation, launch state, the ascent, events, the
replay, objectives, scoring and the leaderboard verdict live in `core/src/` and nowhere else.

**Why.** Replays must be bit-identical in Chromium, WebKit, Firefox and on the server. One
implementation, compiled to wasm and native, with guards against fused multiply-add and
reassociation, is the only practical way to hold that. Two implementations of the same number will
eventually disagree, and then a player is scored on something other than what they saw.

**Where.** `core/src/` (ephemeris: `nbody.rs`, `chunk.rs`, `cheb.rs`; `gravity.rs`, `dop853.rs`,
`spacecraft.rs`, `orientation.rs`; mission layer in `core/src/mission/`: `launch.rs`, `ascent.rs`,
`events.rs`, `replay.rs`, `objectives.rs`, `plan.rs`, `verify.rs`). The browser reaches it through
`src/app/core-engine.ts`; the verifier Lambda is `core/src/bin/lambda.rs`.

**Enforced by** (`.github/workflows/ci.yml`, job `rust`, and `core/scripts/`):
- clippy's ban on libm transcendentals and `mul_add` (`core/clippy.toml`, run with
  `-D clippy::disallowed_methods`);
- `core/scripts/check-no-fma.sh` (no fused instructions in the generated code);
- `core/scripts/check-wasm-imports.sh` (the wasm modules import only the expected set);
- `core/scripts/test.sh`: native and wasm (scalar and SIMD) parity against the frozen fixtures
  (`core/fixtures/frozen/`), and the frozen TypeScript results (`core/ts/*.vec.ts`), including the
  verifier's frozen answers (`core/ts/lambda-parity.vec.ts`);
- the `engines` jobs: `check.html` flies in the core in Chromium, Firefox and WebKit and compares
  with the golden digests (`test/fixtures/golden.json`).

Never re-record a frozen reference to make a test pass; that is part of a deliberate physics release
(README, "Release: …").

## 2. No TypeScript copy of what the core computes, even for display

**Rule.** If the core has it, call the core, also for previews, overlays and solver inputs.

**Why.** A second implementation that nothing keeps in step drifts, and the player sees one thing and
is scored on another.

**Applied so far.** The editor's ascent preview calls the core (#45, PR #62). The campaign solver's
launch state comes from the core (#58, PR #65). The sandbox spheres of influence come from the core
(PR #71): the wasm export `sandbox_spheres` (`core/src/wasm.rs`, wrapping
`core/src/mission/sandbox.rs`), read through `sandboxSpheres()` in `src/app/core-ascent.ts` and
pinned by `src/app/sandbox-spheres.test.ts`. The TypeScript copy (`src/app/replay-options.ts`), the
unused `src/mission/direct-planning.ts` with its comparison test, and the TypeScript
`exactLn`/`exactExp` were deleted with it.

What tracking makes of a flown burn's error (#206) is the core's too (`dispersion.rs` `estimate`, flown after
`engine_set_tracking`); the page decides only how fast it works (`src/app/tracking.ts`), which is display and
planning knowledge that no score depends on.

**Enforced by** review and this document; there is no mechanical check. When you find a duplicate,
remove it or file an issue.

## 3. Rules the editor must show instantly: TypeScript mirrors with parity tests

**Rule.** Some rules stay in TypeScript because the editor must report them synchronously: before the
wasm has loaded, and for plans that are half-edited and would not decode. Each is a *mirror*: the
core remains the authority (it decides on replay and on the server), and every mirror must have a
parity test that fails when it drifts from the core.

**Why.** Error messages while typing cannot wait for a worker round trip or a module load. The
server's stand-in verifier keeps leaderboard unit tests fast and runnable without a wasm or native
build.

**The mirrors.**
- Plan validation: `src/mission/plan.ts` (`decodePlan`, `validatePlanIssues`, `LIMITS`), mirrored
  from `core/src/mission/plan.rs`. Parity test: `core/ts/plan-validation.vec.ts` (#56).
- Mission rule conformance: `checkPlanConformance` in `src/mission/objectives.ts`, which drives the
  editor's rule warnings. Parity test: `core/ts/conformance-parity.vec.ts` (against the core's
  `check_plan_conformance`; it also fails if the two sides' lists of rule codes differ or a code has
  no case) (#57, PR #70).
- The stand-in verifier for the leaderboard's unit tests: `server/leaderboard/check-engine.ts`
  (nothing in the Lambda bundle imports it). Parity test: `core/ts/stand-in-verifier.vec.ts`, which
  compares whole replies with the core's verifier protocol (#57, PR #70). The stand-in does not fly:
  the test's `fly` supplies the flight. It does not mirror `site-mismatch` or the timeout path.

**Where parity tests live.** In `core/ts/` as `*.vec.ts` files (shared wasm helper for the verifier
ones: `core/ts/wasm-verifier.ts`), run by `core/scripts/test.sh` (CI job `rust`) against the built
core.

**Known differences.** When a parity test finds a disagreement that isn't fixed at once, record it in
the test as a named known difference and file a `bug` issue (now: #68, `rules.launchOnly: false`
with no `start`; #69, the stand-in does not answer malformed requests with bad-request). The test
fails on any new drift, and also when a listed difference disappears, so the entry is removed with
the fix.

## 4. Planner math stays in TypeScript

**Rule.** The mission planner's math, `src/planning/` (`lambert.ts`, `kepler.ts`, `porkchop.ts`,
`system.ts`, `flyby.ts`, `tisserand.ts`, `explore.ts`, `routes.ts`, `chain-grid.ts`, `corrector.ts`, `departure.ts`, and the moon captures' `moon-system.ts`, `moon-value.ts`, `moon-tour.ts`, `moon-choice.ts`,
`moon-capture.ts`, `moon-real.ts`), stays in TypeScript. So does the search behind
"Stop relative to ground" (`src/app/ground.ts`): Newton's method in TypeScript, every trial burn flown by the core.

**Why.** It produces guesses, not scores. Every propagation it relies on goes through the core
(`src/app/planner-core.ts`, `planner-worker.ts`), and a corrected plan is re-flown by the core before
anything is scored. It changes often along with UI work. It is not a duplicate: the core has no
Lambert solver or porkchop search.

**Enforced by** the planner unit tests that fly in the core (in `CORE_TESTS`, below) and
`core/ts/planner.vec.ts`. If planner code starts producing a number that is scored directly, it
moves to the core.

## 5. Mission data: defined in TypeScript, generated into the core

**Rule.** The campaign, vehicles, launch sites and plan limits are defined on the TypeScript side
(`src/mission/campaign.ts` with one JSON file per mission, `docs/mission-format.md`; `vehicles.ts`, `launch.ts`, `plan.ts`, `world.ts`, with body data from
`src/physics/solar-system.ts`, `earth-rotation.ts`, `src/mission/ascent.ts`,
`earth-orientation.ts` and `src/app/body-meta.ts`, and server rules from
`server/leaderboard/check-engine.ts` and `config.ts`) and generated into
`core/data/mission-data.json` by `core/ts/gen-data.vec.ts`; the crate embeds the result.

**Why.** The UI needs the data as typed values at build time. A drift check already guards the copy.
Making Rust the source would be a large change with no current problem to solve. Revisit if the drift
check starts failing often.

**Enforced by** `core/scripts/test.sh`, which regenerates the data and fails on `git diff` of
`core/data/`. After changing mission data, run the generator and commit `core/data/` with it.

## 6. Deterministic-math helpers left in TypeScript

**Rule.** `src/physics/dmath.ts`, `src/mission/earth-orientation.ts`, `src/physics/earth-rotation.ts`
and the data and evaluation modules in `src/physics/` (`solar-system.ts`, `chebyshev-ephemeris.ts`,
`checkpoint-asset.ts`) serve display geometry (launch site and plane drawing, the drawn Earth frame,
evaluating the core's ephemeris chunks for drawing) and inputs to data generation. They are not on a
scored path. `src/mission/exact-math.ts` now holds only `Hasher`, a digest helper for
`test/ascent.test.ts`. Don't add new physics here; new physics goes in the core and is called.

**Why.** They predate the port, are cheap to keep, and drawing does not need bit-identity with the
server. Keep the no-FMA, no-reordering discipline in them anyway: their outputs feed the generated
data and the drawn scene must agree with the core's results.

## 7. Everything else is TypeScript

UI, rendering, camera, editor state, workers' orchestration, networking, and the leaderboard's submit
and read Lambdas (HTTP and DynamoDB, `server/leaderboard/`). The cloud runs the core only to verify
leaderboard submissions; gameplay physics stays in the browser.

## How to add something new

### A new core export, called from TypeScript

1. Implement it in `core/src/` under the float rules (no libm transcendentals, no `mul_add`; use
   `dmath.rs`). Export it from `core/src/wasm.rs` as a plain `extern "C"` function (no wasm-bindgen).
2. Wrap it. The page compiles the module once (`coreModule()` in `src/app/core-module.ts`) and posts
   the compiled `WebAssembly.Module` to each worker; instantiate from that module, never fetch again.
   Two patterns exist:
   - `CoreEngine` (`src/app/core-engine.ts`): the engine with world and ephemeris, used inside workers
     for replays and propagation (async create).
   - `CoreAscent` (`src/app/core-ascent.ts`): for small pure exports (`ascent`, `sandbox_spheres`).
     One instance per thread, installed with `installAscentCore` (main thread and workers),
     synchronous calls once installed; `ascentCore()` is null until then.
   Both wrap their exports in `guardTraps` (`src/app/core-trap.ts`): after a panic the instance is useless, so the owner makes
   a new one (`CoreEngine.recover`). Bad input from a player or a solver is an error to return, never a panic.
3. Call it from the thread that owns the instance.
4. Before the wasm has loaded the result is not available: show a pending state, never a TypeScript
   approximation. If the module fails to load, the page says so (`src/app/core-failure.ts`); there is
   no fallback engine.
5. Tests that need the wasm get it through `src/app/core-test-module.ts` (`CORE_WASM`) and **must be
   listed in `CORE_TESTS` in `core/scripts/test.sh`**: CI's `unit` job has no Rust toolchain, so they
   skip there and run only in the `rust` job.
6. If the change alters any scored number, it is a physics release (README, "Release: …").

### A new TypeScript mirror

Only for a rule the editor must show synchronously (section 3). Write it in `src/mission/`, then add
a parity test `core/ts/<name>.vec.ts` that runs the same inputs (valid, invalid and edge cases)
through the TypeScript and the core and fails on any difference, and make sure
`core/scripts/test.sh` runs it. A mirror without a parity test is not allowed.

## Changing this document

This document is where the boundary is decided. When a rule here keeps causing problems, first update
this document with the reasoning (what went wrong, what the new rule is) and add a Decision log
entry; then change the code to match. Don't quietly move code across the boundary without updating
it.

## Decision log

- **2026-12-01.** Recorded the boundary above: the core is the single authority for anything scored
  or verified; no TypeScript copies of core computations even for display (ascent preview #45/PR #62,
  solver launch state PR #65, sandbox spheres and the removal of `direct-planning.ts` PR #71, all
  #58); editor rules stay as TypeScript mirrors with required parity tests (#56; conformance and
  stand-in verifier #57/PR #70, known differences #68, #69); planner math stays in TypeScript;
  mission data stays defined in TypeScript and generated into `core/data/`; remaining TypeScript
  deterministic-math helpers are display and data-generation only.
- **2026-12-28.** Which points of a flight are kept for drawing it is chosen in the core (`core/src/mission/sampling.rs`), by how
  much the path turns, not in the replay worker. The worker chose a number per integrator step before the flight, from the step
  count of the flight before it, so a plan flown after one of years in low orbit was drawn with corners; only inside the step are the
  pull at both ends and the dense output there for the asking. It observes: steps, events, results and digests are the same whatever
  is kept, and the frozen references are taken with a fixed number per step as before. Smoothing the line on the page between the
  points (`src/app/smooth-path.ts`) is display geometry and stays in TypeScript.
- **2026-12-29.** Between its samples a flight is read on the page (`stateAt` in `src/app/trajectory.ts`) by the polynomial through two
  samples on each side, in place of the cubic through one. It stays in TypeScript: display geometry, evaluated thousands of times for a
  line, and nothing of it is scored. The core still places the points by the cubic's error, which holds at burns too, where the page
  falls back to it. A pull stored with each sample (a quintic) was no more accurate and would have made every sample 3 numbers longer.
