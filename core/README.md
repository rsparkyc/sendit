# sendit-core (phase one)

A Rust port of the sendit physics hot path that reproduces the TypeScript's
float64 results **bit for bit**, natively and as WebAssembly. Not yet used by
the product: this phase proves identity and measures speed.

Toolchain: Rust 1.98.0 (pinned in `rust-toolchain.toml`, with the targets
wasm32-unknown-unknown, aarch64-unknown-linux-gnu, x86_64-unknown-linux-gnu).
No crate dependencies. No wasm-bindgen: the module has plain `extern "C"`
exports (`src/wasm.rs`) driven by `scripts/run-wasm.mjs`. It is lighter, and
the API we want (a worker owning WebAssembly memory and reading buffers out
of it) is pointers and lengths anyway.

## What is ported (all proven against TypeScript vectors)

| Layer | Rust | TypeScript | Vectors (values compared) |
|---|---|---|---|
| sin, cos, sincos, atan, atan2, rad; exactLn, exactExp, Hasher | `dmath.rs`, `exact_math.rs` | `physics/dmath.ts`, `mission/exact-math.ts` | 317,785 |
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
sh core/scripts/test.sh           # no-FMA check, native parity, wasm parity (scalar + SIMD)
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
- `engine-full.json`, `planner.json`, `lambda-parity.json`: the end-to-end references
  the TypeScript gave (`core/ts/frozen.ts`: a SHA-256 of a bit-exact canonical form of
  every replay result, evaluation and sample of the engine-full corpus; of every planner
  job's messages; the leaderboard's full response to every lambda-parity submission).
  Written once with `FREEZE=1` while the TypeScript existed and its live comparison
  passed in the same run.

Unpacked, `fixtures/generated/` is byte-identical to a fresh `pnpm core:vectors` from
the last TypeScript (checked when the files were frozen). `test/fixtures/golden.json`
(#29) stays the independent cross-check across browsers and the server.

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
exactExp throw), canShutDown, canRestart, massAbove. The vehicle catalogue is
data (core/data/mission-data.json, generated). direct-planning.ts is not on
the replay path (planning helpers only) and is not ported. Vectors
(core/ts/export-ascent.vec.ts): every catalogue vehicle and the solid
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

## TypeScript behaviours reproduced deliberately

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
raw output. **SIMD gives no gain, and is 4-12% slower.** Chebyshev evaluation
is latency-bound on the recurrence `T_{k+1} = 2x T_k - T_{k-1}` (a multiply
and a subtract in series per term), which two lanes do not shorten. Pairs of
bodies already share it in the scalar code. The lane packing only adds
shuffles. A real gain would need independent recurrences interleaved
(several segment lengths at once), which is legal (each lane keeps its own
order) but not done.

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

## Design note for the next phases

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

## Phase three and four: design (browser worker, Lambda)

Status at this checkpoint: the core runs in the browser behind a feature flag
(`src/app/core-flag.ts`) that defaults to **on** in every build (rollout step 2, see
"Rollout" below; dev and unit tests share the default so retiring the TypeScript
removes the flag rather than a branch). With `?core=off` (or
localStorage `sendit.core=off`) the game never fetches the module and runs exactly
as before (e2e/core-shadow.e2e.ts checks that no `.wasm` is requested).

### Rollout

1. **Shadow by default** (done). Players' sessions fly in TypeScript (the result
   shown and submitted is always the TypeScript's) and compare the core. To keep
   play as fast as before on phones the module is fetched about 2 s after start-up
   when the page is idle (`replay-client.ts` `afterStartup`), and the replay worker
   compares only the newest full replay once it has had no run for 400 ms
   (`replay-worker.ts` `SHADOW_IDLE_MS`); a drag compares only the plan the player
   settles on. Measured (Chromium, 390x844 mobile viewport, 4x CPU throttle,
   lunar-transfer launch edits, two runs each): settled-edit latency median
   277-278 ms off vs 284 ms shadow, max 615-641 vs 633-647 ms; 30-edit drag burst
   median 323/472 off vs 324/453 shadow; first result 1.69 s vs 1.67 s; main-thread
   long-task time +2 to +7 %; one core comparison 166 ms (TypeScript 196 ms).
   The only new cost is the ~1 MB module download after start-up.
   Mismatches and core errors (also from the chunk pool and planner in `on`) are
   `console.warn`ed, counted (`window.sendit.coreStats`, `.coreReports`) and posted
   to `POST /api/leaderboard/core-report` (`src/app/core-report.ts`; at most 5 per
   page load, production builds only). The read function validates it (kind, mode,
   surface, mission id, TypeScript digest, browser engine family, first differing
   field, printable ASCII; no UA string, no IP, nothing stored), rate-limits it (10
   per hour per address, 500 per hour overall) and logs one line
   `{"level":"warn","msg":"core-report",...}` to its CloudWatch log group
   (`/aws/lambda/<stack>-read`). Shadow in production showed 37 replays bit-identical
   in the owner's session, the core 9-15 % faster on large replays.
2. **`on` by default** (now). The replay worker, chunk pool and planner worker run
   on the core; the module is fetched at start-up. If it does not load (or traps),
   each surface logs a `console.warn`, reports through `core-report.ts` (mode `on`)
   and falls back to the TypeScript, so the game stays playable. `?core=shadow` and
   `?core=off` (or localStorage `sendit.core`) still work. Shadow mode logs only
   mismatches and errors; the per-replay `bit-identical` lines need `?core-debug=1`
   (or localStorage `sendit.core-debug=1`). Every e2e spec runs in `on` (e2e/test.ts
   fails a test whose page saw a core error or fallback); e2e/core-shadow.e2e.ts
   covers shadow, off and the fallback, at desktop and phone width.
3. **Retire the TypeScript** (next): leaderboard verification moves to the native
   verifier, then `src/physics` and the `off`/`shadow` modes and fallback go.

### What exists now

- `src/mission/engine.rs`: `replayWithSamples` + `replayOptions` ported
  (sampling times `tPrev + ((t - tPrev) * i) / perStep`, de-duplication by
  strictly increasing t, trimming at `finalT` and the appended final state);
  the sandbox case computes its own spheres (`src/mission/sandbox.rs`).
- `src/wasm.rs` engine exports: `engine_new` (built-in world, checkpoint
  asset via `add_file`), `engine_add_chunk` / `engine_has_chunk`,
  `engine_replay("mission\nperStep\nencodedPlan")` (summary in the report
  buffer as hex bits, samples in `engine_samples_ptr/len`).
- `src/app/core-engine.ts`: `CoreEngine` (no DOM; worker, page or Node),
  `compileCore` (streaming compile when served as `application/wasm`),
  `compareReplays` (outcome, digest, steps, final t and state, every sample's
  bits).
- `src/app/replay-worker.ts`, **shadow mode** (`?core=shadow`, or
  localStorage `sendit.core=shadow`): after posting each full TypeScript
  result, the worker hands the core the chunks the TypeScript built, flies the
  same plan with the same `perStep`, and posts `core-parity`. The client counts
  it (`window.sendit.coreStats`) and `console.warn`s a mismatch. The game
  always shows the TypeScript result in this mode.
- `check.html` section 4 (`src/check/core-worker.ts`): per browser, the core
  (building its own chunks from the asset, as wasm) against the TypeScript in
  the same engine and the V8 pins. e2e/determinism.e2e.ts runs it in CI's
  three engine jobs; CI's build job now installs the pinned toolchain and runs
  `core/scripts/build-web.sh` (module into `public/core/`, gitignored).
- `src/bin/verify.rs`: the leaderboard verdict as a process (stdin
  submission, stdout verdict), the core of a native Lambda handler.

### Proven at this checkpoint

- Sandbox spheres: the 27 pinned radii of `src/app/replay-options.test.ts`,
  native, scalar wasm and SIMD wasm (parity section 17), plus the whole
  existing suite unchanged (0 mismatches).
- Node (V8 wasm), `src/app/core-engine.test.ts`: model-2 and staged fixtures
  and the 4 campaign initial plans of 7 days or less, at perStep 2 and 12:
  identical to `replayWithSamples`, fixtures equal to the V8 digests (skipped
  where the module is not built, i.e. CI's unit job).
- Chromium 159 (Playwright, local): check.html core section, 8 replays
  (model-2, staged, 6 campaign initial plans up to 12 d), 55,664 samples
  (x 8 values), 0 mismatches, digests equal to TypeScript-in-Chromium and to
  the V8 pins. The app in shadow mode: replays compared, 0 mismatches.
- Firefox and WebKit: not run locally; CI's Determinism jobs run the same test.

### Steps 1-4 done (phase four, first part)

- **Full result.** `engine_replay_full` returns `{"result": ReplayResult,
  "evaluation": Evaluation | null}` as JSON in the TypeScript's shapes
  (`src/mission/wire.rs`: numbers in JS shortest round-trip form, `-0`
  kept, NaN/Infinity as `"\u0000..."` strings, an objective named by its
  goal index or by the limit applied); `decodeCoreJson` turns it into the
  app's types. `FlownAscent.detail` now keeps the whole computed ascent.
  `compareFull` compares every field (numbers by `Object.is`) and every
  sample's bits; shadow mode, check.html and `core-engine.test.ts` use it.
- **Proof.** `core/ts/engine-full.vec.ts` (run by `test.sh` for the scalar
  and SIMD modules): every replay-corpus plan and every campaign initial
  plan through the app's call (replayOptions + replayWithSamples +
  evaluateMission) against `CoreEngine.replayFull`, at perStep 2 and 12.
- **`?core=on`** (or localStorage `sendit.core=on`): the replay worker builds
  chunks in the core (`engine_ensure_chunk`, copies posted via
  `engine_chunk_ptr`), flies preview and full replay and evaluates in it;
  the TypeScript replay does not run. The core keeps 24 chunks (LRU outside
  the current flight, `engine_evict`). Fallback: a load or run failure posts
  `core-error` (fallback), the worker uses TypeScript for the rest of its
  life and re-flies the run; `window.sendit.coreStats` counts coreRuns,
  tsRuns, errors, fallbacks.
- deploy.yml builds the module (same toolchain and script as CI); deploy.sh
  uploads it as `application/wasm`.

### Switching the app over (original plan)

1. **Full result from the core.** The worker protocol posts a `ReplayResult`
   (events, burn and stage reports, launch insertion, ascent) and an
   `Evaluation`. Serialise both from Rust (a flat JSON writer; numbers as hex
   bits or JS shortest round-trip via `jsfmt.rs`, which already formats
   messages the JavaScript way) and decode into the same TypeScript types, so
   `FromReplay` does not change. Add `core-parity` comparison of those too.
2. **Flag value `core`**: the worker posts the core's result instead of the
   TypeScript's (TypeScript not run). Keep `shadow` as the CI mode for one
   release. Preview-then-refine works unchanged (it is a shorter plan).
3. **Chunks**: in `core` mode the worker builds chunks in the core and posts
   copies to the main thread (`Ephemeris.install`) for drawing, as now; add an
   `engine_chunk_ptr(k)` export. Eviction: add `engine_evict` mirroring
   `ReplayEphemeris.evict` (today the core keeps every chunk it was given).
4. **Cancellation**: termination of the worker, as today; nothing changes.
5. **`physics.ts` chunk pool and the planner worker**: last. The chunk pool
   (`worker.ts`) can build in the core with no API change (coefficients are
   identical). Done (#33). The planner (porkchop, corrector) uses `propagate`
   directly; it needs a batch API (`propagate(plan) -> samples`), already
   sketched above. Done: see "The planner worker on the core" below.
6. **The main-thread `Ephemeris`** evaluates chunks for drawing per frame; it
   stays TypeScript (cheap, and a postMessage per frame would cost more).

### The planner worker on the core

The porkchop is Lambert-only (no propagation) and stays TypeScript. Every
propagation of the planning code (corrector iterations, the departure's
parking-orbit phase, `flyToTarget`'s encounter search) goes through
`src/planning/propagator.ts`, which is the TypeScript `propagate` unless the
host installs another. In `?core=on` the planner worker installs
`src/app/core-propagate.ts`: one `engine_propagate` call per propagation
(y0, t0, t1, rtol, dry mass, burns as 9 floats each), the result in
`engine_result_ptr` (t, y[7], accepted, rejected). With an `onStep`, the
core also returns one 67-float record per accepted step (t, tPrev, y,
yOld, and for the steps the caller interpolates in, `Dop853::dense`: h and
the 7x7 polynomial), and the TypeScript runs `onStep` afterwards, its
`interpolate` evaluating that polynomial with the operations of
`dop853.ts interpolate` in the same order. Which steps get the polynomial is
a hint from the caller (`denseFrom`, `denseAt`: `flyToTarget` interpolates
only from `searchFrom` and at its two reference times), so the three extra
derivative evaluations are paid only where the TypeScript pays them too. A
core propagation error (step underflow through a body, an invalid burn)
re-runs that call in TypeScript, so the planner sees the TypeScript's own
error; a trap falls back to TypeScript for the worker's life (`core-error`,
`window.sendit.plannerCoreStats`).

Proof: `core/ts/planner.vec.ts` (test.sh, scalar and SIMD) runs the
planner's jobs (`planner-core.ts`): Earth-Mars (minimum-C3 cell and an
off-minimum cell) and Earth-Venus 2026 porkchop transfers through departure
and the staged corrector, the lunar retarget, and the corrector on the
lunar-orbit, Venus-flyby and Mars-flyby campaign references. Per call
(2,246 propagations, 7,371 steps, 466,770 interpolations, 2 errors on both
sides): final t, state and step counts, every step's t, tPrev and state,
every interpolation, by bits. End to end: every message the jobs post with
the core installed equals the TypeScript run's (timings excepted). The jobs
run 1.5x faster on the core in V8 (5.8 s vs 3.9 s locally, warm; porkchop
and replays inside the jobs are still TypeScript). e2e/core-shadow.e2e.ts
runs "target this flyby" with the flag off and on in each browser and
requires the same corrected burns.

### Loading and caching

- The module is 0.98 MB raw (about 315 KB gzip, 244 KB brotli). Serve it
  content-hashed with `Cache-Control: immutable` once it is on by default
  (today: `public/core/sendit_core.wasm`, unhashed, fetched only when the flag
  is on). Vite can hash it via `?url` import once the build always has it.
- Compile with `WebAssembly.compileStreaming` (needs `application/wasm`; the
  code falls back to `compile(arrayBuffer)`). Compile once per page and post
  the `WebAssembly.Module` to each worker (modules are structured-cloneable),
  instead of each worker fetching (the replay client keeps two workers).
- Measured in Chromium (check page, local, load ~2): asset + module fetch,
  compile, instantiate and `engine_new` 42 ms.

### Fallback

- Module fetch or compile fails, `engine_new` fails, or the engine throws:
  the worker posts `core-error`, the flag degrades to TypeScript for the rest
  of the session (in `core` mode: re-run that plan in TypeScript). The
  TypeScript physics stays in the bundle until retired.
- A `core-parity` mismatch in shadow mode is a bug report, never a gameplay
  change.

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
the TypeScript reference engine (`server/leaderboard/ts-engine.ts`, test only).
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

**Estimate of remaining work** (agent time, focused).
- Full ReplayResult + Evaluation from the core, compared in shadow mode: 1 day.
- `core` mode in the replay worker (core result, core-built chunks posted,
  eviction, fallback): 1 day.
- Planner and chunk-pool workers on the core: 1-2 days.
- Lambda runtime loop, packaging, ARM CI parity job: 1-2 days.
- Turning the flag on by default after a release in shadow mode, then
  retiring `src/physics`: 1 day plus soak time.
- Remaining total: roughly 5-7 days.
