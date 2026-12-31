# sendit-core

sendit's physics engine, in Rust: the ephemeris (massive-body integrator,
chunk builder, Chebyshev evaluation), the spacecraft propagation, the mission
replay, the objectives and scoring, and the leaderboard verdict. It runs as
WebAssembly in the game's workers (`src/app/core-engine.ts`) and natively as
the leaderboard's verifier Lambda (`src/bin/lambda.rs`). It was ported from
the game's TypeScript physics and reproduces its float64 results **bit for
bit**; that TypeScript is retired (#26), and what it computed stays pinned as
frozen fixtures (below, "Fixtures") and as the golden digests of
`test/fixtures/golden.json`.

What belongs in the core and what stays in TypeScript (mirrors, planner,
mission data) is decided in `../docs/rust-and-typescript.md`.

The sections from "What is ported" on are the port's history: the TypeScript
files they name no longer exist (git history has them).

Toolchain: Rust 1.98.0 (pinned in `rust-toolchain.toml`, with the targets
wasm32-unknown-unknown, aarch64-unknown-linux-gnu, x86_64-unknown-linux-gnu).
No crate dependencies. No wasm-bindgen: the module has plain `extern "C"`
exports (`src/wasm.rs`) driven by `scripts/run-wasm.mjs`. It is lighter, and
the API we want (a worker owning WebAssembly memory and reading buffers out
of it) is pointers and lengths anyway.

## What is ported (all proven against TypeScript vectors)

| Layer | Rust | TypeScript | Vectors (values compared) |
|---|---|---|---|
| sin, cos, sincos, atan, atan2, rad; exactLn, exactExp, Hasher | `dmath.rs`, `exact_math.rs` | `physics/dmath.ts`, `mission/exact-math.ts` (exactLn / exactExp since removed from TypeScript, #58) | 317,785 |
| DOP853, step control, dense output, refresh, stepFixed, error paths | `dop853.rs` | `physics/dop853.ts` | 29,348 |
| Zonal series, full harmonic field (general and unrolled degree 4), addIcrf | `gravity.rs` | `physics/gravity-field.ts` | 64,680 |
| IAU pole and prime meridian, PoleTable, polesAt, BodyFrame, Delta-T, ERA | `orientation.rs` | `physics/orientation.ts`, `earth-rotation.ts` | 837,247 |
| Chebyshev evaluation: positions, evaluate, evaluateBodies, bodyState | `cheb.rs` | `physics/chebyshev-ephemeris.ts` (evaluation) | 884,520 + 25 golden digests |
| Spacecraft derivative | `spacecraft.rs` | `physics/spacecraft.ts` | 29,778 + 28,000 (1PN at up to c/2) |
| `propagate`: burns (inertial, orbital), depletion, step callback, dense output | `spacecraft.rs` | `physics/spacecraft.ts` | 200,484 per-step values, 4 golden digests, determinism `EXPECTED_HEX`, 49 corrector propagations |

The golden digests of `test/ephemeris-golden.test.ts` (all 15 evaluation
digests in 5 orders, and the 4 propagation digests) and `EXPECTED_HEX` of
`src/fixtures/determinism.ts` are reproduced by the Rust and are pinned as
constants in `src/parity.rs`.

**Not ported:** the massive-body integrator (`nbody.ts`) and the chunk builder
(the Householder fit, ChunkFitter, checkpoints). The Rust loads chunk
coefficients the TypeScript built. Porting them needs: the Kahan-Li 8
composition with Kahan-compensated q and v, the generalised Stormer-Verlet
1PN kick (implicit in v', fixed iteration count), the massive-body zonal and
harmonic pair forces with their reactions, the stage-time construction
`(t0 + n h) + c_i h`, and `exportState`/`importState`. The proof would be the
checkpoint asset's bytes (`src/data/checkpoints-1950-2100.bin`) and the
chunk coefficients of chunks -3..2, compared bit for bit. (Phase one's status; the integrator, the chunk builder, the plan codec,
launch, ascent, events and replay have since been ported, see the layer
sections below, and the pinned mission replays are reproduced; objectives,
conformance, scoring, the campaign rules and the leaderboard verdict too. The
whole replay-and-score path is now in Rust; nothing is wired into the app,
the server or CI yet.)

## Running

```sh
sh core/scripts/fixtures.sh       # frozen fixtures -> core/fixtures/generated/ (gitignored; test.sh runs it)
sh core/scripts/test.sh           # data drift, no-FMA check, native and wasm parity (scalar + SIMD),
                                  # the frozen end-to-end checks, the unit tests that fly in the core,
                                  # the native Lambda verifier
python3 core/scripts/mutation-check.py   # every non-equivalent mutant must be caught
cargo run --release --bin bench   # (in core/) native benchmark
node core/scripts/run-wasm.mjs bench [module.wasm] [--simd]
```

### Fixtures

The parity vectors were written by the TypeScript physics (`core/ts/export-*.vec.ts`,
vitest with its own config): text records, one per line, with every number as 16 hex
digits of its float64 bits, and chunk coefficients as raw little-endian files. The
exporter wrapped `Dop853` and `propagate` with `vi.mock` (without changing their
arithmetic) to record derivative calls and the corrector's propagations. A mismatch
report names the record line, the inputs (in hex) and the first differing values.

**Frozen (retiring the TypeScript, #26).** The last TypeScript output is checked in
under `core/fixtures/frozen/`, so the vectors no longer need the TypeScript to exist:

- `*.txt.xz`: every text vector file, complete (322 MB raw, 22 MB compressed; nothing
  was dropped). `core/scripts/fixtures.sh` unpacks them into `core/fixtures/generated/`,
  where the parity suite has always read them.
- `chunks.sha256`: the SHA-256 of each of the 25 TypeScript-built chunk files (1.6 MB
  each, 40 MB, not checked in). `fixtures.sh` rebuilds them in the core from the
  checkpoint asset (`src/bin/fixture_chunks.rs`) and refuses to continue unless every
  file matches its frozen digest byte for byte; the parity suite then checks the wasm
  builds, the sequential builds and the checkpoints against them as before.
- `objectives-mission-data.json`: the mission tables `objectives.txt` was recorded with
  (mission data as of venus-to-mercury version 4). The objectives section tests the
  engine's evaluation, conformance and verifier against those tables, so a later mission
  change (a new version, new limits) does not invalidate it.
- `mission-data-model3.json`: the mission data `engine-full.json`, `lambda-parity.json` and
  `core-check.json` were recorded with (physics model 3's campaign). They are checked on it: the wasm
  modules take it as a file, the native lambda from `MISSION_DATA`.
- `mission-data-model5.json`: the mission data physics model 5 was released with.
  `engine-full-model5.json`, `lambda-parity-model5.json` and `core-check-model5.json` are checked on it
  (`src/fixtures/release5.ts`).
- `mission-data-high-apogee.json`: the same for the release after it (geo-from-leo 7), the last with the equatorial reference
  launch site, and its `-high-apogee` answers (`src/fixtures/release-high-apogee.ts`).
- `mission-data-six-sites.json`: the same for the last release of physics model 5, on the six real launch sites, and its
  `-six-sites` answers (`src/fixtures/release-six-sites.ts`).
- `mission-data-model6.json`: the same for physics model 6's release, and its `-model6` answers (`src/fixtures/release6.ts`).
- `engine-full-model7.json`, `lambda-parity-model7.json`: the same checks for the campaign as it
  is now, with Mars's moons (physics model 7). A new mission or variant is added to them (`scripts/add-frozen.sh`, which refuses to
  change what is there).
- `engine-full.json`, `planner.json`, `lambda-parity.json`: the end-to-end references
  the TypeScript gave (`core/ts/frozen.ts`: a SHA-256 of a bit-exact canonical form of
  every replay result, evaluation and sample of the engine-full corpus; of every planner
  job's messages; the leaderboard's full response to every lambda-parity submission).
  Written once with `FREEZE=1` while the TypeScript existed and its live comparison
  passed in the same run.

Unpacked, `fixtures/generated/` was byte-identical to a fresh run of the TypeScript
exporters (checked when the files were frozen; the exporters went with the TypeScript).
`test/fixtures/golden.json` (#29) stays the independent cross-check across browsers and
the server: the evaluation and propagation digests (`test/ephemeris-golden.test.ts`, in
the core in Node; `src/parity.rs` natively) and the determinism scenario's final state
(`test/determinism.test.ts`, and check.html in Chromium, Firefox and WebKit, both in the
core). `src/fixtures/core-check.json` pins the check page's full replays the same way.

**What still checks what, now the TypeScript is gone.**

| Check | Against | Where |
|---|---|---|
| Native and wasm parity suite (every layer, every record) | frozen vectors | `test.sh`: `cargo test`, `run-wasm.mjs parity` (scalar, SIMD) |
| Chunks the core builds | frozen SHA-256 | `scripts/fixtures.sh` |
| engine-full corpus: 220 plans x 2 densities, result, evaluation, samples | frozen digests | `ts/engine-full.vec.ts` (scalar, SIMD) |
| Planner jobs (porkchop transfers, corrector runs) | frozen digests | `ts/planner.vec.ts` (scalar, SIMD) |
| Leaderboard verdicts and full responses, 217 submissions | frozen responses | `ts/lambda-parity.vec.ts` (native, x86_64 and arm64) |
| Plan decoding and validation (`plan.rs`) on the corpus, the initial plans and one invalid plan per rule | the live TypeScript `decodePlan` / `validatePlanIssues` (#56) | `ts/plan-validation.vec.ts` (scalar) |
| Mission rule conformance (`objectives.rs` `check_plan_conformance`, through the verifier's check) on every campaign mission's initial plan and reference solutions, plans breaking each rule, and synthetic missions for the rule kinds the campaign does not use | the live TypeScript `checkPlanConformance` (#57) | `ts/conformance-parity.vec.ts` (scalar) |
| The verifier protocol (`direct.rs`): accept, every rejection kind, flown verdicts (success, objectives not met, step limit) | the live server tests' stand-in, `server/leaderboard/check-engine.ts` `tsInvoke` (#57) | `ts/stand-in-verifier.vec.ts` (scalar) |
| Ephemeris and propagation golden digests, determinism scenario | golden.json | unit tests in the core (`test.sh`), `src/parity.rs` |
| Browsers (Chromium, Firefox, WebKit) | golden.json, V8 pins | check.html (`e2e/determinism.e2e.ts`; the replays there fly on chunks the core builds in that browser) |

What is no longer checked: a live comparison against an independent second
implementation. A deliberate physics change now re-records these references
from the core itself (a release: README, "Release: ..."); the TypeScript's
numbers can no longer confirm it.

## How contraction and reassociation are guarded

1. **Source rules** (`src/lib.rs`): only + - * / sqrt abs floor and
   comparisons. No `mul_add`, no libm, every expression in the TypeScript's
   order, sums as explicit loops in the TypeScript's order. Rust/LLVM never
   fuse a separate multiply and add and never reassociate floats without
   fast-math flags, which Rust does not expose on stable. Constant folding is
   IEEE-exact, the same as the TypeScript's literal parsing.
2. **Static check** (`scripts/check-no-fma.sh`, part of `test.sh`): compiles
   the whole program (fat LTO, bench binary) to assembly for aarch64-apple-darwin,
   aarch64-unknown-linux-gnu (the ARM Lambda) and x86_64-unknown-linux-gnu, and
   the wasm module scalar and SIMD128. It fails on any fmadd/fmsub/fnmadd/fnmsub/fmla/fmls,
   vfmadd*/vfnmadd*/..., or relaxed-simd madd. A positive control (a `mul_add`)
   must be detected for each native target. Result: no fused instruction in
   ~81k-92k native and ~135k wasm instructions.
3. **Build flags**: no `target-cpu=native` and no `+fma`. The only feature ever
   enabled is wasm `simd128`, never `relaxed-simd`.
4. **Mutation check** (`scripts/mutation-check.py`): 11 deliberate breakages.
   9 are caught. The 2 left are documented:
   - FMA in the sine kernel polynomial: a rounding change there is scaled by
     z*v < 0.5 before it meets the result, so vectors essentially never see
     it. This is why the static check exists.
   - `1 * (x0*v00 - y0*0)` simplified to `x0*v00` in the degree-4 field: an
     equivalent mutant, argued in the script and covered by exhaustive
     signed-zero vectors.

### Where bit-identity was fragile (what the mutation check shows)

- A single fused multiply-add in one Chebyshev sum changes only **21 of
  884,520** evaluated coordinates (one in 42,000). A spot check would miss it.
  The golden digests and the propagations (9,202 differing step values) catch
  it.
- A rounding change in the Sun's 1PN term never survives the force sum at
  solar-system speeds (it is ~1e-8 of the acceleration). Vectors at
  relativistic craft speeds (one body, v up to c/2) were needed to see a
  distributed `f*(a-b)` at all, and even there it shows in only 14 of 28,000
  values.
- Signed zeros: `atan2` with a lost zero sign shows in 5 of 318k vectors (the
  special cases), and the degree-4 field needed axis and plane points with ±0
  accumulators before the analysis could be checked.
- Two harness bugs, both on the export side: chunk -3 was needed (the golden
  boundary times include -2C - h/7), and a record count was off. No arithmetic
  mismatch had to be tracked down in the port itself: transcribing each
  expression with its parentheses was enough.

### Layer one of phase two (n-body integrator, chunk builder)

Proven natively and as WebAssembly (scalar and SIMD128), zero mismatches:
the integrator over nine configurations (60,780 values: every step's state
with its compensation terms and the total acceleration; Newtonian, leapfrog,
zonal backward, tesseral/Jn/J4 terms, with and without 1PN, resumed from a
checkpoint in both directions, and 64-day steps), and the chunks
(5,435,339 values: 16 chunks built from the checkpoint asset in shuffled
order, chunks -4..3 built lazily from the epoch, checkpoints -4..4 against
the asset). Mutation check (`python3 scripts/mutation-check.py nbody.rs
chunk.rs`): 9 of 14 mutants caught (Kahan q and v updates, kick
coefficient order, the explicit 1PN kick, the PN iteration count, Householder
vtv order, reciprocal back substitution, the fit's dot-product order); four
are equivalent (reversed stage order of a symmetric scheme, exact halving and
doubling) and one is not observable (the implicit half-kick's argument to the
1PN term); the script gives the reasons. core/data is regenerated and diffed
by scripts/test.sh.

### Layer two: Earth orientation and launch states (`src/mission/launch.rs`)

Ported: earth-orientation.ts (bodyToIcrf, poleAt, spinRate,
geodeticToBodyFixed, siteIcrf with EARTH_ROTATION) and the replay path of
launch.ts (azimuthAllowed, siteFrame, launchPlane, launchGeometry,
launchState in j2-mean / two-body / default modes with its refusals,
directInjectionState). The planning helpers (Math.atan2, Math.asin) are not
ported. Earth's barycentric state is a callback (`earth_state(t, out)`); the
vectors (core/ts/export-launch.vec.ts) record what a fake ephemeris returned
and the time it was asked for, since the Chebyshev evaluation is proven on its
own. 298,740 values over every site x 29 azimuths (corridor limits, one ulp
and 1e-9 deg outside, wrapped by +-360, NaN) x parking altitudes (limits, 0,
-0, negative, NaN) x epochs 1949-2101, 10,500 dense valid launches and 20,000
geodetic points: 0 mismatches natively, scalar and SIMD wasm. Mutation check
(`python3 scripts/mutation-check.py launch.rs geodetic "earth pole" "site frame" "pad velocity"`):
10 of 12 caught; `e + geo` reordered is equivalent (commutative), and the
j2-mean radius term `(eps / 6) s2c2u` reassociated is practically not
observable (absorbed by `1 + x`, ~2e-4 chance per launch; the same change in
the radial speed is caught). The bench binary has a `mission` mode so this
code is in the native no-FMA scan.

### Layer two: the analytic ascent model (`src/mission/ascent.rs`)

Ported: ascent.ts computeAscent and computeDirectAscent (gravity turn with
level hold, midpoint steps, kick bisection, staging, impulsive
circularisation, per-stage accounting with the ascent charged in the upper
stage's propellant, refusals with their messages, and the errors exactLn /
exactExp throw), canShutDown, canRestart, massAbove. The vehicle catalog is
data (core/data/mission-data.json, generated). The TypeScript ascent physics is retired
(issue #45); `src/mission/ascent.ts` keeps the types and ASCENT_BODIES. Vectors
(core/ts/export-ascent.vec.ts): every catalog vehicle and the solid
Minotaur V, flag variants, hot / weak / single-stage stacks and 400 random
stacks x every site x azimuths x parking altitudes / C3 and injection
altitude grids, the Moon's airless constants, synthetic geometries; every
refusal path occurs. 52,780 values, 0 mismatches natively, scalar and SIMD
wasm. Mutation check (`python3 scripts/mutation-check.py ascent.rs`): 10 of
12 caught; the two left are exact rescalings by 0.5 (equivalent, argued in
the script). Native: computeAscent (Falcon 9, 250 km) 3.3 ms,
computeDirectAscent 3.0 ms (`cargo run --release --bin bench mission`).

### Layer two: events and replay (`src/mission/events.rs`, `src/mission/replay.rs`)

Ported: events.ts (EventFinder: node sampling, extremum and threshold
bisection, half-open brackets, event order, terminal impact / atmosphere)
and replay.ts (validation, version check, state / parking / vehicle /
direct starts, ascent issues, staged propagation with separations, burn
accounting, stage reports, the abort-free Stop outcomes impact, atmosphere,
step-limit and event-limit, physics-error with the JavaScript message,
finish() and the digest). The finder reads body states inside the step
through a new `StepView::body_state` accessor. Not ported: the
`resolveLaunch` option (a TypeScript callback; replay without it) and the
abort hooks (`signal`, `shouldStop`); `on_start` / `on_step` observers are.

Vectors (core/ts/export-replay.vec.ts, on the real ephemeris with the
shipped checkpoint asset; the Rust builds its chunks from the same asset):
the pinned model-2 and staged fixtures (with the sandbox sphere list the app
tests use, recorded as input), all 77 campaign reference plans with their
mission options, perturbed Earth-Moon variants (burns shifted 60 s, the
first burn halved, a retrograde deorbit burn, with and without
stopOnAtmosphere, a watched-body list with spheres, step and event budgets,
separations moved, version mismatch with and without allowVersionMismatch,
a bad sphere, an unknown body), and format-1 state starts (LEO with inertial
and orbital burns, a degenerate orbital frame: physics-error, starts inside
the Earth and inside its atmosphere). Outcomes covered: completed,
atmosphere, impact, event-limit, step-limit, invalid-plan,
version-mismatch, physics-error. Compared: outcome, reason, digest, every
event (kind, body, t, distance, altitude, speed, relative state, mass,
sphere), burn and stage reports, launch insertion, ascent totals, final
state, steps, and dense-output samples seen by on_step. **243 replays,
700,573 values, 0 mismatches natively, scalar and SIMD wasm. The pinned
digests `4ca023ac13053da6` (model 2) and `e0410b5de464b677` (staged) are
reproduced.**

Mutation check (`python3 scripts/mutation-check.py events.rs replay.rs`):
6 of 11 caught (speed sum order, bisection capped at 30, burn accounting
window, burn delta-v as a difference of logs, separation mass, the staged
digest). The 5 left are not observable by construction: every root is
bisected to float resolution, so the result does not depend on how the
midpoint is formed, which nodes bracketed it, or a cap above the ~45
iterations a step needs; the bracket and same-time ordering conventions only
matter for exact zeros and simultaneous events (reasons in the script).

Model 6 searches faster, with the same events to 1e-6 s: `quick` in `events.rs`, `docs/lunar-gravity.md` "Far bodies together". Older models still halve to
the last bit.

Replay timings (chunks warm, median of 5, Apple M-series):

| Plan (steps) | TypeScript (V8), load 3.5 | Rust native, load 5.0 |
|---|---|---|
| computeAscent, Falcon 9 to 250 km | 5.1 ms | 3.4 ms |
| model-2 fixture, no spheres (323) | 30.3 ms | 15.2 ms |
| staged fixture, no spheres (53) | 9.7 ms | 5.3 ms |
| lunar free return, Cape (106) | 14.8 ms | 7.9 ms |
| Venus flyby, Cape (294) | 38.9 ms | 18.0 ms |

(`BENCH=1 vitest run --config core/ts/vitest.config.ts core/ts/bench-replay.vec.ts`
writes the TypeScript numbers to fixtures/generated/bench-ts.txt;
`cargo run --release --bin bench mission` prints the Rust ones.) The whole
replay section takes 9.4 s native and 12.0 s as wasm in Node.

### Layer three: objectives, conformance, scoring, the leaderboard verdict (`src/mission/objectives.rs`, `src/mission/verify.rs`)

Ported: objectives.ts (evaluate and every objective kind with its evidence
values and messages, checkPlanConformance, allowedSites, missionForSite,
initialMissionPlan, score = floor(10000 / cost) with par from the best
site's reference, deltaVKey (ceil to 0.1 m/s), timeKey (ceil to 1 s),
compareKeys per board), campaign.ts and campaign-sites.ts (parSite, sitePar,
offeredSites, loosestLimits), and `Verifier::verify(plan, mission id,
version, site)`, which follows server/leaderboard (engine.ts plus
service.ts's submit order: mission lookup, version, decode, rules, replay
with its step budget, evaluate) and returns Accepted with keys and digest
or Rejected with the code and message.

Vectors (core/ts/export-objectives.vec.ts): key and compare vectors at and
one ulp either side of each quantisation boundary (plus delta-v exactly at
its own reference for 0.1..300 m/s); every replay of the replay corpus
evaluated against its campaign mission and against probe missions built
from its own events (bands exactly at an event value and one ulp in or out);
non-conforming plans (vehicle, site, parking altitude, launch parameters,
engine flags, spacecraft, duration, older version, state starts, direct
injection) against the campaign missions and rule variants; and the
leaderboard verdict for every reference and initial plan and for rejected
submissions (unknown mission, old version, undecodable, data mismatch, rule
violations, over budget). **9,259 key vectors, 243 replays, 1,930
evaluations, 5,591 conformance checks, 257 verdicts: 319,996 values,
0 mismatches natively, scalar and SIMD wasm.** The final proof over every
campaign mission x offered site reference (77 plans; samples.ts's three
missions are campaign missions and are among them) is this section plus
the replay section: same digest, events, objective results, conformance and
keys, and the same verdict as the TypeScript leaderboard path, including
rejections.

Mutation check (`python3 scripts/mutation-check.py objectives.rs verify.rs`):
27 of 32 caught. Not caught, with reasons in the script: exact halving for
the semi-major axis (equivalent); the next orbit run starting at the failing
extremum (equivalent: it is re-tested and fails again); revolutions reached
strictly after, and the period factor reassociated (an ulp of target time
matters only if an extremum time coincides to ~1e-16); the score's cost term
regrouped (exact with weight 1, and floor moves only within ~1e-12 of an
integer).

Leaderboard-path timings over the 77 accepted references (Apple M-series,
12 cores; `cargo run --release --bin bench verify`,
`node scripts/run-wasm.mjs bench-verify`, `BENCH=1 vitest run --config
core/ts/vitest.config.ts core/ts/bench-verify.vec.ts`):

| | TypeScript (V8) | Rust native | Rust wasm (Node) |
|---|---|---|---|
| load (1 min) | 1.97-2.21 | 1.09-1.18 | 1.61-2.28 |
| one chunk cold (asset decode + chunk 77) | 267 ms | 155 ms | 216 ms |
| all 77 reference replays, chunks warm | 3,183 ms | 1,354 ms | 1,806 ms |
| all 77 verifications, each from a fresh engine (cold chunks) | 90.1 s | 49.0 s | 68.9 s |

A cold verification is dominated by chunk building (geo-from-leo: 7 ms of
replay inside 160 ms native, 280 ms TypeScript). The wasm module is
963 KiB raw, 315 KB gzip -9, 244 KB brotli -q 11.

## TypeScript behaviors reproduced deliberately

- nbody.ts `fieldOf`: a zonal term whose `tesseral` list is present but
  empty (or holds only zero terms) and which has no `jn` builds neither a
  zonal series nor a full field, and the TypeScript then fails when the term
  is used. The Rust panics at the same point (`field_of` in src/nbody.rs)
  rather than inventing a fallback; no production term has that shape.
- The Earth rotation model (src/physics/earth-rotation.ts) carries no
  `ra0`/`ra1`/`dec0`/`dec1`; the TypeScript reads the pole from the IAU Earth
  model where needed. The Rust takes those four numbers from the generated
  `earthRotation` record of core/data/mission-data.json (written by
  ts/gen-data.vec.ts from the TypeScript's own tables), never from a
  hand-copied constant.

## Benchmarks (Apple M-series, aarch64, Node 22.22.3)

Each block was measured in one sitting, with the 1-minute load average next to
it (12 cores, other agents active).

| Workload | TypeScript (V8), load 7.9 | Rust native, load 5.9 | Wasm in Node, load 6.2 | Wasm SIMD128, load 5.5 |
|---|---|---|---|---|
| positions(), random | 695 ns | 411 ns (f64x2: 427) | 520 ns | 585 ns |
| positions(), sequential | 680 ns | 393 ns (f64x2: 407) | 507 ns | 564 ns |
| evaluate pos+vel | 965 ns | 562 ns | 740 ns | 766 ns |
| bodyState(sun) / (io) | 63 / 321 ns | 31 / 134 ns | - | - |
| LEO 30 d (12,390 steps) | 201.6 ms | 99.0 ms | 128.8 ms | - |
| heliocentric 1 yr | 0.7 ms | 0.3 ms | 0.4 ms | - |
| corrector workload (49 propagations) | 111 ms (incl. planning code) | 54 ms | 74 ms | - |

Spread was small everywhere: the IQR is within ±2% except where noted in the
raw output. **For body positions SIMD gives no gain, and is 4-12% slower** (so `positions()` stays scalar in both
modules). Chebyshev evaluation
is latency-bound on the recurrence `T_{k+1} = 2x T_k - T_{k-1}` (a multiply
and a subtract in series per term), which two lanes do not shorten. Pairs of
bodies already share it in the scalar code. The lane packing only adds
shuffles. A real gain would need independent recurrences interleaved
(several segment lengths at once), which is legal (each lane keeps its own
order) but not done. The Moon's gravity to degree 50 (physics model 6, `fine_field.rs`) is where SIMD
pays: its orders are independent recurrences, taken two at a time in `F64x2`, and a month in low lunar orbit flies in
two thirds of the scalar module's time or less. Hence the site serves both modules (#284).

**JavaScript-to-WebAssembly boundary:** one `positions()` call per JS call
costs about 4 ns more than looping inside wasm (524 vs 520 ns). A JS callback
per accepted step (`env.on_step`, reading the state through a memory view)
adds 0.8 ms over 12,390 steps, about **65 ns per step**: negligible against
the ~10 µs a step costs. Buffering per-step samples inside wasm and copying
once costs the same as the crossings would. The 173.8 ms in the bench
includes the three extra derivative evaluations of the dense sample per
step, so it is not boundary cost. So the per-step callback is not the
bottleneck. The design below still avoids it, because a browser worker
should not call back per step across a `postMessage`.

Not measured: WebAssembly in a browser engine (Chromium, Firefox, WebKit),
and native on Graviton.

## Design note for the next phases (history)

*Written before the port finished; kept as the record of the plan, not as
current guidance.* All of it has since happened (#26): the mission layer
(events, replay, ascent, objectives, scoring, plan decoding) runs in the core,
the TypeScript physics is deleted, and the leaderboard verifier is the native
Lambda. There is no TypeScript side to keep identical any more: the old vector
exporters (and the `pnpm core:vectors` script named below) are gone, their
output frozen under `core/fixtures/frozen`. CI runs `core/scripts/test.sh` on
x86_64 and arm64 (native and wasm parity) and the browser suite in all
three engines. For the current state see "The core in the game" below.

**Boundary.** Keep the mission layer in TypeScript for now, calling the core
through a narrow API, and move it across in this order:
1. events and sampling, the per-step consumers;
2. replay and the ascent model (`exactExp`, `exactLn` and the trig are already
   ported);
3. objectives and scoring, and plan decoding, last. Plan decoding is
   string-heavy and cheap; it can stay in TypeScript and hand the core a typed
   burn list.

The leaderboard verifier needs the full replay in Rust before the Lambda can
drop Node.

**Browser API.** One worker owns the WebAssembly instance and its memory:
- **Chunks:** coefficients are fetched or built and written once into wasm
  memory (`add_chunk`). The main thread never holds them.
- **Calls:** `propagate(plan) -> handle` runs to completion inside wasm. Step
  records (t, y, and whatever samples and event-detection state the game
  needs) go into a growable wasm buffer. The worker then transfers one
  `Float64Array` slice per request (or per progress slice, via the existing
  "return false to stop" contract, which maps to a step budget per call).
- **Events:** event detection (closest approach, SOI crossings, impact) runs
  inside the core using dense output, so nothing crosses per step.
- **Ephemeris queries** for drawing are batched: N times in, one buffer out.

**Lambda (ARM).** Build `aarch64-unknown-linux-gnu` (or `-musl` for a static
binary) as a `provided.al2023` custom runtime: a small Rust binary reading
the submission JSON, running the replay, and writing the score and digest.
The chunk coefficients the replay needs come from the checkpoint asset. That
needs the chunk builder in Rust, or shipping prebuilt coefficients, which are
about 1 MB per 128 days. `check-no-fma.sh` already covers that target's code
generation. Run the parity suite on Graviton in CI (an ARM runner) before
trusting it.

**Keeping both identical while both exist.**
- CI job 1: `pnpm core:vectors`, then `core/scripts/test.sh` on the
  checked-out commit (x86_64 runner plus an ARM runner).
- CI job 2: run the wasm parity in Playwright's three browsers. The
  `run-wasm.mjs` logic is plain JS and can be loaded in a page.
- One shared set of golden digests: test/fixtures/golden.json, imported by
  the TypeScript tests and embedded in `src/parity.rs` (`include_str!` plus
  `src/json.rs`).
- Any change to TypeScript physics arithmetic must come with the same change
  in Rust in the same PR. Otherwise the vectors diverge and CI fails.

**Retiring the TypeScript physics** needs: the nbody integrator and chunk
builder ported and proven (checkpoint asset bytes and chunk digests); the
replay pinned fixtures reproduced; wasm parity in all three browsers in CI;
the worker API above replacing the in-thread calls; then delete
`src/physics/*` except data, keeping the TypeScript exporter only as long as
the vectors are needed (or freezing the vectors as checked-in artifacts at the
switch-over).

**Risks.**
- Browser wasm engines are exact for f64 per spec, but unverified here.
- A future toolchain could change codegen. The static check catches FMA, but
  not, for example, a libm call sneaking in. Grep the wasm imports, and in
  CI, add a test that the module imports only `env.on_step`.
- Accidental `f64::sin` etc. in new code: add a clippy `disallowed_methods`
  list.
- Performance: native is only about 2x V8. The hot paths are latency-bound,
  not throughput-bound, so the large gains would come from restructuring
  (interleaved recurrences, fewer ephemeris calls per step), and that must
  keep each value's operation sequence.
- Fixture size: about 60 MB generated, fine on demand, too big to check in.

## The core in the game

The core is the game's only physics engine (#26 retired the TypeScript; the
rollout went off, then shadow by default, then on by default with a TypeScript
fallback, then core only).

- **Module.** `core/scripts/build-web.sh` builds `public/core/sendit_core.wasm`
  and, with SIMD128, `sendit_core_simd.wasm` (gitignored; CI's build job and
  deploy.yml run it); the site serves them content-hashed as `application/wasm`.
  The page picks the SIMD one if the engine has SIMD128 (`WebAssembly.validate`
  of a probe), else the scalar one, compiles it once (`src/app/core-module.ts`,
  `WebAssembly.compileStreaming`) and posts the `WebAssembly.Module` to each
  worker. About 1.2 MB raw each (about 400 KB gzip); a page loads one.
  check.html flies its replays on both.
- **Replay worker** (`src/app/replay-worker.ts`): `engine_replay_full` for the
  preview and the full replay (the scoring replay with the mission's options,
  the evaluation, samples from inside the replay; `src/mission/engine.rs`,
  `src/mission/wire.rs`), chunks built in the core and posted to the main
  thread for drawing, at most 24 kept (LRU outside the current flight).
- **Chunk pool** (`src/app/worker.ts`): `engine_ensure_chunk`, a copy posted,
  the chunk evicted again.
- **Planner worker** (`src/app/planner-worker.ts`, `planner-core.ts`): the
  Lambert porkchop and flyby-chain math are TypeScript planning aids (they
  evaluate the ephemeris, propagate nothing and score nothing). Every
  propagation of the planning code goes through `src/planning/propagator.ts`,
  which the worker sets to `src/app/core-propagate.ts`: one `engine_propagate`
  per call, with step records and dense-output polynomials for the steps the
  caller interpolates in (the `denseFrom` / `denseAt` hints), evaluated in
  TypeScript with the core's operations in the same order. A propagation error
  comes back as the message the TypeScript threw (`src/mission/engine.rs`
  `planner_message`). A flight that stalls is an error too (`propagate_recorded`,
  20,000 steps in under 200 s of flight): a partly radial burn held to the orbital
  frame can turn the velocity through the radius, where the frame's normal turns
  over and the thrust pushes the velocity back, over and over, in steps of
  microseconds. Four million step records overflowed WebAssembly's 2 GB for one
  allocation, a panic (#331). The replay is not cut short (that would be a scored
  result): such a plan ends at its step limit, and only its samples for drawing are
  thinned, to 2,000,000, once they would pass 16.8 million (where they overflowed too). The corrected plan is re-flown with the scoring replay
  (`engine_replay_full`; mission id "-" replays with no options).
- **A trap** (a panic, memory running out; `src/app/core-trap.ts`) ends only that
  instance, not the worker: `CoreEngine.recover` makes a new one from the module and
  the asset, the run or job that trapped fails with the panic's message
  (`panic_ptr`/`panic_len`), and the next one flies. A chunk is built once more. The
  worker posts `core-error` with `recovered`: counted and reported, no notice.
- **Failure.** If the module or the checkpoint asset does not load, or a new instance
  cannot be made, the worker posts `core-error` and answers every request with an
  error; the page shows `src/app/core-failure.ts`'s notice (phone-sized, with a
  reload button; `e2e/core-failure.e2e.ts`), counts it
  (`window.sendit.coreStats`, `.coreFailure()`) and reports it to
  `POST /api/leaderboard/core-report` (`src/app/core-report.ts`: kind `error`
  only, at most 5 per page load, production builds only; the read function
  validates, rate-limits and logs it, `{"msg":"core-report"}` in
  `/aws/lambda/<stack>-read`). Every e2e spec fails on a core error unless it
  breaks the core on purpose (`e2e/test.ts`).
- **What stays TypeScript** (no physics result depends on it): the main
  thread's Chebyshev evaluation of the core's chunks for drawing
  (`src/physics/chebyshev-ephemeris.ts`), the body data and constants, the plan
  codec, the objectives' conformance rules, launch geometry, and the Lambert,
  Kepler and porkchop planning math.
- **The ascent preview** (`planAscent`, `ascentFor`, the launch charts) calls the core's ascent alone through the
  export `ascent` (`src/wasm.rs`: float64 input, wire.rs JSON out; no engine
  or world), via `src/app/core-ascent.ts`: one instance per thread from the
  page's compiled module, synchronous once made. Until then `planAscent` is
  null and the panels show no ascent; when it arrives the page re-sets the plan
  so they re-render (the replay is requested again for it). test/ascent.test.ts pins its
  results (the golden hash the TypeScript model recorded, and the staged
  fixture's ASCENT_HEX through planAscent).
- **The sandbox spheres of influence** (the page's event list and dominant body, the
  planner's flyby staging) come from the same instance: the export `sandbox_spheres`
  (`src/wasm.rs`, wrapping `mission/sandbox.rs`, the list the engine itself uses for a
  sandbox replay) through `core-ascent.ts` `sandboxSpheres()`, null until the instance
  is made (the page fills its map then and re-renders). `src/app/sandbox-spheres.test.ts`
  pins the radii bit for bit (the TypeScript computation they replaced agreed on all
  27 bodies before it was removed, #58).

### Lambda recommendation

**Status: done, in production.** Leaderboard verdicts come from the native verifier
(`src/bin/lambda.rs`) as the `verify` function of `infra/leaderboard.yaml`; the TypeScript
submit function keeps HTTP, DynamoDB (score cache, entries, ranks), rate limits and names,
and invokes it synchronously (ops `check` and `verify`, see `direct` in lambda.rs and
`server/leaderboard/engine.ts`). Chosen over wasm-in-Node (would keep the replay inside the
Node function: slower, see below, and the module would have to be loaded there) and over a
full Rust port of the HTTP/DynamoDB layer (much more code to port and re-test for no verdict
change; the TypeScript store has its own tests and a DynamoDB fake). The former wall-clock
replay budget is replaced by deterministic bounds (step budget `MAX_STEPS`, the plan layer's
span limits) and the chunk cache is LRU-bounded (`MAX_CHUNKS`, default 160).
`ts/lambda-parity.vec.ts` checks, on 217 submissions, both the function URL route and the
whole production path (service over the binary's direct invocations, 6-chunk cache) against
the TypeScript leaderboard's responses, frozen before the TypeScript physics was retired
(`core/fixtures/frozen/lambda-parity.json`).
`scripts/deploy-leaderboard.sh` packages and ships it on every deploy.

The recommendation as written before the switch:

Run the verdict natively: `aarch64-unknown-linux-gnu` (or `-musl`, static),
`provided.al2023`, arm64, a small runtime-API loop around `src/bin/verify.rs`'s
body, the checkpoint asset bundled next to the binary (1.1 MB), one warm
`Verifier` kept across invocations (chunks stay built). Reasons: native is
1.4x faster than wasm-in-Node on the cold verification (49.0 s vs 68.9 s
over the 77 references) and needs no Node runtime; the startup is negligible
next to chunk building. Keep the TypeScript Lambda as the fallback until ARM
parity runs in CI (an arm64 runner running `core/scripts/test.sh`).
(Since done: ARM parity runs in CI and the TypeScript Lambda is retired; there
is no fallback.)
A wasm-in-Node Lambda is the lower-risk intermediate (same Node runtime, one
module swap) if the custom runtime is not wanted yet.

Measured locally (Apple M-series, 12 cores, load average 1.4-1.9, release):

| | value |
|---|---|
| native `verify --noop` (process start, data parse, asset decode, verifier) | 1.6-6.0 ms init, 0.00-0.21 s wall (first run: page cache) |
| native cold verification, plane-change from Cape (one chunk built, 105 steps) | 156-160 ms verify, 0.16 s process wall |
| native binary size | 936 KB |
| wasm in Node 22: read + compile + instantiate + `engine_new` with asset | 10.2-10.4 ms (compile 1.0-1.1 ms: V8 compiles lazily); 0.03 s process wall |

Unmeasured: Lambda's own cold start (runtime init, the 1.1 MB asset from the
deployment package), Graviton speed, the Node Lambda's current cold start for
comparison, and wasm in Firefox and WebKit (CI runs parity there, not timing).
