# sendit

A browser game about planning interplanetary flybys with real N-body physics.
Mission replays must give bit-identical results in every browser, so the physics
uses only exactly-rounded floating-point operations.

The physics engine is the Rust core (`core/`), compiled to WebAssembly for the browser
and natively for the leaderboard's verifier Lambda: the ephemeris chunks, the scoring
replay and the mission evaluation, and the planner's propagations all run in it, in Web
Workers. Gameplay physics stays in the browser; the cloud only re-verifies leaderboard
submissions. It was ported from a TypeScript implementation and checked against it bit
for bit; the TypeScript physics is retired, and its results stay pinned as frozen
fixtures (`core/README.md`, "Fixtures"). If the module cannot load, the page says so
(`src/app/core-failure.ts`): there is no other engine. What belongs in the core and what
stays in TypeScript is decided in `docs/rust-and-typescript.md`.

The site has three pages:

- `index.html`: the flight-plan editor on the 3D solar-system view. Physics runs in Web
  Workers; see `src/app/` below.
- `check.html`: the cross-browser determinism diagnostic. In Web Workers, in the core, it
  runs the canonical scenario (`src/fixtures/determinism.ts`), the model-2 and staged
  fixture replays and the short campaign missions' initial plans, and reports PASS only if
  every result matches the Float64 bits recorded on V8. The replays fly on both builds of the
  core, with SIMD instructions (what the game uses where the browser has them) and without.
- `controls.html` (`src/controls/`): every shared control of the interface on one page, live, with when to use it
  and which class or function it is. For development: nothing in the app links to it, and it is marked `noindex`.
  It uses the app's own code and CSS, and a storage of its own, so it leaves the player's settings alone.

## Force model (`core/src/`, `PHYSICS_MODEL` 7)

Massive bodies (`nbody.rs`, Kahan-Li 8th-order symmetric composition, step 1/32 d):
the Sun, Mercury, Venus, Earth, the Moon, the Mars system barycenter, Jupiter, Saturn,
Uranus, Neptune, Pluto, and 18 moons: Io, Europa, Ganymede, Callisto; Tethys, Dione,
Rhea, Titan, Iapetus, Mimas, Enceladus; Ariel, Umbriel, Titania, Oberon, Miranda;
Triton; Charon. Bodies are looked up by id (`bodyIndex`), not by array position.
Initial states and GMs come from DE440/DE441 and the JPL satellite ephemerides, via
`scripts/fetch-horizons.py`. Forces:

- Newtonian point masses.
- The Sun's 1PN term, with its reaction.
- J2 (and J4) of selected bodies on selected others, with the reaction.
- Saturn J3..J8 and Jupiter J3..J6 on their moons.

The spacecraft (`spacecraft.rs`, DOP853) feels these fields:

| Body | Field | Source |
|---|---|---|
| Sun | J2 | DE440 |
| Mercury | Degree and order 16, each degree within its reach | MESS160A |
| Venus | Degree and order 18, the same way | MGNP180U |
| Earth | Degree and order 18, the same way | EGM2008 tide-free, rescaled to DE440; J2 is DE440's |
| Moon | Degree and order 50, each degree within its reach | GRAIL GRGM660PRIM in the mean-Earth frame, rescaled to DE440; J2 is DE440's |
| Mars | Degree and order 18, the same way | MRO120G, rescaled to mar099; J2 is mar099's |
| Jupiter, Saturn | J2..J9 | jup365, sat441 |
| Io, Europa, Ganymede, Callisto | J2 and C22, within their reach | Published fits of Galileo and Juno tracking (`docs/galilean-gravity.md`) |
| Uranus, Neptune | J2, J4, J6 | ura184, nep098 |
| Phobos, Deimos | Point masses, within 270,000 km of Mars | mar099 |

Uranus rotates retrograde, so only its even zonals are used.

- **Orientation.** Fields turn with each body's time-dependent IAU pole, taken from
  pck00011 (`orientation.rs`).
- **Body-fixed frames.** These use the IAU prime meridian, including the Moon's
  libration terms. Earth instead uses the Earth Rotation Angle with Delta-T
  (`src/physics/earth-rotation.ts`, mirrored in the core); the launch code uses the same definition.
- **J2** acts at any distance (of Mercury, Venus and Jupiter's moons: within their reach, below).
- **Terms above J2** are multiplied by a taper: exactly 1 inside an inner radius, a C2
  quintic step, and exactly 0 (skipped) beyond an outer radius. The radii, in body
  radii, are (Earth, the Moon and Mars: in models 3 to 5) Earth 114–143, Moon 136–170 (degrees 3 and 4), Mars 55–69, Jupiter 66–83, Saturn 62–78,
  Uranus 35–44 and Neptune 36–45. The inner radius is where the largest discarded
  acceleration falls to 1e-12 m/s².
- **The Moon's higher degrees** each have a taper of their own by the same rule: degree 8 ends 12,300 km up,
  degree 50 1,360 km up (`fine_field.rs`, `core/data/lunar-gravity.txt`). Low lunar orbits decay as real ones do, and the
  known frozen inclinations hold: `docs/lunar-gravity.md` has the measurements. Plans of models 3 to 5 fly the older field, to degree 4.
- **Mercury, Venus, Earth and Mars** have the same kind of field from model 6 on (`core/data/*-gravity.txt`), which ends 396,000 km from Mercury, 658,000 from Venus, 909,000 from Earth and 771,000 from Mars.
  Models 3 to 5 have Earth to degree 4, Mars's J2 to J9, and Mercury and Venus as points. Sources, frames, and why these degrees: `docs/planet-gravity.md`.
- **Far bodies together (model 6).** Near a planet or the Moon, the Sun and the planet's own system (planet and moons) pull one by one,
  and all other bodies together, as their pull on its center plus the gradient there (`spacecraft.rs` `FarPull`): under 1.1e-11 m/s² from
  taking them one by one, and under 5e-13 low down. Elsewhere every body pulls on its own. `docs/lunar-gravity.md`, "Far bodies together".
- **Jupiter's four large moons** have their flattening (J2) and the bulge toward Jupiter (C22) from model 6 on (`galilean.rs`); in models 3 to 5 they are point
  masses. Their prime meridian is the IAU one turned to face Jupiter on average, up to 2.4° away. Each field, J2 too, fades out by the taper's rule: Io's
  ends 782,000 km away, Europa's 439,000, Ganymede's 552,000 and Callisto's 346,000. Away from Jupiter's system they cost nothing. The moons do not feel them themselves.
  Values, uncertainties and what they do to orbits: `docs/galilean-gravity.md`.

- **Mars's moons, Phobos and Deimos** (from model 7 on, `small_moons.rs`), are not integrated: each goes along a path fitted to JPL's mar099, 0.08 km from it on average and at most
  0.22 km from 1900 to 2150, and pulls only on the craft. The massive bodies and their checkpoints are what they were, bit for bit. Before each step the
  integrator is held to half the time in which the craft could reach either moon, so it steps over neither.
  A flight that stays more than 270,000 km from Mars is model 6's to the last bit. Neither has ordinary orbits, but a craft can keep near them. The path, its error and those flights: `docs/mars-moons.md`.

Left out on purpose:

- **The shapes of Phobos and Deimos**, and their pull on Mars. Each is a sphere of its mean radius, 11.1 and 6.2 km, to hit or to pass. They are drawn with their real shapes, whose ground is up to 3 km above or below that sphere.
- **Jupiter's moons beyond J2 and C22.** Nothing more is measured well.
- **Earth, Mars and Venus beyond degree 18, Mercury beyond 16.** After 30 days at 300 km this leaves 8 km (median; at most 27) at Earth, 26 at Mars (one orbit that keeps
  repeating over the same ground: 2,400), 8 at Venus (23) and 2 at Mercury (13), compared with degree 70. More would make every low orbit slower.
- **The Moon beyond degree 50.** It leaves 1.5 km (median; at most 4) after 30 days at 100 km altitude and 6.5 km
  (at most 18) at 50 km, compared with degree 120.
- **Earth J3/J4 and Earth's tesserals on the Moon, and Moon J3/J4 on Earth.** Each is
  under 50 m per century.
- **The Moon's C22 and higher terms between Earth and the Moon.** They move the Moon
  by 100–200 km per century. However, with the IAU libration model they made the Moon
  worse against DE441: shifting the prime meridian by 0.01° moves the Moon by 50–90 km.
- **Tides and asteroids.**

The measurements are in the header comments of `src/physics/solar-system.ts` (the body
data, `MASSIVE_BODY_FIELDS`), made with the TypeScript physics before its retirement.

## Launch vehicles and the ascent (`src/mission/plan.ts`, `ascent.ts`, `vehicles.ts`)

Not used by any mission yet. Part three switches the campaign over. Until then, every
mission, score, digest and leaderboard entry is unchanged.

**Plan format 2.** A plan can carry a staged vehicle: `lowerStages`, listed in firing
order, sit below `spacecraft`, which is the top stage. Every burn names its `stage` and
an engine of that stage. `separations` lists times at which the active stage is dropped,
along with whatever propellant it still holds. On the wire, burns and separations form
one time-ordered list of actions. At equal times a separation comes before a burn; any
other order is refused, so each plan has exactly one string. The format's limits are 6
stages, 8 engines per stage, 200 burns and 5 separations, and the decoder is fuzzed.

Plans are written in the format they carry. `makePlan` picks the lowest format that can
hold the plan (`requiredFormat`), so a one-stage plan is still format 1, byte for byte.
Every shared link and every stored leaderboard plan therefore keeps its exact string,
along with any key made from it, and an older build still opens it.

**Staging in the simulator.** The active stage is the lowest one remaining.

- A burn draws on the active stage and cuts off when that stage's tanks are empty, at
  mass = (stages above) + (its dry mass).
- At a separation the mass becomes exactly the wet mass of the stages above, which have
  never fired. The integrator restarts there, as it does at burn boundaries: there is one
  `propagate` call per stretch between separations.
- A plan without separations runs the very same single call it always did.
- A separated stage simply stops existing. It is not tracked.
- `ReplayResult.stages` reports, for each stage, the propellant used and left, the
  delta-v (rocket equation over its real mass change, with everything above it as
  payload) and the separation time.
- Validation codes: `burn-stage`, `burn-spans-separation`, `separation-last`,
  `separation-before-insertion`, `action-order`, `stages`.

**Start kinds.** A `launch` start with no `ascent` field is the free delivery to the
parking orbit, as before. `ascent: 'vehicle'` is a vehicle launch: the lower stages fly
the ascent analytically and the flight starts at insertion. The stage that reached orbit
keeps what it has left, and the spacecraft never fires during the ascent.

**Ascent model** (`ascent.ts`, header for details):

- *What it is.* A planar point-mass ascent: vertical rise, a pitch-over kick solved so
  that orbital speed is reached at the insertion altitude (at most 185 km; higher orbits
  coast up to apogee and circularise), then a gravity turn.
- *What it accounts for.*
  - Gravity, from the integrated g sin γ; the climb is reported separately.
  - Drag in an exponential atmosphere, with CdA scaling as liftoff mass^(2/3).
  - Nozzle back-pressure.
  - A steering loss where a low-thrust upper stage must hold level flight.
  - Earth's rotation. The target is |v d − v_pad|, so the along-track component helps
    and the cross-track component costs.
- *What the losses depend on.* Thrust-to-weight, target altitude and vehicle size.
- *Body data.* Constants are per body (`ASCENT_BODIES`; the Moon has no atmosphere).
- *Determinism.* It is deterministic: exact operations, `dmath`, `exactLn`, and a new
  `exactExp` built from + − × ÷ alone. Its outputs are pinned in `test/ascent.test.ts`.
  Changing the constants changes replays, so it needs a `PHYSICS_MODEL` bump.
- *Assumptions.* No winds, no throttling, no optimal steering, and one drag scale and
  one back-pressure fraction for every vehicle. Parallel boosters are given as their
  serial equivalent, and fairings are counted with stage 1.

**Validation** (`test/ascent-validation.test.ts`; cited data in
`test/fixtures/launch-performance.json`). The sources are Wikipedia figures, which are
secondary, and the stage data is approximate. The Electron's stage masses are estimated.

| Point | Published kg | Model kg | Model/published |
|---|---|---|---|
| Falcon 9 LEO 28.5° | 22 800 | 24 323 | 1.07 |
| Falcon 9 GTO | 8 300 | 9 778 | 1.18 |
| Atlas V 401 LEO 28.5° | 9 797 | 7 258 | 0.74 |
| Atlas V 401 GTO | 4 750 | 4 315 | 0.91 |
| Ariane 5 ECA GTO (Kourou) | 10 865 | 11 145 | 1.03 |
| Soyuz-2.1b Baikonur 51.6° | 8 670 | 10 730 | 1.24 |
| Soyuz-2.1b Baikonur 98° | 7 030 | 9 180 | 1.31 |
| Soyuz-2.1b Plesetsk 72° | 7 730 | 10 046 | 1.30 |
| Electron LEO / 500 km SSO | 300 / 200 | 286 / 195 | 0.95 / 0.97 |

**How well it fits.**

- *Absolute payloads.* Within −26 % to +31 %. Soyuz comes out optimistic; its fairing
  and the boosters' large sea-level thrust loss are not modeled per vehicle. Atlas comes
  out pessimistic in LEO, because its single-RL10 Centaur has very low thrust-to-weight.
- *Inclination and site trends.* Within 3–6 %:
  - Soyuz at 98° relative to 51.6°: published 0.81, model 0.86.
  - Vostochny relative to Baikonur at 51.6°: published 0.99, model 1.00.
- *Where it does not fit.*
  - The published few-percent advantage of higher-latitude sites for polar orbits is not
    reproduced.
  - The GTO/LEO ratios are off by 10–23 %. They depend on the upper stage, and possibly
    on LEO figures that are structural limits.

**Scoring quantity.** `ReplayResult.totalDeltaV` is the ascent's delivered delta-v plus
`deltaV`, the delta-v flown after insertion. The per-stage breakdown is in `stages` and
`ascent`. No mission is scored on it yet: `evaluate` still uses `deltaV`.

**Rules.** `rules.vehicle = vehicleLaunch(lowerStages, [lo, hi])` fixes the vehicle bit
for bit (`checkPlanConformance` code `vehicle`) and allows a band of parking altitudes.
The ascent time, downrange angle and circularisation stay at their defaults. A mission
without a vehicle refuses extra stages and vehicle launches. `rules.launch` /
`fixedLaunch` work as before.

**Catalog** (`vehicles.ts`). All entries are approximations:

- Falcon 9 and Atlas V 401 (medium, two stages).
- Ariane 5 ECA (heavy, with a hydrogen upper stage).
- Soyuz-2.1b.
- Electron (small).

Use `withSpacecraft(vehicle, spacecraft)` to put a spacecraft on top. `SOLID_VEHICLES`
holds an all-solid example, Minotaur V (approximate), kept out of `VEHICLES` so the
pinned ascent cases and the payload calibration are unchanged.

### Direct injection (plan format 3, `ascent: 'direct'`)

No parking orbit: the vehicle burns from liftoff straight into the departure conic, as
a stack of solids must. It adds no constant and changes no existing code path's
arithmetic, so `PHYSICS_MODEL` is unchanged and every existing result (golden digests,
pinned fixtures, the ascent golden hash, the campaign suites) is bit-identical.

**Propulsion flags.** `Engine.restartable` and `Engine.throttleable` are optional
booleans, absent meaning true. `throttleable: false` means the engine cannot be shut down
once lit and burns to depletion (a solid). `restartable: false` means it fires once in the
whole flight, the ascent included. `SOLID` gives both flags. A plan that sets any flag to
false is format 3: format 2 plus one flag byte per engine. The rules they bring:

- A parking orbit refuses a stage that cannot shut down at orbital speed, and a
  circularisation burn (for targets above 185 km) by a stage that cannot restart.
- In flight, a non-restartable engine fires in at most one burn (`engine-restart`), and
  never again once its stage was lit in the ascent.
- A non-throttleable engine's burn must last at least the stage's full propellant divided
  by that engine's flow (`engine-throttle`).

**What the player specifies.** The start is `{ kind: 'launch', site, params, ascent:
'direct' }` with exactly five params, `[launchTime, azimuthDeg, c3, injectionAltitudeM,
flightStartS]`:

- the site, liftoff time and inertial azimuth, as for a parking orbit;
- the target C3 = v² − 2μ/r in m²/s². It is negative for an ellipse: about −2.04 km²/s²
  puts the apogee at lunar distance (`c3ForApoapsis`). It is positive for a hyperbola,
  with v∞ = √C3;
- the injection altitude, where powered flight ends (150-2 000 km);
- `flightStartS`, the declared start of the free flight. It is the earliest time of any
  burn or separation and must not come before the computed burnout (`launch-burnout`).
  It exists so that plan validation stays static. The flight itself is simulated from
  the actual burnout.

**The model** (`computeDirectAscent`). It uses the same vehicle model, atmosphere,
integrator and gravity-turn pitch program as the parking ascent. The pitch-over kick is
bisected so that powered flight ends at the injection altitude, within 5 km
(`burnout.altitudeM` reports what was reached). The stages burn in order:

- A liquid stage shuts down when the energy reaches the target (`cutoff: 'target'`).
- A solid stage passing the target burns out anyway: the energy overshoots and no later
  stage is lit.
- If every lower stage runs dry first, the flight starts from what was reached, with
  `shortfall` reporting the gap.

Above circular speed the gravity turn lifts the nose, so the vehicle injects climbing.
The flight-path angle is reported, and burnout is generally not the perigee. The time and
downrange angle at burnout come out of the integration, not the parking orbit's fixed
540 s and 13.5°. `directInjectionState` maps the burnout into ICRF with the same
`launchPlane` and Earth-orientation model as the parking orbit.

Assumptions beyond the parking model's:

- Staging is instantaneous, and there are no fixed coasts between stages.
- The pitch program has one parameter, so expect the losses to be 100-300 m/s
  pessimistic for high-energy injections.
- The burnout direction is the model's own, of order a degree from a real trajectory.

**Rules** (`objectives.ts`):

- `rules.launchModes` (`['parking-orbit']` when absent, so every existing mission refuses
  direct plans with `launch-mode`).
- `rules.nonRestartableVehicle` (`vehicle-restartable`).
- `VehicleLaunchRule.direct`, giving `injectionAltitude` and `c3` bands (`launch-altitude`,
  `launch-c3`).
- Vehicle and spacecraft comparisons now include the flags, so a liquid copy of a solid
  vehicle is a `vehicle` mismatch.

### Hand-off: direct injection

**UI**

- *Build.* `start: { kind: 'launch', site, params: directToParams({ mode: 'direct',
  siteId, launchTime, azimuthDeg, c3, injectionAltitudeM, flightStartS }), ascent:
  'direct' }`, then `makePlan` (it gives format 3). Test with `isDirectLaunch`; with
  `isFlownLaunch` for either vehicle launch. `isVehicleLaunch` stays parking-only, so
  `planAscent` returns null for direct plans. Add a direct branch beside it.
- *What the player edits.* Site, liftoff, azimuth, C3 (or apogee through
  `c3ForApoapsis`, or v∞), injection altitude, flight start (default: burnout rounded up,
  for example 1 500 s for Atlas, 600 s for Minotaur). Engine flags go in the sandbox
  vehicle editor.
- *Launch feedback.* `computeDirectAscent(vehicleStages(plan), { gm, radius: referenceRadius,
  c3, injectionAltitudeM }, launchGeometry(site, t, az), ASCENT_BODIES.earth)` gives
  `achievedC3`, `shortfall`, `cutoff`, `upperStage` and `upperPropellant`, `burnout`
  (time, altitude, speed, flight-path angle, downrange), `losses` and `stages`. It costs
  about the same as `computeAscent`. Show "overshoot" when `cutoff === 'depletion' &&
  achievedC3 > c3`; for solids, payload mass is what tunes the energy.
- *What to chart.*
  - The departure conic: `departureGeometry(burnout, gm, R)`.
  - The aim error against liftoff time: `directAimError` over ±30 min. It shows the
    instantaneous window.
  - The windows from `directInjectionWindows` over the coming days. Flag `converged:
    false` and `azimuthAllowed: false`.
- *After a replay.* `result.directAscent` (with `launch.t` = the burnout), `result.stages`,
  `totalDeltaV`. Validation codes: `launch-params`, `launch-c3`, `launch-altitude`,
  `launch-ascent` (flight start), `launch-burnout` (in the replay reason), `engine-flags`,
  `engine-restart`, `engine-throttle`, `stages`, `format`.
- `simulationStartOffset(start)` returns `flightStartS` for a direct plan. The trajectory
  actually starts slightly earlier, at the burnout (`result.launch.t`).

**Leaderboard server**

- Nothing is needed for decode, validate or replay. `decodePlan` reads format 3, and the
  replay and digest are shared code.
- Format-3 plans hash the burnout into the digest; formats 1 and 2 are unchanged.
- `checkRules` requires a launch start, which direct plans are.
- Before a mission allows direct injection, check `SERVER_RULES` and the plan-size limits
  (format 3 adds 1 byte per engine), and give the mission a new version. No current
  mission allows direct injection, so the deployed server refuses every direct plan with
  `launch-mode`.

### Hand-off to part three

**UI**

- *Stage list.* Use `vehicleStages(plan)` to get the stages. After a replay,
  `result.stages[k]` (a `StageReport`) gives `propellantUsed`, `propellantLeft`,
  `deltaV`, `ascentDeltaV`, `separatedAt` and `droppedInAscent`.
- *Planning before a replay.* `computeAscent(vehicleStages(plan), { gm, radius,
  altitudeM }, launchGeometry(launchSite(id), t, azimuthDeg), ASCENT_BODIES.earth)`
  (`src/app/core-ascent.ts`) returns `AscentResult`, which includes `upperStage`,
  `upperPropellant`, `deltaV`, the `losses` breakdown and `stages[]`. It is the Rust core's
  ascent (the scored one) through the wasm export `ascent`, called synchronously on the
  thread's own instance once `installAscentCore` has made it (the page does at load, from
  the module it compiles once; null from `planAscent` / `ascentFor` until then). The editor
  calls it as the player drags altitude or azimuth to show upper-stage propellant at
  insertion; a few ms for the catalog vehicles, and the launch charts' sweeps run in
  `ascent-worker.ts`. `src/mission/ascent.ts` keeps only the model's description, types
  and `ASCENT_BODIES`.
- *Burns and separations.*
  - A burn needs `stage`.
  - A separation is `{ time }` in `plan.separations`.
  - `flightActions(plan)` gives the merged, time-ordered list.
  - `validatePlanIssues` and `stagingIssues(plan, firstStage)` give coded errors.
- *Plan construction.*
  - Build plans with `makePlan`, so the format is chosen for you.
  - A vehicle launch is `start: { kind: 'launch', site, params, ascent: 'vehicle' }`.
  - Check with `isVehicleLaunch(start)`.
- *Sandbox vehicle editor.* Edit `lowerStages` (start from `VEHICLES`) and `spacecraft`
  freely, subject to `LIMITS.maxStages`, `maxEngines` and `maxSeparations`.
- *Missions.* Done in part three: every campaign mission sets `rules.vehicle`, and
  `initialMissionPlan`, `launchFields` and the editor's `withLaunchRule` use its altitude
  band and `lowerStages`.

**The campaign references.** The per-site reference solutions
(`test/fixtures/campaign-solutions.json`) and the `CAMPAIGN_SITES` table in
`src/mission/campaign-sites.ts` are written by `scripts/gen-campaign-sites.py` from the logs
of the campaign reference solver. Each reference's total delta-v and time are stored in the
leaderboard's quantised units (delta-v rounded up to 0.1 m/s, time up to the whole second,
exactly as `keys` quantises them), so flying a reference scores exactly 10,000; the frozen
engine results (`core/ts/engine-full.vec.ts`, `engine-full-model7.json`) and the verifier's frozen answers
(`core/ts/lambda-parity.vec.ts`, `lambda-parity-model7.json`) pin every reference's flight and score. `parSite`, `sitePar`
and `loosestLimits` are derived from the table. Changing the references changes par and the
limits, so it needs new mission versions (see the release notes).

**Regenerating the campaign references** (issue #51). The solver
(`test/campaign-solve.test.ts`, strategies in `test/helpers/campaign-solvers.ts`,
tools in `test/helpers/campaign-solver.ts`) finds a flight for a mission from every offered
launch site on its vehicle: porkchop or flyby-chain search, departure planner and burn corrector
(`src/planning` on the core's propagator), the ascent model's parking-altitude choice, tuning
on the core's replay. The burns are designed for a flight without execution errors, then get the
trims that make the plan succeed with its burns' errors (`dispersion-repair.ts`); a flight of many burns
hours apart (`geostationary-passes`) has each burn designed on the flight so far instead. The errors have
the current model's sizes, and the hash of each burn's values stands in for its random seed, so solving can be repeated
(`test/helpers/hash-seeds.ts`). Each plan is scored as a player's finished flight with those seeds. The mission's file names the strategy and its parameters, the limit rules
and the sites not offered (`docs/mission-format.md`), so a new mission of a known type needs no code.
A mission can also offer variants (another launcher, spacecraft and so on), each solved and scored on its own;
the first is `geo-from-leo.comsat`, with a real comsat's mass and 425 N apogee engine, and a score that
counts only delta-v (`scoring`).
One command solves and rewrites only the solved missions' rows and fixture entries, plus
`core/data/mission-data.json` (every other mission keeps what is committed):

```sh
scripts/solve-campaign.sh lunar-orbit,mars-flyby   # or pnpm solve:campaign; no argument: every mission
CHECK=1 scripts/solve-campaign.sh mars-flyby       # solve, then only diff against the committed tables
REFLY=1 CHECK=1 scripts/solve-campaign.sh          # re-fly the committed solutions and diff
scripts/add-frozen.sh                              # after solving a new mission or variant: add its frozen CI answers (never changes one)
```

`SITES=` narrows the sites (the others keep their rows); logs go to `campaign-solve-logs/` (not
committed). The core is built twice when missions changed: first with the missions as their files
are, solved or not, to fly them, then with the result. A mission that has not been solved loads
only in the solver (`test/helpers/solver-campaign.ts`); the game and the data generation refuse it.
Re-solving an unchanged mission reproduces its committed plans and table rows exactly; a diff means
the mission, vehicle, physics or solver changed. The solutions are evidence of achievability, not optima.

**Leaderboard server**

- *Start kind.* `engine.ts` `checkRules` requires `start.kind === 'launch'`. Vehicle
  launches pass, because they are `launch` starts.
- *Delta-v used for scoring.* Done in part three: `evaluate` scores and keys
  `totalDeltaV`, and the server stores it.
- *New mission versions.* Done in part three. See "Release: launch vehicles" below for
  the versions, the measured sizes and the costs.
- *Integrator tolerance.* `SERVER_RULES` limits apply unchanged.
- *Physics model.* The ascent constants are part of the physics model: a change needs a
  `PHYSICS_MODEL` bump.

## Historical missions (`src/mission/historical.ts`)

View-only reconstructions of real gravity-assist tours, listed in the mission picker under
"Historical missions": MESSENGER (2004-2011) and Parker Solar Probe (2018-2024). Each is an
ordinary plan (format 3: a vehicle launch, the liquid upper stage's departure burn, a solid kick
stage burned to depletion, then one spacecraft burn per leg) flown by the unchanged physics.
Picking one loads the pre-built plan; edits are refused with a notice, nothing is scored, and the
leaderboard panel is hidden (the entry has no mission definition). A shared link opens as the
historical mission only if it carries the exact pre-built plan; anything else opens in Sandbox.

**Hypothetical missions** use the same mechanism for showcase plans that were never flown:
`hypothetical: true` in `HISTORICAL_FACTS` lists them under "Hypothetical missions" and labels
them "(hypothetical)" and "never flown". So far one: the Earth–Moon L1 station. Falcon 9 from
Cape Canaveral, the upper stage's translunar injection timed so the coast passes through L1
(3.3 days), a course correction of about 10 m/s for the injection's error, a 762 m/s insertion by the
6.5 t probe matching L1's velocity, then 60 days held there with daily trims on a 220 N thruster
(about 3.5 m/s in all, almost all of it in the first ten days, while the 300 km arrival error is
trimmed out; then millimeters per second a day, within about 3 km of the point). L1 is an equilibrium of the elliptic three-body problem, so the
Moon's eccentric orbit costs nothing; the trims fight the Sun and the point's instability.
`SOLVE_L1=1 pnpm vitest run test/l1-solve.test.ts` solves it (`test/helpers/l1-solve-run.ts`);
`test/historical.test.ts` checks the digest, the distance from L1 (`test/helpers/l1-point.ts`,
the map markers' L1) and the trim budget.

- **Vehicles.** `HISTORICAL_VEHICLES` in `vehicles.ts`: Delta II 7925H (Star 48B third stage)
  and Delta IV Heavy + Star 48BV, approximate public figures. Kept out of `VEHICLES` so the
  pinned ascent cases and the payload calibration do not change.
- **How the plans were made** (offline; nothing is solved at runtime):
  1. A patched-conic design with the historical encounter dates fixed
     (`test/helpers/historical-design.ts`): launch v-infinity, one deep-space manoeuvre per leg
     (MESSENGER's at the historical DSM dates), flyby B-plane angles (and, for Parker, periapsis
     altitudes and DSM times) optimised by multistart Nelder-Mead. The optimum is pinned in
     `test/historical-solve.test.ts`. For MESSENGER it lands close to the flown mission: C3
     16.4 km²/s², DSMs 318 / 216 / 73 / 251 / 179 m/s against the flown 316 / 226 / 72 / 247 / 178.
  2. The N-body realisation (`test/helpers/historical-solver.ts`): a launch whose parking plane
     holds the departure asymptote, the departure burns, then per leg a spacecraft burn corrected
     (planning corrector, then Newton on the full replay) so the next flyby has the design's
     B-plane point at the historical periapsis time. MESSENGER ends with a retrograde insertion
     burn into a 200 × 15 193 km polar-ish orbit at Mercury.
  3. `SOLVE_HISTORICAL=1 ONLY=messenger|parker pnpm vitest run test/historical-solve.test.ts`
     writes the design, whose burns are exact, to `test/fixtures/historical-designs.json` (encoded plan,
     achieved encounters).
  4. `REPAIR_HISTORICAL=1 ONLY=messenger|parker|l1-station pnpm vitest run test/historical-repair.test.ts`
     flies the design with the model's burn errors and navigates it leg by leg as the real missions
     were: before each trim or deep-space maneuver, what is left of the leg is solved again for the least
     Δv that brings position and velocity back to the design before the next encounter
     (`test/helpers/historical-repair-run.ts`). It writes the finished flight, seeds included, to
     `src/mission/data/historical-plans.json`. This costs about 70 m/s for MESSENGER and 15 to 35 m/s for Parker, most
     of it for the solid kick stage's error. `test/historical.test.ts` replays each plan and checks the
     digest, that every flyby is within a day of the historical date, that propellant is left, and
     MESSENGER's final orbit.
- **A physics or ephemeris change** changes these replays like any other: run step 4 again, and the solver first when
  more than the burn errors changed (the plan strings carry the physics model and data fingerprint).

## Flight-plan editor (`src/app/`)

The main page is the game's core loop: an editable mission plan, replayed live.

- **The plan is the source of truth.** Editor state is a `MissionPlan` (src/mission/plan.ts)
  in the one store (`store.ts`). Every edit makes a new plan; `replay-client.ts` sends it
  (debounced, newest wins, a long run is canceled by terminating the worker) to
  `replay-worker.ts`, which flies it in the Rust core (`core-engine.ts` `replayFull`: the
  scoring replay with the mission's options, or the sandbox's spheres of influence, `core/src/mission/sandbox.rs`),
  evaluates the mission's objectives there, and returns trajectory samples taken from
  inside that same replay. Nothing else
  computes a displayed trajectory. Long flights get a preview first: the same replay cut
  short (an exact prefix of the flight), then the full one.
- **Adapters.** `physics.ts` is the only module that imports `src/physics` (body data,
  constants and the Chebyshev evaluation of the core's chunks for drawing);
  `mission-layer.ts` is the only one that imports `src/mission` (plans, missions,
  objectives' conformance rules, launch geometry and the ascent preview); `core-engine.ts`
  is the only one that talks to the core's engine, `core-ascent.ts` to its ascent export.
- **Workers and the core.** The page fetches and compiles the core's module once
  (`core-module.ts`) and posts it to the replay worker, the chunk-pool workers
  (`worker.ts`, chunks for drawing), the launch charts' `ascent-worker.ts` and the planner worker (`planner-worker.ts`: the
  Lambert porkchop and flyby math stay TypeScript planning aids, their propagations run in
  the core through `core-propagate.ts`). A core that fails to load or run shows
  `core-failure.ts`'s notice and is reported (`core-report.ts`). The main thread also makes
  its own small instances of the module for the ascent preview (`core-ascent.ts`) and for nodes relative to the ground (`ground.ts`).
- **Nodes** (`nodes.ts`, pure): a maneuver node (time, prograde/normal/radial delta-v
  relative to a reference body, engine) is a view of a real finite `PlanBurn`: duration
  from the rocket equation with the mass at that point, centered on the node time.
  The app never shows that center as a time: a burn's time, shown or set, is its ignition (`PlanBurn.start`;
  `nodeTimeFor` turns an ignition into a node time, `parkedIgnition` does the reverse for a disabled node). A larger
  delta-v keeps the center, so the ignition moves earlier.
  Edits keep earlier burns bit-identical and later nodes' requested delta-v.
- **Nodes relative to the ground** (`ground.ts`, #214). The Frame select has "Earth orbit (non-rotating)" and, for bodies
  with a rotation model, "Earth surface (rotating)": prograde is then along the velocity over the turning surface
  (v − v_body − ω × r), as the path is drawn in the view "Rotating with a body's surface"; normal is r × prograde and radial
  out is prograde × normal.
  - *New nodes* added by hand start in the frame in view: over the ground in the view rotating with a body's surface, the
    body's orbit in its inertial view and in the one that turns with the Sun. The barycenter and two-body views have no node frame, and a surface seen from outside the
    body's sphere of influence means nothing there: the node then starts in the orbit about the body whose sphere holds the
    craft. Changing the view later changes no node. Nodes from the planner, links and saves keep their own frames.
  - *What it is in the plan:* an ordinary ICRF burn. The choice of the body is kept beside the plan like burn names
    (`ground` in storage, `&g=` in a link), never in its encoding, its replay or a submission. A link without it opens as
    an inertial node and flies the same.
  - *The axes* are taken where the craft would be at the node's time if this burn were not made, on the flight as known now.
    They do not move while the burn's own delta-v is edited, and are held during a drag.
  - *What is held* when the node's time or an earlier burn changes is the burn's direction in space, which is what flies; the
    prograde, normal and radial numbers are read again with the new axes. Changing the frame keeps the numbers instead, as
    between the other frames.
  - *"Ground speed after burn"* and the orbit after it are read at the burn's cutoff in the flight shown.
  - *"Stop relative to ground"* solves the whole finite burn that leaves the craft standing still over the ground at cutoff
    (Newton's method on the burn flown in the core, `newton.ts`), from the best estimate and the burn as commanded. It is one
    undo step, and is not solved again when something earlier changes: press it again. It says what orbit results, and how far
    that is from the height where an orbit keeps pace with the ground; a burn the tanks cannot supply, or that does not fit
    between its neighbors, is refused with the reason.
- **Missions** (`missions.ts`): sandbox plus the sample missions, flown in the real
  ephemeris world with their objectives and limits, starting with no burns.
  `missions.test.ts` holds the author's solutions (the UI never shows them).
- **Sharing** (`share.ts`): `#m=<mission>&p=<plan>` with the plan encoder; the working
  plan is also kept in local storage. Both carry the flight's clock and the seeds of the burns flown, so a reload or
  a link in mid-flight is the same flight, with no new draw (the save is written at each ignition and rewind, while
  playing, and when the page is hidden; the address cannot be written that late, so
  `left-address.ts` keeps what it should be for a reload). The replay digest is shown under the flight panel
  once every burn flown is known.
- Panels: `editor-ui.ts` (plain DOM, built once and updated in place from the store;
  helpers in `dom.ts`), events filtering in `events-view.ts`, editing actions in `editor.ts`.
- **Layout** (`layout.ts`): the map, between four bars: status (time, play, undo / redo, outcome) on top, the
  toolbar at the right, and the orbit at the time cursor as one line, the clock bar and the timeline below. Everything
  else is in a window over the map that a toolbar button (`tools.ts`, `toolbar.ts`) opens and closes:

  | Window | In it |
  | --- | --- |
  | Mission | picker, briefing, rules, objectives, score, submit |
  | Launch | start kind, site, liftoff, azimuth, parking orbit, what the launch costs |
  | Vehicle | the stack, stage by stage; the spacecraft |
  | Burns | burns and separations, the selected burn's values, "Aim for a flyby…" |
  | Transfer | the planner |
  | My readouts | only the numbers the player picked |
  | Orbit | every number about the orbit at the time cursor |
  | Target | a planet, a moon or a virtual orbit of your own to compare the orbit with: at launch and at the cursor |
  | Results | how the flight ends, evidence, Δv, share link; events; leaderboard |
  | Map | focus and frame, then folds: distances and times, flight path, orbit lines, nodes and Lagrange points, axes and planes, positions in the frame, date, performance |

  A window opens where it covers neither the body in focus nor another window while there is room (`float-geom.ts`
  `placeRect`), until the player moves it. What is open, where, and the folds (`folds.ts`) are remembered; "Tidy up"
  goes back to a first visit's arrangement (My readouts and Mission). Selecting a burn opens nothing; double-clicking
  one opens Burns. A window is 95% opaque unless its slider says otherwise, and no name on the map is drawn under one or under a bar
  (`coveredBoxes` in `main.ts`).
- **Readouts** (`readouts.ts`, `readouts-ui.ts`): one list of every number about the flight, with its name, group and
  how it is read from the state. My readouts shows the ones picked with Choose; the Orbit window takes its rows
  from the same list. They read what the Orbit panel and the replay have already worked out. Add a feature's
  numbers here, not as a panel.
- **Map colors and shapes** (`palette.ts`, with a legend next to the timeline): trajectory
  green up to now, purple ahead with no further burns, thin gray where the flight as planned goes, blue as planned from the
  first burn ahead on, inside a lighter blue error band, and a purple one around the coast while a burn is being tracked (see "What is ahead of now"); burns drawn thick in the color of the
  stage that flies them (S1 a muted taupe, as a launch spends it before the flight begins; S2 yellow, S3 periwinkle, S4 white, spacecraft orange) with
  the stage tag written on node and ignition / cutoff markers ("B1 · S2 end") and on timeline
  spans; events blue diamonds, closest approach amber, failures red and bold, separations
  teal ✂ "S1 → S2", plane AN / DN violet triangles, launch sites green squares (the only
  green on the map). Every kind differs by shape or text as well as color.
- **The flight's clock** (`flight.ts`, pure; `clock-ui.ts`, #202, #205). Two times, never mixed:
  - *Now* (`AppState.now`, mission time, null before the flight begins) is how far the flight has been flown. Only
    playing moves it: Space or the play button in the status bar, at the chosen warp, with the time cursor going
    along. It stops exactly at every ignition, where the burn can still be changed; playing on, or "Fire burn N",
    fires it. It also stops where the flight ends, an impact included, and waits while a flight is being computed.
  - The *time cursor* (`AppState.t`; the timeline, J, K, presets) looks anywhere along the flight and changes nothing.
    The bar above the timeline says how far it is from now and has "Back to now" (T) and "Rewind to here". New nodes
    go at the cursor, only ahead of now.
  - *The past is locked* (`pastChange`, checked on every edit in `editor.ts`): burns that have ignited, separations
    behind now, the launch, start and vehicle once the flight has begun, and an end of flight before now. Names
    can always be changed.
  - *Rewind* takes now back. Burns from the target on lose their seeds and get new errors when they fire again; burns
    cut off by then keep theirs. A target inside a burn goes to its ignition, not fired; one at or before the
    start gives a flight not begun. Rewinding is not counted or recorded anywhere.
  - *Undo* never crosses an ignition or a rewind: both clear the history, so no step can bring back, discard or reroll a
    seed. Planning steps between burns undo as before.
  - Reset plan and choosing a mission give a flight not begun; a link or save opens at its own now, paused; the
    transfer planner's changes keep now. Historical missions are finished flights, for viewing only.
- **Tracking: the best estimate** (`tracking.ts`, `estimate.ts`, `tracking-view.ts`, #206). When a burn cuts off, nobody
  knows its error. What the player sees is a best estimate (`ahead.ts` `bestEstimate(s)`, `AppState.replay`): the burn as
  commanded at first, closing in on the true path as the clock runs, inside a band that narrows.
  - *How fast.* The variance still open falls by d(ln f)/dt = −1/τ, with τ = 3 min × √(1 + d / 4,000 km) and d the
    distance from Earth, from when the first signal after cutoff has reached Earth. No ground stations. σ left, as a share of what it was at cutoff:

    | distance | τ | after | σ left | known after |
    | --- | --- | --- | --- | --- |
    | low orbit | 5 min | 10 min | 36 % | 45 min |
    | geostationary height | 10 min | 30 min | 23 % | 1.6 h |
    | the Moon | 30 min | 1 h | 36 % | 4.5 h |
    | 1 AU | 9.7 h | 1 d | 29 % | 3.7 d |

    Fitted to how soon launch providers and flight teams know (`docs/burn-errors.md`).
    The constants are in one place, `TRACKING` in `tracking.ts`. f falls in steps ("levels") of 15 %, and the flight is
    flown again only at a step; at 1 % of σ (level 57) the error counts as known and the flight shown is the true one.
  - *What it makes of an error* is the core's (`dispersion.rs` `estimate`): a Bayesian filter. The measurements so far add up to a
    noisy sum whose noise is a random walk from the burn's seed, and the estimate is the mean of the error given
    that sum. So the truth lies in the band as often as its width says, and neither the estimate nor the way it has moved
    tells which way the truth lies. It depends on the plan, its seeds and now alone: a reload or a link shows the same.
  - *No leaks.* The replay worker flies the true flight of the burns flown and keeps it (`Tracker`). The page gets the
    estimate, and of the truth two things: when each level is reached, and where the flight ends, read only by the clock so that it stops
    there (`flight.ts` `endMet`). The planner worker starts from the estimate too. The scored replay, the share link,
    the save and the server know nothing of tracking.
  - *What has happened.* The clock stops where the true flight ends, whatever the estimate said; a flight that is over is known
    in full. If the estimate ends (an impact) before now while the craft flies on, its levels go up until it does
    not. "Mission complete", submitting and the digest wait until every flown burn is known, or the flight is over; until
    then goals met are "met by the estimate".
  - *Shown:* the line in the clock bar, "estimated" instead of "actual" Δv in the Burns window, a purple band around the coast, and
    ± on closest approaches and on the craft's position. The band is drawn at the errors' bound, 3.46σ: everything that can
    happen. The ± is the 95 % range (19 of 20 flights end up within it, about 2σ), computed from the same flights
    (`pass.ts`: the covariance of the pass's angular momentum, put through the exact relation to the closest distance, so a pass
    near the body is not given an altitude below the ground). "(may hit)" appears from a 1 % chance on.
  - Looking ahead with the cursor tells nothing more; rewinding goes back to what was known then.
- **What is ahead of now** (`ahead.ts`, #203). One flight serves the map, the panels and the verdict: burns that fired fly
  with their errors as far as tracking has found them out, the ones ahead, with no seed yet, exactly as commanded. Three lines: *green*, flown, up to now;
  the last revolutions up to the cursor are bright, the rest dimmer, the more revolutions the dimmer, and a burn's thick arc as bright as the path it lies on (`splitPath`, `flownOpacity`);
  *purple*, from there with no further burns, always shown; *blue*, from the first burn ahead on. With no burn
  ahead there is only purple. The purple coast past an ignition is a reference line and cannot be picked. The replay
  worker flies the coast ('coast'), the flight ('result'), then the band ('band').
- **While a burn fires** (`cut.ts`, #216) purple is where the craft goes if the engine stops *now*: at ignition the orbit before the burn, at
  cutoff what the whole burn makes of it, and steadily from one to the other. Blue is the plan: the rest of this burn, then the flight after it, inside the band of
  the whole burn. The burn is flown as commanded, as nothing is known of its error before it ends. The purple band is every flight that stopping now
  could lead to (pointing error on the Δv given so far, the cutoff-timing error of a stop now, and what tracking has left open of earlier burns), so it
  grows into the whole burn's. Closest approaches, the verdict and Results stay about the plan, the burn completed.
  A run's result comes with the path at its own now; the page then asks the worker for later ones, one at a time ('cut', answered between two flights of a band), at most every
  50 ms and per 0.1 % of the burn, for the time the clock will show when it is drawn. It is built over several frames; a burn that passes in under 4 s goes without its band. Paused, it is exactly now's.
- **Nothing shown uses an error that has not happened.** Status, objectives and Results judge the flight as flown and
  label the rest "Projected". "Mission complete", and submitting, need every burn flown and known, the goals met, and now at the mission time
  (`flight.ts` `verdict`). Then "Submit score" appears under the Mission panel's score and beside the status bar's chip (`leaderboard-ui.ts`
  decides for these and the Results panel's button). An objective's mark (`objective-mark.ts`, one rule for the Mission panel and Results) is a blue dot ●
  while the plan or the estimate meets it, a green ✓ once it is done and known, and a red ✗ when it is not met (dimmed while projected).
  Goals turn green one by one (`objective-done.ts`), as `now` passes and never by looking ahead: a flyby once it is behind now and the burns before it are
  known; the Δv limit once no burn is left and all are known; an orbit's height and inclination then too, if every high and low point from the craft's present orbit to
  the end of the hold is within the limits; the revolutions once flown; the time limit with the last goal. Planning another burn takes back all of these but a flyby
  that has happened, and a rewind takes back whatever it undoes. The mission itself is complete by `verdict` alone.
  The words follow (`goal-text.ts`, for both panels; the core's detail strings are unchanged): a projected finish is a time still to come with the room left
  before the limit, revolutions are "1.5 of 3 so far; the third completes at …", Δv "will use"; "took" and "used" only once that is so.
  An orbit objective has a row for each requirement, height, inclination and revolutions held (`orbit-parts.ts`). "Held" is the core's
  own answer, so all rows are met exactly when the objective is. When it is not met, height and inclination describe one orbit: the one the
  flight ends in, after its last burn. When it is, they describe the stretch that met it.
- **Number formats** (`numfmt.ts`): one precision per quantity. Budgets, limits and totals in
  whole m/s; a single burn's Δv to 0.1 m/s; masses in kg (t from 100 t); site names shortened
  without their parenthetical, the full name in the title and under the site selector. The
  Launch window's first line says what the launch leaves for the flight and what it costs or
  saves in ascent Δv against the mission's reference launch.
- **Correcting the course** (the planner's "Correct course" tab: `course-ui.ts`, `planner-core.ts` `correction`, #207; also
  opened from the clock bar and from a flown burn). It works out *one* correction, from the best estimate, at the time
  the player picks; never several, and never from the true flight or an error still to come. Nothing is added before
  "Add this correction".
  - *What it aims for:* the passes the planning aids noted when they planned them (`aims.ts`: body, altitude, side, date), so
    nothing is entered again. They live beside the plan like burn names (`aims` in storage, `&a=` in a link) and are never
    part of its encoding, its replay or a submission; older links simply have none. With another stop after
    the pass, arriving on time is worth what being late would cost to make up, and the cost after the flyby is shown.
  - *What it shows:* the pass without and with the burn, each with its 95 % range; how much of the latter is tracking and how much the
    burn's own error; Δv, what is left in the tanks and under the mission's limit; and a table of later times with the Δv
    they would likely take (including what tracking will have found out by then) and the miss they would leave.
  - *When it says no:* the pass is on target already (no burn is offered), the burn would be smaller than the engine does
    accurately (under 2σ of its cutoff error), or it would hardly help yet because tracking does not know enough. Only the last can
    be added anyway.
  - A planned burn between now and the pass (a chain's burn after a flyby) is aimed again instead of adding another.
- **The flight as planned** (`profile.ts`, #351): what the burns would have produced had each gone exactly as commanded, to hold
  the flight against that is expected now, and to correct toward.
  - *What is kept* is the commanded plan, without seeds or clock, so no error past or to come is in it. "Use this chain" keeps
    it when every leg is in the plan; the player can keep the plan as it stands at any time, or forget it (Correct course, "The flight as
    planned"). Kept under way, the burns flown are in it with what tracking knew of them then. Firing burns, corrections and edits
    leave it alone. It lives beside the plan like the aims (`profile` in storage, `&r=` in a link: a few characters while the
    plan still has its burns), and is never part of its encoding, its replay or a submission.
  - *A flight under way without one* (an older link) gets it from the plan's burns flown as commanded, if that goes by the passes its aims
    name (`meetsAims`). If it does not, burns have been added or changed since, and Correct course says that it can't be worked out.
  - *Flown* once in a worker of its own (`profile-keeper.ts`, `profile-worker.ts`, `profile-flight.ts`), which ends with it; the path
    sent to the page has 8,000 points at most.
  - *On the map* (`profile-map.ts`; Map window, "Flight path" has the switch): a thin gray line under the flight's own, a ring at
    each planned pass ahead, and a thin line from it to the pass expected now, whose label says how far off plan it is. The next pass, the one
    picked and those of the body in view are named. Each pass is placed relative to its body at its own time, so being late does not
    look like missing; in the frame of what the body goes around too, where the way between the two shadows below is what being late looks
    like. (In a frame further out the planned pass is put beside the body as it is at the expected pass.) A click on a ring gives the numbers and leads to Correct course for that pass.
  - *The planned ship* shows when the ship has to be where: a pale dot where the flight as planned is at the time cursor, with a line from it
    to the ship at that same moment. A ring's popup has "Look at this time" and that of the pass expected now "Look at its planned time", which move the time cursor (and
    nothing else) to the planned time of the pass: the planned ship is at the body then, and the ship still short of it, or past it. The gap closes as the burn is edited, also
    while it is dragged. Its label says how far away the ship is, and within a few days of a pass how early or late it is there: "yours is
    110,000 km ahead, 4 h early at Earth". That time is always the pass's own (`timeOff` in `profile-view.ts`), from the same numbers as the rest;
    between passes only the distance is given, since being late means nothing there. "Ahead" and "behind" are said only where the way from one to
    the other lies along the flight (`shipOff`); else it is "away". It is hidden with the planned line's switch, before and after the planned flight, and when it
    would lie on the ship.
  - *Shadows of the passed body* (`body-shadows.ts`) show where on its orbit the pass is, in the frame of what the body goes around (a planet in the
    Sun's, a moon in its planet's): a filled outline in the body's color where it will be when the ship comes by ("Earth when you pass · 9 h late"),
    and a dashed gray one where it was planned to be, the place to match. The best view is the body in focus, a few million km across, in the Sun's
    frame, with the time cursor at the planned pass: the body is on the dashed one then. The places are true, from the ephemeris; the outlines are as large as the body
    or 20 px across, whichever is more, and two that lie on each other are one mark, which still says how late. Shown for the next pass, the one picked, the one the cursor is at and
    those of the body in focus when none of these is one of its own (a year later a planet is passed at nearly the same place). Without a planned flight only the expected one is there.
  - *The numbers* are readouts (group "Planned pass"): height, side, time and incoming speed, planned and now. On plan means as good as a
    correction would make it: the height within 5 % or 10 km (`flownTolerance`), the side as closely, and the ship leaves for the next stop as
    planned (`pass-leaving.ts`). For that last one the velocity it leaves with relative to the body, and the start from another place that being early
    or late gives it, may be off by no more m/s than a pass at the edge of the height allowed (or a thousandth of the body's own speed, if that
    is more). It does not count when the next planned pass is made all the same, nor after the last pass, where only going into orbit or flying on does.
    A pass like that is labeled "9 h early, leaves 240 m/s off plan".
  - *The aims stay the targets* of Correct course; a planned pass without an aim noted is offered as one. The burns after a corrected pass
    are not worked out again: the list of passes shows which are off plan then, and says to fly past the body first and correct for the next
    one after it, which aims the chain's own burn there again.
- **Planner** (`planner-ui.ts`, a window over the map; the map, its gizmo, the clock and
  the keyboard shortcuts keep working around it, and Escape in it closes it):
  porkchop heatmap (viridis, contours, Type I/II boundary, real-date axes), launch opportunities into a plane containing the
  departure asymptote, an inserted departure node, refinement by the differential
  corrector, and flyby chains (the Flyby chain tab, below). "Use this chain" adds
  the burns the design needs, the departure and one after each flyby, and no corrections: there is nothing to correct
  before a burn has been flown; with a capture at the last stop, that burn too. Work runs in `planner-worker.ts` (logic in `planner-core.ts`, pure helpers in `transfer.ts` and
  `porkchop-view.ts`); `planning-layer.ts` is the only module that imports `src/planning`.
  Everything it changes is an ordinary node; reported closest approaches come from the
  scoring replay. A burn put in the plan is brought into view on the map; a result for an earlier version of the plan
  says so and offers to work it out again.
  - *The plots* (`porkchop-plot.ts`; pure parts in `plot-zoom.ts`): the Transfer porkchop and a chain's plot per leg are one
    component, so they work alike. It owns the canvas, axes, dot, gestures and the steps back; the tab supplies what is drawn
    (`PlotPicture`), what the dot can be on, what the label says and how far the axes go (`PlotHost`).
    - Click: put the dot there, on release. Pointing shows beforehand where it would land (a ring) and, in a label, the dates
      and values there. Drag the dot, or use the arrow keys on it (a cell of the Transfer plot, a day of a chain's; 10 with Shift), to move it.
    - Drag anywhere else: zoom to a box. Escape gives up any drag.
    - Wheel: scrolls the window, over the plots too. With ⌘ or Ctrl held, or a pinch, it zooms about the pointer. What it does when it
      begins to turn it does until it rests for 200 ms (`WheelTurn`), so a zoom does not run on into scrolling.
    - Drag with ⌘ (Ctrl on other platforms) or Shift held, or with the wheel pressed: move along.
    - "Zoom out" goes one step back (a box, a move, or the wheel however often it turned), "Reset zoom" to where the plot began. They
      show in the plot's corner when there is something to go back to.
    - All of this but the dot is `PlotAxes`, which the map of orbits has too (below).
  - *Zooming the porkchop:* the picture there is moves at once, at its own dates; the
    range on screen is computed again as the wheel turns, or once it rests (150 ms) if planet positions have to load. Zooming
    stays between liftoff (or the clock, once the flight has begun) and the mission's time limit, 1950 to 2500, 4 days to 6 years
    an axis (or twice the range set). The chosen transfer keeps its own dates and values at any zoom.
- **Windows** (`float-window.ts`, geometry in `float-geom.ts`, look and controls in `window.css`): one kind of window
  over the map, for every panel (`layout.addWindow`). It is dragged
  by its title bar, resized, collapsed, made more or less see-through, kept on screen, and remembered. Windows are gray;
  color is for the flight. New windows use `window.css`'s variables (spacing, type sizes, surfaces, edges) and its
  `ui-` controls.
- **Flyby chain tab** (`chain-editor.ts`; what each plot covers and shows in `chain-plot.ts`; grids and the rules
  below in `src/planning/chain-grid.ts`): bodies picked from chips, then one porkchop per leg,
  departure date across and flight time up (gestures: "The plots", above). The dot moves by whole days, except on the
  free-flyby line (below). The label by the
  pointer is worked out for just the dates a click would choose, not read from the grid, whose cells can be days apart. The
  plotting area is square at every window width.
  - Its parts take any body with others around it, not only the Sun (`src/planning/system.ts` describes one from the body list, `system-view.ts` has its
    words, units and map axes; `ChainEditor`'s third argument). The tab itself still always shows the Sun's. What was set for the planets in days counts in
    *ticks* elsewhere, which are to the innermost useful moon what a day is to Mercury (30 minutes at Jupiter), and allowances in m/s go by the system's `speed`.
    A member is worth a flyby when a pass at a fifth of its own orbital speed turns a ship by 5° or more: at Saturn Rhea, Titan and Iapetus, not Mimas,
    Enceladus, Tethys or Dione. One tilted over 30° to the others' plane, or going around the other way, has no lines on the map of orbits and is in no
    suggested route, since both take the orbits as circles in one plane; the search for dates uses real positions and takes it. `test/planning-system.test.ts` runs all of it about a made-up star and its giant planet.
  - No pass is planned below a body's lowest safe altitude (`minFlybyAltitude` in `src/planning/bodies.ts`): a list for most planets, Titan, Pluto and Triton, and for any other
    body 25 km or 2% of its radius, whichever is more, or clear of its atmosphere (the Moon 35 km, Io 40, Europa 35, Ganymede 55, Callisto 50). Mercury's is 50 km and Titan's 1,525, clear of its
    atmosphere at 1,270; `test/planning-system.test.ts` checks that no body's is at the surface or inside its atmosphere. The search, the routes, a capture's periapsis, the last stop without a capture (500 km, or this where it is higher)
    and the orbit a departure is priced from (200 km, or this) all go by it. A lower pass typed in Refine, Correct course or “Aim for a flyby…”, or remembered from an older plan, is kept and said to be too low (`low-pass.ts`).
  - Stops are reordered by dragging a card's grip (`stop-drag.ts`), or with the arrow keys on it. The launch
    keeps its date, legs whose two bodies are still neighbors in the same order keep their flight time and
    settings, and other legs start over at their Hohmann time (`moveStop` in `chain-grid.ts`).
  - A flyby date is one leg's arrival and the next one's departure, so the plots are linked. Up and down
    changes that leg's flight time, and later stops move along keeping theirs. Left and right moves the
    launch on the first leg; on a later leg it moves that flyby by making the leg before it longer or
    shorter, and the launch stays put.
  - A resonant return has a fixed flight time: it gets a panel with its ratio and crank and no plot.
    Moving the flyby after it moves the return as a block, and the nearest earlier leg that is not
    resonant changes length.
  - The tab opens with Earth, Venus, Earth on the first dates after the mission's start on which that can be flown
    (`opening-chain.ts`: five launch windows that come back every 8 years less 2.4 days; looked at over 1950 to 2100, every one can be flown).
  - With a flight open that passes other planets, it opens with that flight instead (`flight-chain.ts`): a shared link, a saved plan or one made with the other tools. Its stops are read from
    the replay's closest approaches and crossings of spheres of influence. A pass counts when its closest point is within a quarter of the body's sphere of influence, or within five of its radii where that is more
    (one chance crossing in sixteen comes that near; the farthest pass of two tours of all the planets was at 0.15). A flight that stays at a planet ends there, with the orbit it is in as the capture, and if it leaves again the tab says when.
    - Each leg is the resonant return or the Lambert arc (revolutions, branch, way round) between the two dates whose v∞ at both ends is nearest the flown one (`src/planning/flown-leg.ts`). Beyond 5% and 50 m/s it is not what was
      flown: that leg is not drawn, and says that it is not one arc and whether burns or another body's pull made it two. There is no total then.
    - A planet's pull brings a ship to its closest approach sooner than a straight line at v∞ would: hours at the Earth, 4 days at Jupiter, 9 at Neptune. A chain made of a flight takes that into account at each stop (`headStart`), without which
      the leg from Jupiter would leave 1.3 km/s slower than flown. A search for dates drops it. On the two tours v∞ agrees with the replay to 2.5%, dates to 2 hours (returns in resonance; the others are exact) and heights to 100 km for passes under 1,500 km and about a tenth for higher ones, or a fifth for one that hardly turns the ship.
    - It follows the flight until the chain is changed. Then the chain is the player's: nothing replaces it, and "Show your flight" under the stops puts the flight's back as one Undo step. Changing the chain never changes the flight, and
      "Use this chain" is off while the chain is the flight itself; for a chain that leaves before the flight's clock it says to rewind.
    - Nothing is worked out before the tab is opened. Then the page asks for the planet positions around the stops first, so that the map, the Tisserand Graph and the tables do not wait for those of the plots, and it
      evaluates the chain itself: the planner's worker would need a copy of the positions for all of it.
  - The panel at the top left has three views, with a tab for each over them: Chain (the top-down map), Routes and Tisserand Graph.
    "Enlarge" is for the Tisserand Graph only: another view has its usual size, and the Tisserand Graph is as large as it was on the way back. Enlarged, the tabs share a line with its own controls (in a narrow window those are right under them),
    and it scrolls away with the rest of the tab, which is under it: the stops, the plots and the results.
  - The Tisserand Graph tab, over the pinned map (`PassMap` in `pass-map.ts`, math in `src/planning/tisserand.ts`)
    puts a map of orbits in its place: closest to the Sun across, farthest up. Every planet from Mercury to Pluto has its
    lines there, in its color: all orbits on one line meet that planet at the same v∞, the number on it. The planets of the chain, and those the pass can
    reach, are clear, the others faint. The axes go by orbital speed (−1/√r), so that the inner planets get two thirds of the map and Pluto is still on it,
    and are the same for every chain. "Enlarge" makes the map as large as the tab, with twice as many lines; the results and the plots are then a scroll down.
    The legs are points, from their real solutions. The thick line is every orbit the flyby looked at can leave on, as a pass keeps v∞: from the
    planet's real position and velocity then, so a leg flown and a return are exactly on it (`test/planning-tisserand.test.ts`); as far as one
    pass at the lowest safe altitude turns, and thin beyond. White dots are returns to that planet; a click adds the pass and its resonant leg.
    A leg whose orbit is off the map (closer to the Sun than it goes, or farther, or a path that escapes) has its number at the edge, with an arrow that way: on the left at its
    true farthest distance, on top at its true closest, in the corner when it is off both ways (`laid` in `pass-map-view.ts`). Several at one place move apart along the edge, and off any point that is on the map.
    Pointing at one gives its real numbers and why it is off; a click chooses its orbit, except that of a path that escapes, on which no leg can be planned. Zoomed in, these numbers are still at the edge of the whole map, so they
    are in view only when that edge is: at the edge of what is in view they could not be told from orbits that are on the map, a move away. Legs as explored and the steps of "Explore" do the same.
    Thin lines join the legs in order, each in the color of the planet passed between them, with an arrowhead: all the orbits that pass goes through as it turns v∞ from the one leg's to the other's (`turning` in `tisserand.ts`, 65 points a pass),
    so each runs along that planet's line of equal v∞. Where that leaves the map the line goes to the number at the edge. Once the map has been still for 0.4 s, a light runs along the lines that are new, in order and in 4 s or so at the most, and along one
    pass when its line or the leg after it is pointed at; then nothing moves (never for a player who asked for reduced motion). The lines take no clicks.
    Diamonds are the other planets the line reaches, in the chain or not, each at the orbit that meets it slowest; pointing at one
    says the v∞ there and whether one pass is enough, and a click makes it the next stop. A leg's number says which leg it is; a click chooses its orbit. Leaving the first
    stop, the line is the launch's: every direction, no returns, and no flyby needed. Each of these looks for dates at once, and is one Undo step with them.
  - **"Explore"**, beside the choice of the pass to look at, is for trying things out on that map with no destination, no dates and no search (`Explorer` in `explore-map.ts`, math in `src/planning/explore.ts`).
    It begins with a planet alone. A click on any orbit that meets it leaves on that orbit; diamonds are the slowest way to each other planet. From then on the map is about the planet just
    reached, at the v∞ it is met with: white dots return, diamonds go on, and so does any place on the thick line (when the orbit meets several planets, the row under the map asks which).
    - The steps stay on the map as numbered points and under it as a row of planets; a click on either goes back there, and "Step back" takes back the last change, that one too. Under the map: v∞ and time so far, and the launch's v∞ and C3.
    - Zoomed in, the view stays after a step when all that can come next is in it; otherwise each axis moves, or shows more, no farther than that takes (`fitView`). So it does when exploring begins or ends.
    - Planets are on circles in one plane, so a step takes no time and the next line begins exactly where the last one ended. A pass turns no more than its lowest safe altitude allows.
    - A planet not passed yet may be wherever it is needed. One passed before moves on at its own rate, so its diamonds are the orbits on which it is there; with none in reach of one pass its diamond is hollow and says how far off it is, and can be taken anyway.
      An orbit crosses a circle twice, so all ways to fly the steps that meet the planets are kept (`Way`), and the time shown is that of the shortest: it can change with a later step.
    - The chain, its dates and the plan are not touched; "Explore" again shows the chain, and what was explored is kept until the page is left. "Find dates" looks for dates for the steps as the Routes tab does for a route
      (same workers), and only when there are some makes them the chain: one Undo step. With none it says why and all stays.
      It looks first for dates on which every leg is near the orbit picked for it, also farther away, and only when there are none for the cheapest, as the Routes tab does (`TourAim` in `chain-search.ts`).
      Two orbits are compared as the map shows them, by the speeds of circles at their closest and farthest distances (√(μ/r)): the two differences added, as part of that speed at the closest distance explored, are the miss
      (`orbitMiss`), which is the same in any system. Near is up to 0.1 for every leg (`NEAR_ORBIT`): the map has planets on circles, and Mercury is really a fifth nearer or farther. Up to there a miss costs the search little, so the cheaper of tours about as near wins.
      A leg may go around up to twice more on its orbit when that takes no longer than two years of its slower planet (`lapsOn`): the orbit is the same, and a planet that is not there at first can be there then.
      For Earth, Venus, 3:4 Venus, 2:3 Venus, Mercury, Venus explored with its last legs at 0.25 × 0.74 and 0.25 × 0.73 AU, departures of 2028 to 2032: cheapest 4.74 km/s with those legs at 0.45 × 0.94 and 0.45 × 1.00 AU;
      near 4.40 km/s with them at 0.25 × 0.75 and 0.25 × 0.80, each after two more revolutions (which the search for the cheapest does not try). Other years take up to 1.5 km/s more.
      The status says which of the two it was: that every leg is near, and which go around more often; or that these are the cheapest and the orbits differ, with each leg's orbit beside the one explored (`explored-text.ts`).
      On the map the legs as explored then lie faintly behind those found, joined to them by dashes. They are kept with the chain as a planned leg's v∞ are: other dates leave them, another stop or leg setting takes them away, and Undo brings them back; while exploring they are hidden.
      Once the tour as explored would end after the planet positions do, the map's text says both dates: only faster ways can have dates then. When even the least flight times do not fit, "Find dates" says so at once and does not search.
  - Any other point of that map is an orbit too, best where the lines of two planets cross. Pointing says its period, the v∞ at each planet it meets, and whether
    the pass looked at gives it. A click chooses it, and the row below lists the legs it can be (`leg-choice.ts`): between two stops that are neighbors already, or with
    one or two new stops. "Plan this leg" puts that in the chain and searches for the dates whose real leg comes closest to those two v∞.
    When the pass before gives another v∞, the dates before it change; an orbit that does not meet the stop looked at is offered with
    both its planets as new stops. Asked and found are shown together (while it looks, the map says so; when the dates are others than those found, it says what they give "now"): planets on circles in one plane are an estimate, and at Mercury they are often 1 km/s apart or more.
    Aiming only chooses dates: every cost shown is burns.
  - **Capture with a planet's moons** (`moon-editor.ts`; map `moon-map.ts`, words and goals `moon-view.ts`, by hand `moon-hand.ts`), in the same tab, wherever a planet has a moon worth
    a flyby: for a plan whose flight arrives there ("Capture with its moons…"), or after a chain (the last stop's "moons" choice). Nothing in it names a planet: the moons, axes, goals and colors come from
    the body list, and `moon-view-made-up.test.ts` runs them about a made-up giant. All the useful moons' lines are on one map of orbits; each dot is the orbit after a stop.
    - That map and the Tisserand Graph are one control (`OrbitMap` in `pass-map.ts`, drawn by `pass-map-view.ts`), so pointing, the keys, "Enlarge" (over the picture, at the right), the waiting state
      and the text under it are the same in both. So is the room it has in the tab (`map-room.ts`): enlarged, it scrolls away with the goal, the list, the stops and the results, which are under it. The progress bar is in the footer, in room that is always there, so that nothing changes its size or place as it comes and goes.
    - It zooms and moves by the porkchops' own gestures (`PlotAxes` in `porkchop-plot.ts`), in the space of its axes (−1/√r), so what is under the pointer stays there; from the whole map to 40 times closer.
      Its "Zoom out" and "Reset zoom" are signs (− and ↺) in the row over it, beside "Enlarge": over the picture they would cover marks. Their room is kept, so nothing moves as they come.
      A plain wheel scrolls the tab. Zoomed in, a body's lines come in finer steps of v∞, into which the usual ones go (`levelsIn`: as many as the map's height has room for, only those in view), the axes have marks in even steps
      (`ticksFor`), and a body's name is on one of its lines when the place it has on the whole map is out of view. What the arrow keys go to is brought into view. The view stays while dates change and between the two sizes; another system begins with the whole map. Each host (`PassMap`, `MoonMap`) gives it points, lines, the ways between the orbits flown and a goal (`MapLayers`; a way looks the same in both: thin, in the color of the body passed, with an arrowhead and the light that runs along it;
      a tour's follows the pass's curve where that leads to the next orbit, and is straight where burns made the change), the words, and what a click does. `/controls.html` shows it with fixed data.
    - "Find a tour" searches; "Build by hand" shows every pass that can come next, as dots on the map (larger: less still to spend; hollow: a dead end) and in a list, with a picture of the pass under the map.
      A stop can be chosen again, taken out, or given a date or lowest altitude, and "Find the rest" goes on from the passes picked. What is still to spend does not know the time left, so that is shown beside it.
    - Costs are burns, as a range: what flying a tour has taken, against what the search has (`likely` in `moon-types.ts`). After flying, what it took is shown with what was searched for.
    - Passes of moons need the flight worked out with `rtol` 1e-12 from the launch on. A chain that ends at such a planet is flown so from the start; for another flight the change, and where it moves the arrival, is said first and asked.
    - Tours are searched and flown in a planner worker of their own, so that another planner job does not end one that takes minutes.
    - A flown tour is kept beside the plan (`kept-tour.ts`), undone and saved with it, but is never in the plan or a link: its burns are one line in the burn list and one band on the timeline. The plan it makes is also saved as the flight as planned (`profile.ts`). What counts as coming by a body, and as the same pass at another time, goes by the body's own orbit (`pass-scale.ts`): moons come round in days. One not flown yet is kept in the browser for that flight.
    - Radiation is not modeled.
  - The Routes tab lists whole sequences in the map's place (`route-list.ts`), each on real
    dates. It works in two steps:
    1. Which sequences to try (`src/planning/routes.ts`: about 0.3 s for up to 3 flybys, 1 to 2 s for 4, 4 s for 5). This knows no dates:
       planets move on circles in one plane, a pass turns no more than the lowest safe altitude allows, and same-planet
       returns buy more turning. It does solve for a planet passed before being there again; without that, energy alone
       suggests routes that no date can fly. "Leave at v∞ up to" limits only this step: on real dates a route may leave faster, and is listed all the same. There are
       no deep-space maneuvers, so tours that need one are missing.
    2. Dates for every one of them: the search "Search dates" does, with the same departure to look around, range, time limit and capture,
       and farther once when nothing can be flown. The list then goes by the total Δv found, cheapest first (alike: in the order of step 1), with those that have no dates last.
       No number of step 1 is shown.

    A click makes a route the chain on the dates listed (one Undo step), with no other search. Before its dates are found it is searched as the chain is,
    and the row takes that answer. The list starts over when what it was asked with changes: the ends, the limits, the range, the capture, the mission's start and end, or a departure the player sets.
    The departure of a route taken from it is none of these (`route-finder.ts`). A chain that would leave before the mission starts is looked for from its start on.
    Both steps run in up to four workers of their own (`route-dates.ts`, `route-worker.ts`), a route to whichever is free, so they neither wait for nor cancel the planner's jobs.
    The workers have no physics core: they read the planet positions the page has built, a copy each, and are ended when the list is done or the tab closes.
    A search is told how far the positions go, so its answer does not depend on the worker.
    Three cores are left to the page, the planner and the physics. The whole list for Earth to Jupiter, v∞ up to 4 km/s and up to 4 flybys (13 routes; Chromium on 12 cores;
    memory is the page's process at its most, about 0.8 GB before):

    | workers | whole list | memory |
    |---|---|---|
    | 1 | 14.6 s | 1.0 GB |
    | 2 | 8.6 s | 1.2 GB |
    | 3 | 6.9 s | 1.3 GB |
    | 4 | 5.6 s | 1.5 GB |
    | 6 | 4.8 s | 1.8 GB |

    1.5 s of each is step 1, which is one job. The dates found are the same with any number.

    Step 1 orders by departure burn plus the burn to just stay at the end, with allowances (`COST`) for time, flybys, further
    planets, eccentric orbits, and meeting a planet on one again. They come from Earth to Jupiter routes (departure v∞ up to 4 km/s) run through `optimizeChain` (the search before the one below, which finds better)
    on real dates, one search for each of nine two-year launch windows, starting 2027 to 2035, with half the samples the app takes (departure plus flyby burns, km/s):

    | flybys | v∞ out in step 1 | windows with every flyby high enough | best | median |
    |---|---|---|---|---|
    | Venus, Earth, Earth | 3.1 | 9 of 9 | 3.9 | 4.2 |
    | Venus, Venus, Earth | 3.6 | 9 of 9 | 4.3 | 5.5 |
    | Venus, Earth, Venus, Earth | 2.9 | 8 of 9 | 3.7 | 4.2 |
    | Venus, Earth, Venus, Venus | 3.3 | 9 of 9 | 4.6 | 5.5 |
    | Mars, Earth, Earth | 3.9 | 9 of 9 | 5.3 | 5.8 |
    | Venus, Earth, Mars | 3.3 | 7 of 9 | 6.2 | 15.2 |
    | Venus, Mars, Earth | 3.5 | 9 of 9 | 5.1 | 7.0 |

    (Mars, Earth, Mars, Earth never got below 16, which is what the allowance for meeting such a planet again is for.)
    A direct flight takes about 6.3. So those by Venus and the Earth are worth a search in most years; those that need Mars as
    well as Venus mostly are not, and are tried last.
    "Use this chain" flies these chains too, returns to the Earth and passes of Mars included (#317).

  - "Search dates" (`src/planning/chain-search.ts`, in the planner worker) looks at every departure within so many years of the one there is (2; 0.1 to 10), in even
    steps of 2.5 to 16 days by the planet, and at flight times from a third of a leg's Hohmann time to two years or more beyond it, whatever the range.
    That least time is no limit for a ship a giant has flung: Voyager 2 took 21, 16 and 6% of the Hohmann time from Jupiter to Saturn, Uranus and Neptune. So from the first stop on that can turn a ship onto a
    hyperbola (the speed of a circular orbit at its lowest safe altitude is more than its own about the center: the four giants about the Sun, none of Jupiter's moons) the least is half the time straight from orbit to orbit at
    escape speed (`flungTime`). A planet all of whose flights are long has longer steps, 1/25 of the shortest. Earth, Jupiter, Saturn, Uranus, Neptune in 1977 is found so, in about Voyager 2's times. A chain's cost is a sum over legs and over
    pairs of legs that meet, so the best way on from every leg is found once, from the last leg back (dynamic programming), and the best eight of each
    two months of departures are then made exact with `evaluateChain`: a little for all, more for the best 30, and all the way for the best 6. All the way means that the local search
    (Nelder-Mead) is begun again from where it stops until that gains nothing: where a burn is nearly nothing or a pass is just high enough the cost has a crease, against which it stops early.
    The crank angle of a resonant return is searched along with the dates (-180° to 180°).
    A wider range looks at all a narrower one does, and the chain there is counts too, so neither widening nor pressing again ends worse. (Without the chain there is, a wider range ended at most 4 m/s worse in 48 trials of ± 0.5, 1, 2 and 5 years.) Pressed
    again it looks around the same date as before. In a mission with a time limit the last arrival is within it. When nothing within the range has every flyby high enough it looks twice as far, once;
    and if there is nothing there either, it says which pass is too low and what to try, and leaves the dates alone.
    Over 13 chains and 6 starting dates 2026 to 2033 (the first dates of a new chain can be flown in 12 of 78):

    | search | can be flown | time each (Node, one core) |
    |---|---|---|
    | before: 4,000 random samples, ± 60 days (as it came) | 38 of 78 | 0.03 to 0.45 s |
    | before: the same, ± 730 days (its most) | 66 of 78 | 0.03 to 0.46 s |
    | now, ± 1 or 2 years | 78 of 78 | 0.17 to 1.0 s |
    | now, ± 5 years | 78 of 78 | 0.5 to 1.9 s |

    With the faster legs and the longer steps (Node, one core; planets on two-body orbits, so that no positions end):

    | chain, departures | before | now |
    |---|---|---|
    | Earth, Venus, Earth, Earth, Jupiter, 2028 ± 2 years | 0.97 s, 5,887 m/s | 0.93 s, the same |
    | Earth, Jupiter, Saturn, 2035 ± 2 years | 0.49 s, 6,390 m/s | 0.63 s, the same |
    | Earth, Jupiter, Saturn, Uranus, Neptune, 1977 ± 1 year | 5.0 s, 6,752 m/s, 40 years | 2.4 s, 6,520 m/s, 13.7 years |
    | Earth, Venus, Earth, Earth (2:1), then Jupiter to Pluto, 2028 ± 2 years, some 170 years long | 28 s, 4,015 m/s | 10 s, 4,017 m/s |

    Over 32 chains with Jupiter or beyond in them (8 chains, 4 starting dates) none came out worse, and none took over 0.2 s longer.

    How near to the cheapest it comes: against the same search with finer steps and far more of everything (10 to 50 s each), over 23 chains of four to six stops with four
    starting dates each, ± 2 years, it is more than 10 m/s above it in 15 of 92, more than 50 in one, and 53 at most.

    Earth, Venus, Earth, Earth (2:1), Jupiter with a capture at 2,000 × 5,000,000 km, from 2026-03 with ± 730 days, came to 18.3 km/s with a pass too low; now 4,466 m/s, leaving 2026-09-10, as found by hand before. With
    the crank held at 0 it is 8.2 km/s.
  - A chain with a flyby too low is said to be that in place of its cost, with the pass named, and "Use this chain" is off. A dot can still be dragged there.
  - Color is the whole chain's Δv (its burns, below) with the dot there, on one scale for all plots, or that leg's departure
    v∞ alone ("This leg only"). A green outline marks dates within
    the total Δv budget with every flyby high enough, hatching a flyby that is too low, and a cross the
    cheapest cell. Each cell agrees with `evaluateChain` at its dates, including the branch chosen for legs
    with revolutions, any number of them (`test/planning-chain-grid.test.ts`).
  - A pink line marks free flybys (v∞ in equals v∞ out), faint where a flyby of the chain is too low. Each plot's line is
    about one flyby (`lineFlyby`): the one its leg leaves, or for leg 1 the one it reaches; so every flyby has a line, and
    with a single flyby both plots show it. There is none in leg 1 before a resonant return, which is free on any date.
    The burn changes by some 100 m/s a day, so whole days nearly always miss the line: within 7 px of it (`free-flyby.ts`)
    the dot goes to where the chain itself, not its grid, has no burn, one axis on a whole day and the other part way
    through one. It does not snap where a flyby is too low. Off the line, and with the arrow keys, that fraction of a day is
    taken out again (`Stop.free` in `chain-editor.ts`).
  - A plot zooms by itself, from 21 days to about 4 years across, on whole-day grids. Its dot may be left
    out of view, to look for other dates; when the dot moves (also because another leg changed), the plot goes to it. The Zoom
    buttons set all plots.
  - The grids run on the page, at most about 10 ms per frame, from the ephemeris chunks it holds; solved
    legs are remembered, so a drag redraws the other plots from a few new ones. They cover 1950 to 2500.
    Date search and "Use this chain" use the planner worker's evaluation of the same dates.
  - The top-down map is pinned over the tab, and each leg's row has the close-up of the pass at both its ends
    (`chain-views.ts`; the pictures are `flyby-view.ts`'s). They are drawn on the page, from the chain at the dates shown, in
    the same frame as the plots, so they follow a drag. Their scales go in steps (`steadyExtent`), so a planet keeps its
    size while its pass moves; a very distant pass is off the picture and says so. While planet positions load they
    show the earlier dates dimmed.
    It zooms as the plots do (the same `PlotAxes`: drag a box, ⌘ or Ctrl + scroll, Zoom out and Reset zoom), up to 60 times: on a map with Pluto on it the planets near the Sun are a few pixels apart.
    Four or more dots that close together have one label, their numbers ("1–11"); zoomed in, each has its name.
  - A close-up is in the pass's own plane (the one of v∞ in and out), to scale, turned so that the planet's motion about the
    Sun (or whatever the chain goes around) is up, and seen from the side that has the Sun on the left (`passFrame`). So passes
    can be compared: a closest approach in the upper half is ahead of the planet and takes speed off, one in the lower half is
    behind it and adds some, which for a pass without a burn is the sign of *Speed vs Sun*. The dashed line is the planet's
    orbit. Its motion is mostly not in that plane: the arrow is as long as the part that is, and the angle is under
    *Numbers*. A motion straight through the picture has no arrow, and north is up. A tour of moons uses the same pictures.
  - Cost is always burns: the departure, each flyby's burn at periapsis, and the arrival (`totalDv`). The table's Total, the
    footer's *Whole chain*, the plots, the search and the budget are all that one sum.
  - A flyby has two numbers, under the same names in the burns table and the close-up: its *periapsis burn*
    (`periapsisDv`), which is what it costs, and the *v∞ change* this makes (`mismatch`), which is larger (Oberth effect)
    and is only shown. The table also has the v∞ at every stop.
  - The flybys' table also has the speed each flyby gains or loses relative to the body the chain goes around (*Speed vs Sun*,
    *Speed vs Jupiter*; `speedGain` in `chain-results.ts`): |v| at the start of the leg that leaves less |v| at the end of the leg
    that arrives. An unpowered flyby has the same v∞ in and out, so this is what shows how much it helps. A periapsis burn's
    effect is in it. It is only shown.
  - A flyby that is too low is charged for the burn at the lowest safe altitude (`flybyBurn` in `src/planning/flyby.ts`): deeper
    down the formula gives ever smaller burns, down to next to nothing inside the planet. The search also adds
    a steep penalty (`lowPenalty`) that no total shows, so that it ends on dates that can be flown where there are any.
  - The last stop is flown by, or captured into an orbit (`capture-orbit.ts`): circular, or an ellipse given by its
    periapsis and apoapsis altitude, which starts loose (up to about ten times the body's radius, and at a giant planet, where that still takes thousands of m/s,
    to where the burn is within 600 m/s of the loosest: 3.4 million km at Jupiter) because that is much cheaper. The
    periapsis is at least the lowest safe altitude and the apoapsis inside the sphere of influence. The capture burn is then the
    arrival's burn in every plot, search and total. The choice belongs to whichever stop is last; at another body the altitudes
    stay if they are possible there, and otherwise become that body's defaults. Under them is what the burn takes and what the ship has left for it after the
    departure and the flybys' burns (`leftForCapture` in `chain-remedy.ts`), in red when that is less.
  - "Use this chain" (`chain-flight.ts`; its report is `chain-flight-view.ts`) works on a copy of the plan and flies each leg in the
    scoring replay before the next. The first leg is the departure, corrected. Each later one gets one burn, solved in
    `leg-solver.ts` (the `leg` job): the smallest that gives the pass asked for, over several times to fire it and with the time of
    arrival free. *When* matters most after a resonant return: soon after
    the flyby a burn there moves the next pass along one line only, and the other direction takes hundreds of m/s, but weeks later a few
    m/s do both. *Free arrival* matters most at Jupiter, whose own pull brings a ship in weeks before the date of a
    chain that meets the planet's center: holding the date would cost hundreds of m/s. A burn the chain has at a flyby is fired there.
    *What a day costs* is whatever the rest of the chain takes from there (`src/planning/chain-rest.ts`): from the passes as flown, the later dates and
    crank angles are fitted again for the least burns, with each planet's own pull in the arrival times. That can be nothing, or some 400 m/s a day where
    the flyby is already as low as it may be, and so turns the ship no further. Each leg is aimed at the date that takes the least with the rest, and at the
    altitude and side of the pass that fit that date; so the passes flown can differ from the chain's. Where two ways to fly a leg are close, both are
    flown on to the next stop, and the cheaper is kept.
  - In the sandbox a launch vehicle's upper stage flies the departure and is dropped a day later; a stage that reaches orbit nearly empty
    is dropped before it, also when the spacecraft itself then flies all of it (Falcon 9 under the 23 t kick stage has 150 m/s left). When no one stage has enough for the departure, two share it: the upper stage burns out and is dropped a second later
    (`splitAcrossSeparation` in `nodes.ts`, as in the Burns window), and the next one finishes, if it has enough for that and for the chain's burns after it. The
    `split` job works out both burns together, as long as they are: a small engine finishes in most of an hour, on the way out, and takes 1.3 to 1.8 times what was
    missing. It first finds the pair that leaves as the chain does for the least of the second burn, and then the pass, by small changes of the v-infinity it leaves with. The report says
    which stage flew how much of the departure; when it is still too little, it adds up both stages. The report opens with how it ended, which is always in view: the orbit or pass reached with the burns against those planned, or what failed and what is in the plan. It says which stage flies which burns. When the ship cannot do the chain it says which part is
    short, with both numbers, why an upper stage does not fly the departure (it burned out in the ascent), and what would fly the chain (`chain-remedy.ts`): the smallest
    change of vehicle and spacecraft presets for the chain as it is, and the tightest orbit of a round, higher apoapsis that this ship, or else another preset, has enough for.
    With both, the lighter ship and its looser orbit come first, with why it cannot keep the orbit asked for, and then the ship that can.
    Only when neither exists does it offer to fly past, and only when that cannot be flown either does it say that none can. A small engine's long capture burn is counted with what it loses:
    0.04 x² of it, x its length over √(rp³/GM), no longer than x = 4 (flown at Mars and Jupiter with the small probe: 0.014 to 0.034). Each has a button that
    changes the ship, the capture or both, with the plan as it was before the chain; flying it is another click.
  - The orbit does not come back to the height it was captured at: with a long burn at a flattened planet, and with moons and the Sun
    pulling at it all the way out and in, its next periapsis was up to 800 km lower at Jupiter, and at Ganymede a loose orbit hit the ground. So
    the last leg is flown again, aimed as much higher as that was too low, until the arrival (with the burn) and the next periapsis are
    both safe and the latter is about what was asked (`arriveAt` in `chain-flight.ts`). It takes 0 to 46 m/s more in the cases
    tried. One that stays too low is not put in the plan. Only the first turn is looked at.
  - It aims the last leg at the orbit's periapsis and adds the capture burn there (`capture` in
    `planner-core.ts`): a finite burn of the active stage's main engine, solved in the scoring replay for the apoapsis as flown
    (about Jupiter the two-body orbit at the periapsis is millions of km off, since the planet is flattened): the smallest
    burn that does it, before or after the closest approach. Which way the orbit points is left free. It is an ordinary node. When the propellant or the thrust is not enough, the legs are still
    put in the plan, without the burn, and the report says why.
  - **Captures with the help of moons** (`moon-search`, `moon-next`, `moon-fly` in `moon-job.ts`; no window yet): an arrival at any body with moons,
    a small capture burn, then passes of the moons down to an orbit about the planet or one of them. The planet and its moons come from the body
    list (`src/planning/moon-system.ts`), so a made-up system works the same (`test/planning-moon-capture.test.ts`).
    *Searching* (`moon-capture.ts`, `moon-tour.ts`) is patched conics with the planet's flattening and the Sun's tide, which on the first large orbit can
    drop the ship into the planet. A pass counts its burn, a price per day, and the corrections it should take (`wear` in `moon-value.ts`, from tours flown).
    Unless a periapsis is asked for, a last orbit about the planet keeps clear of the moons' own.
    Each way to begin (moon, way in or out, size of the first orbit) is searched by itself, so more of them never give a worse tour. Tours are looked for within 90 %
    of the longest time, as flying takes longer; when the moons save nothing in that time but would in twice as long, the answer says how long to allow (`longer`).
    What a tour should take is a range (`likely`): burns, corrections and what a long capture burn loses, times 1 to 1.9, from tours flown.
    *Picking passes by hand* is `moon-choice.ts`: what can come after a pass, and why a chosen one is refused.
    *Flying* (`moon-flight.ts`) puts real burns in the plan, one correction between passes at most, each solved in the core through the next
    pass to the one after; where the tour cannot be followed it searches again from where the ship is. The last orbit is flown on for a year, and a flight that goes by the planet or a moon lower than its lowest safe altitude anywhere is not handed back as done (`orbit-lasts.ts`). A flight that is late may go on to 15 %
    past the longest time, and one with no cheap way on spends what is left, but for 100 m/s. One that still does not get there gives way to the next tour. One that gets there for over 1.5
    times what was searched is shown (`finished` in the progress), the tour is flown again, up to twice, begun a hair differently (which way on is taken hangs on the last digits, so each is another draw), and the cheapest is the answer; if that is dear too, it says what most of it went into. Where just a capture is asked for, a burn at the highest
    point after the first moon lifts the orbit by as little as makes it last. The answer says what is left, and when no
    tour gets there, how far the best one came, and whether time, propellant or the geometry stopped it. The plan needs a tolerance of 1e-12 from launch: with a looser one the replay leaves the tour.
  - The tables (`chain-results.ts`) are filled from the same chain in the same frame. In a tab at least 980 px wide they
    are beside the map, which is then a square at the top left, and scroll by themselves; in a narrower one the same
    element is at the end of what scrolls (`arrange` in `chain-editor.ts`).
- **Ephemeris scheduling**: a small pool of `worker.ts` workers (`chunk-pool.ts`, sized from
  `hardwareConcurrency`) builds chunks from the checkpoint assets, any date 1950-2500 (the one from 2100 on is loaded only when a date needs it),
  in parallel; `schedule.ts` (pure) picks the view chunk, coverage requests from the
  planner, warp look-ahead, neighbors, the flight span and a small prefetch, and evicts
  the chunks farthest from the view under a memory budget (smaller on small devices). For a Sandbox flight of decades the same
  workers build for the replay worker, from the flight's far end (`feed`): `docs/long-missions.md` has what long flights cost and how good late positions are.
- Missions: the campaign from `src/mission/campaign.ts` (one JSON file per mission, format in
  `docs/mission-format.md`) plus Sandbox; a mission fixes the
  spacecraft and start rules (`checkPlanConformance`); a loaded plan that does not conform
  opens in Sandbox with a notice.
- **View settings** (`view-settings.ts`, `view-ui.ts`, persisted): how much is drawn after the last burn
  (auto: to the end of an escape, three revolutions of a closed orbit with the rest faint; or 1 / 3
  revolutions, a chosen time, everything; display only, the replay and its digest are untouched), ascending /
  descending nodes (`plane-nodes.ts`, pure: sign changes of the out-of-plane coordinate on the replayed
  trajectory, refined on a cubic Hermite) against the reference body's equator or a body's orbital plane,
  the rotation-axis and plane-disc overlays, and one distance convention for the whole UI (`units.ts`:
  altitude by default, or radius from the center; the Sun always from its center). Altitude means one
  thing in every layer (launch, replay events, impact and atmosphere thresholds, objectives, planner,
  UI): distance from the body's center minus its reference radius (`referenceRadius` in the body data,
  the equatorial radius its gravity field is referred to, e.g. 6,378.1366 km for Earth; the mean
  radius for bodies without a field). The mean radius is used only for drawing.
- **Timeline** (`timeline.ts`; its scale and what the window follows in `timeline-scale.ts`, pure): two lanes that share no
  hit areas. The marks above: burns, clustered ticks, and separations as teal scissors marks (drag the mark itself to move it,
  Escape gives the drag up; click to select, double-click to edit). The ruler below, with an adaptive axis in the time
  display's form, is where the *playhead* (white, the time cursor) is dragged; a press on the ruler brings it there, and nothing
  on the ruler can edit the plan. "Now" (green) is another line and is not dragged. Focused, the playhead goes by the arrow keys
  (a pixel, with Shift ten), Page Up / Down (a tenth of what is shown), Home and End.
  It zooms about the pointer (wheel, pinch) or the playhead (buttons), with fit presets and an overview strip when
  zoomed (drag its box by any part of it, or press beside the box to bring it there). A zoom or a pan stays where it is put: a button at the edge brings the playhead back when it is out of view, and
  the window follows only when the time itself changes. The zoom controls only what the timeline shows.
  Its top edge (`resizeEdge` in `dom.ts`) is dragged to make it taller, up to a quarter of the browser window; a double click
  on the edge goes back to the usual height, which is also the least, and focused it goes by Arrow Up / Down, Home and End
  (`timeline-height.ts`, pure). The ruler keeps its size: the room goes to the marks, which get larger, and those too close
  together for one row spread over rows above it instead of merging into one. The height is one setting for every flight
  (`sendit.timeline.height.v1`); a small browser window shows less of it and keeps the setting.
- **The flight length** (`flight-end.ts`, `flight-end-drag.ts`, pure): the plan's duration (replayed and scored) is set
  at the end of the flight, by the flag "Ends 10d 00h 00m" at the right of the timeline. Drag it back to shorten the
  flight: the scale stands still. Held past the edge the flight grows, faster the farther out, and the scale with it.
  Nothing is flown until it is let go, one step to undo; Escape gives it up. A click opens a popover (`popover.ts`, which
  the calendar uses too) with the exact length, ÷2, ×2, Max and the mission maximum. When the timeline is zoomed to a
  part without the end, the flag is still there and a drag shows the whole flight. A flight that ends by itself before
  its planned end (an impact) has its scale end there, marked "Ends early", and the flag says "Planned end". A flight
  begun cannot end before now, and historical flights are view-only.
- **Separations as flight actions** (`nodes.ts`): a separation drops the active stage at a time you
  choose ("Separation at cursor", or "separate after" a burn), with whatever propellant it holds; burns
  after it are fired by the next stage, and each burn row carries its stage chip (S1, S2…, SC). A stage
  that runs dry separates by itself, and that separation is listed like any other. The transfer planner
  offers to split a departure the active stage cannot complete ("Split across a separation": the stage
  burns what it has, separates a second after cutoff, the next stage flies the rest in the same
  direction).
- **Vehicle panel and Sandbox vehicle editor** (`vehicle-ui.ts`, `vehicle.ts`): the stack bottom to top
  with masses, engines, thrust-to-weight at ignition and each stage's delta-v with everything above it;
  before a replay what the ascent leaves each stage and what the nodes ask of it, after it what each used
  and has left. Read-only in a mission; in Sandbox a full editor (presets, a spacecraft alone delivered
  free to orbit, add / remove / reorder stages, masses and engines), every change undoable.
- **Launch feedback** (in the Launch window): the ascent's required delta-v and its breakdown, which stage
  reaches orbit and what the upper stage has left at insertion (or why the vehicle cannot reach the
  orbit), and two charts of upper-stage delta-v left against parking altitude and against azimuth (with
  each azimuth's inclination and the site's range-safety corridor), computed in `ascent-worker.ts`. Tap
  or drag a chart to set the value. The score's delta-v is the total: ascent plus everything flown after.
- **Orbit panel** (`orbit-ui.ts`, maths in `orbit-elements.ts`): the state and orbit at the time cursor
  about the dominant body or a pinned one, in the shared node plane. The elements are *osculating*: the
  two-body orbit matching the position and velocity at that instant, which drift in an N-body flight;
  where the replay knows the real next apsis it is shown alongside. The status bar's orbit (Pe, Ap, i)
  and the free-orbit start preview come from the same code (`orbitAbout`, `osculating`).
- **Time display** (`timefmt.ts`, persisted with the view settings): every point in time is shown as
  mission elapsed time (T+ from liftoff or the plan start), UTC (past the last IERS Bulletin C it is a prediction,
  which its tooltip says) or TDB, chosen in the Map window or by tapping the time under the timeline or in the status bar
  (MET ↔ UTC). In the Burns window's list a click goes T+ → countdown to ignition → UTC instead (`burn-countdown.ts`): the
  countdown is that list's own form, from the flight's now, over T+ everywhere else; changing the time display ends it.
  Durations are never converted. Exceptions: the status bar's second line and the node editor's
  "Absolute / Mission elapsed" row show the other form on purpose, and the transfer planner and the liftoff keep
  calendar dates (UTC, or TDB in TDB mode; before 1972 TDB), the planner with T+ alongside.
  `e2e/times.e2e.ts` audits the rendered text in every mode.
- **Setting a time** (`time-field.ts` TimeField, on `part-field.ts`; `time-parts.ts`, pure: what is shown, which part is where, steps;
  `calendar-popover.ts`): one control wherever a point in time is set: liftoff, the start of a free flight, burns and
  separations (to 0.1 s), the time cursor, and as days the planner's and the chain's dates. The part picked in the
  value (day, hour, minute …; Left / Right for the next) is the step of −, +, Arrow Up / Down, the wheel and a drag of
  the label, ten of it with Shift; months and years are the calendar's. Or type any form `parseTime` reads; without a
  suffix a date is on the clock shown. Showing a time, switching the clock and focusing a field never change it, and a
  step keeps what is too fine to be shown. A planner day begins at midnight of the clock shown, so in UTC about 69 s
  after the TDB one; a stored midnight of either clock reads as the same day on both (`timefmt.ts` DAY_SLACK).
  With precision `clock` the same field sets a time of day alone (the Sun-synchronous preset's node, in local solar
  time): hours and minutes that go round at midnight, no calendar, whatever clock the app shows.
- **Setting a length of time** (`duration-field.ts` DurationField, on the same `part-field.ts`; `duration-parts.ts`,
  pure): the flight length (at the end of the timeline, above) and the time drawn after the last burn (Map window). It reads `10d 04h 30m` and is stepped by its parts as a time is. A number typed alone is days;
  `parseDuration`'s forms ("2d 4h", "36h", "01:30:00") read too. At its least or its most it stops and says so, and
  what is too fine to be shown is kept.
- **Setting a number** (`number-field.ts` NumberField, on the same `part-field.ts`; `number-parts.ts`, pure): azimuth,
  parking orbit, target inclination, the elements of a start in orbit, masses, and the planner's parking inclination;
  the virtual orbit's numbers and its number of ships; as the box alone (`compact`) engines, a stage's masses, the altitude
  and side angle of a pass, and the altitudes of a capture orbit; and how far Search dates looks, in years. The unit stands in the box. The
  digit picked in it is the step (a click on the tenths makes it 0.1), ten of it with Shift and a tenth with Alt, as with
  the Δv rows; Tab, or a click on the name or beside the digits, marks the whole number, to be typed over, with or without the unit. An
  entry that is no number says so and changes nothing. It stops at its limits (the launch corridor, the mission's
  parking band, the dry mass, a virtual orbit's other end) and says so. Digits too fine to be shown are kept. A run of steps is one step to undo.
  Commas between thousands (35,786 km) are read where the app writes them; elsewhere a comma is a decimal one.
  A held − or + goes on until it is let go or the pointer slides off it, also when what it changes moves the button (`tuner.ts`, #304).
- **Dropdowns** (`select-list.ts`): every `<select>` opens the app's own list, not the browser's. The `<select>` keeps the
  options, value, label and `change`; presses and keys that would open the system menu are taken over for the whole page
  (`ownSelects`), and one shared list is shown in the top layer, inside the window, dialog or popover the dropdown is in.
- **Map labels** (`label-layout.ts`, pure; `labels.ts` applies it): priority by kind, raised for the
  selected item and for items near the time cursor in time; labels never overlap each other or sit on a
  globe (a marker over a planet gets its name outside the disc with a leader line); markers within a few
  pixels (more on touch) collapse into one cluster ("Burn 1 +2") that fans out on a tap; items far in
  time from the cursor fade; markers behind a body are drawn faded, without a name (the selected item and failures keep
  theirs), and are not tappable. A marker whose name is hidden is still tappable (the map picks within 28 px on touch).
  A moon whose orbit is under 28 px in radius on the screen is left out (`far-moons.ts`): no name, no dot, and a click there gets its
  planet. The focus, the target and the center of the frame always stay.
- **Which apsides are marked** (`apsides.ts`, #234): always the next apoapsis and periapsis after the time cursor (with the cursor inside a
  burn, the first ones after that burn), the first ones after each burn still to be flown and after the selected burn, and the
  selected and locked ones; of the body whose sphere the craft is in. The others are all marked while the flight lists up to 40
  events; above that, two fewer for each further event, the last of the flight first, down to none at 60. So a drag from a
  low orbit to a high one never makes them all appear or vanish at once. The choice is made again only when the cursor passes
  an apsis or the start or end of a burn. The two after the selected burn are named before anything else, clear of the gizmo (`label-layout.ts`, prominent).
- **Markers during a drag** (`live-events.ts`, #223): while a node is dragged, apoapsis, periapsis, closest approaches, sphere
  crossings and an impact or atmosphere entry after its burn are found on the page, on the preview's samples as they land, by
  the core's own rule (a sign change of r · v), so they move with the line. The core's events replace them on release: the same
  ones, within a few hundred meters, or a few kilometers days into a flight low over the Moon, where a preview flies less of its
  gravity (`rough-preview.ts`). Only bodies whose events could be listed are looked at. An escape has no apoapsis, a nearly
  circular orbit has as many as the core finds. The line past the preview's end is still an earlier edit's, and the markers on it
  are faded until a preview of this drag gets there. The ± on a marker is left out until release.
- **The line during a drag** (`replay-worker.ts` runPreview, `main.ts` drawSlices): each edit's first revolutions after the burn, finite burn
  included, are flown at once and drawn in the next frame, so the orbit there follows the handle, or the grip when it is the burn's time that is dragged. The rest of a long flight is flown in the
  time between, one edit through to its end and then the newest by then, and drawn in a frame of its own at most eight times a second: far
  out the line is a few tenths of a second behind. Every slice is put into the line there is, and what is worked out anew is that slice only.
  Where the line goes over from one edit's flight to another's (`seams.ts`) the stretch between the two samples is left out: not drawn, not smoothed, and no place read or picked there.
  AN / DN marks, the Events list and the timeline follow a few times a second; the error band is off until the release. After it the last
  edit's flight is drawn to its end in one go before the full replay, which is what is scored, takes its place.
- **The line between its samples** (`smooth-path.ts`): a long flight has as few as 26 samples a revolution of a low orbit, so the page adds
  points between them, by the same interpolation that places the spacecraft. Around the time cursor and now they leave corners of 0.9
  degrees, up to a cap of 13,500 points. The rest of the line gets points of its own, as fine in every revolution: 1.7 to 6.9 degrees, the
  finest that takes no more than 40,000 of them (30,000 for the purple coast past the next burn). They come over the frames after the line is
  first drawn, and not during a drag. A low orbit of more than some three months would take more, and past the cursor's part keeps its corners of 14 degrees.
- **What a drag changes** (`drag-change.ts`): while a gizmo handle is held, the apoapsis and periapsis after the burn (and locked ones from there
  on) also say how much they have changed since the grab, "Apoapsis 6,197 km alt +485 km", and one revolution of the orbit as it was then
  stays as a faint gray line. When the periapsis goes below the surface or into an atmosphere that ends the flight, the red mark
  where it ends gives the periapsis it was heading for (two-body, from the state there), and so does its locked label. An escape has no
  apoapsis, so nothing is said of one. It all goes a second after the release, or at once with the next grab or edit.
- **Target** (`target.ts` pure, `target-now.ts`, `target-ui.ts`; #256): one planet or moon, the virtual craft (below), or none, set in the Target
  window or by right-clicking it on the map. Display only, kept with the view settings, not in the plan or in links. A
  target is read through one small interface (`Target`: what it is, what it orbits), so a vessel can be one later.
  - Orbits are compared about the body the target orbits, and only while the craft is around that same body. Elsewhere
    (Mars from low Earth orbit, the Moon from an orbit around it, the Sun, an escape's period) the readouts give the
    reason instead of a number.
  - "At launch" is the angle between the launch plane (`launchPlane`, as in the Launch window) and the target's orbital
    plane at orbit insertion. It comes from the plan, so it follows liftoff and azimuth before the new flight is there.
  - The passes are the replay's own events; the AN / DN times are the crossings marked on the map. With a target the
    markers are against its plane; the plane chosen in the Map window is then the Orbit window's alone.
- **Virtual orbit** (#265): one orbit of the player's own as the target, made and shaped on the map. Display only.
  - *What it is* (`virtual-orbit.ts`, pure): a body, that body's pole when it was made (kept with it), periapsis and
    apoapsis radius, inclination, ascending node, argument of periapsis, and the true anomaly of its craft at an epoch.
    Angles are the Orbit window's. Over time it is an ellipse whose node, periapsis and mean motion turn at the
    steady rates of the body's J2 (`driftOf`), so a sun-synchronous orbit keeps its angle to the Sun and a Molniya its
    periapsis. Left out: other bodies, the rest of the gravity field, and the swing within each revolution; one made from the
    flight is therefore the average ellipse through it (`steadyOrbit`), a few km off the numbers of the moment. In physics
    model 6 a 400 km circular flight around Earth at 51.6° is 50 km from it at worst on day 5 (2,743 km without the drift; `virtual-presets.test.ts`);
    with other nodes and places to start from, 8 to 118 km. Plain two-body with a periapsis below the surface, or around a body
    without a J2 in the body data. Mercury, Venus and Jupiter's large moons are among those, though a flight in model 6 feels theirs.
  - *Presets* (`virtual-presets.ts` pure, `virtual-place.ts`): worked out from the body's GM, radius, J2, turning and sphere
    of influence, and offered only where they exist. A plane a preset leaves free is the launch's, or for a set inclination
    the one the same liftoff reaches with another azimuth. Loading one is an undo step; after that it is an orbit like any other.
  - *Handles* (`virtual-drag.ts` pure, `virtual-map.ts`): each moves along one curve in space and goes to the point of it
    drawn nearest the pointer; every drag is worked out from the orbit at the grab, once per frame drawn. Seen end-on a
    curve has no length on the screen, so there the handle is pulled at a steady rate. The angles are kept also where they
    mean nothing (a circle, the equator), so nothing jumps. An end pulled past the other becomes the other.
  - *In each frame* (`virtual-trace.ts` pure, `virtual-line.ts`): the dashed line is the way the craft goes in the frame in
    view, by the flight line's rule (each place turned with the frame of its own time), from the time cursor on, J2 included.
    One full repeat where it comes back over the same ground (Molniya, GPS), else the next three revolutions (or turns of
    the frame, if fewer), fading. The ellipse of the instant stays as a thin faint ring, and the handles are on it in every
    frame. Where path and ellipse are the same there is one line; where the body itself moves in the frame (from the Sun)
    the ellipse has the dashes and the path is a fainter trail. It is made anew only when something visible has changed.
  - *Over the ground* (`over-ground.ts` pure): an orbit that stays over one place (inclination under 0.15°, eccentricity under
    0.0013, drift under 0.1° a turn) is in its body's surface frame a marker with a line down to the ground and its longitude,
    and can be dragged along the equator, in whole tenths of a degree (Shift: freely), as one undo step. The ship gets the
    same in the flight's color, with its drift in degrees a day, within 10° of inclination, 0.05 of eccentricity and 10°
    of drift a turn; its drift is that of its average orbit, so it does not swing within a revolution. The Orbit window has the
    drift as well ("Drift over the ground"), for orbits up to 90° a turn and 0.3 of eccentricity.
  - *"View where it holds still"* in the Target window goes to the frame that suits the orbit's own elements (`stillIn`), and
    back: its body's surface where it stays or repeats (at most 4 revolutions in 3 turns, to 1°), the frame that turns with the Sun
    where its node keeps the Sun's pace to 2 %, else the fixed stars. The same side of the body stays in view
    (`frame-switch.ts`); in the Sun's frame a view of the night side is brought round to daylight.
  - *Slots* (`virtual-slots.ts` pure, #280): 1 to 24 ships on the orbit, evenly apart in mean anomaly, so they stay so as the bulge
    turns it. The orbit's own craft is the ship in the targeted slot: targeting another (a click on the map, or its number in the
    Target window) puts the craft there, and every number, handle and preset choice is about that one. A drag moves all of
    them. The count, the slot and the phasing orbit are kept, undone and redone with the orbit; loading a preset keeps them.
  - *Phasing orbit*: in the same plane, touching the orbit at its periapsis (the cheapest place; on a circle the handle that turns
    the ellipse moves it), with (N-1)/N or (N+1)/N of the period, so each time round the next slot is there. The period allows for
    the bulge turning the two orbits differently, which leaves only their planes drifting apart: nothing for a geostationary set, 21 km
    by the last of three GPS ships from the inner orbit, 30 km for three ships at 550 km and 53° (`apartDeg`, shown). Offered only
    clear of the air, the sphere of influence and the moons; the window says why not. It starts at the time cursor
    when it is chosen or the orbit is changed. Its carrier can be the target, to match it, and a click on a slot goes back.
  - *As a target*: `TrackedTarget` (`target.ts`) says where a target is at any time; `target-now.ts` has one for a body and
    one for the virtual craft, and a vessel would be a third. A body's passes come from the replay's events; a craft's are
    looked for on the flown path in slices of about 4 ms (`target-passes.ts`), once per flight and orbit, not while dragging.
  - Kept in local storage (`sendit.virtual-orbit.v1`), checked when read; anything odd is no orbit.
- **Locked labels** (`locks.ts` pure, `lock-labels.ts` DOM; #224): a right click on an event or AN / DN marker (on a Mac also a
  two-finger click or Ctrl+click), "Lock label" in its popup, or L on the selected event or a focused row in Events pins its label
  to the screen. It never hides, stays put whatever the camera, the clock or the orbit does, and an arrow points at the
  spot, also during a drag, with its number live. Drag it (or use the arrow keys) to move it; right-click it or its marker, or click its
  lock, to unlock; Shift+L or "Unlock all" for all of them. A right-drag moves the camera, like a left one.
  - *Which one it follows:* the point it was locked on, by leg (the burns that have ended before it) and order within that leg. So it
    stays on the same revolution while a burn is dragged and never jumps to a nearer one. When burns are added or removed it stays
    with its point; if a node is put before or on that point, it goes over to the new leg. A closest approach is followed by body.
    The label says which one it is when there are several ("after Burn 2", "3rd before Burn 1").
  - *Out of sight:* dashed behind a body; to the edge of the map when the point is out of view. If the orbit has no such point
    (no apoapsis on an escape) the label says so, without an arrow, and picks it up again when there is one.
  - Kept per mission in the browser (`sendit.locks.v1`), never in the plan, a link or a submission. Up to 20 are kept.
- Maneuver gizmo (`gizmo.ts`): on the selected node, six 44 px handles in three color pairs (palette.ts `GIZMO`;
  filled = plus, ring = minus, each labeled: PRO/RET, NRM/ANT, OUT/IN, or ±X/±Y/±Z for an inertial node). Dragging a
  handle changes that delta-v component at a rate set by how far it is pulled (fine near rest, coarse further out);
  dragging the dashed center grip moves the burn in time, along the flight without it (`burn-way.ts`): the flight up to its
  ignition, then the coast it leaves (purple, drawn for the drag), since a burn that is moved does not happen where it was.
  The way stays the same during the drag, for any burn, and ends where the burns before and after it do not let it on. The
  next burn's coast comes with every replay; a later one's is asked for when that burn is selected, and until it is there
  the grip goes back but not on. A coast is sent some 130 low orbits far, and grows from the burn's new time as the grip
  gets on. Whether the way is seen does not matter: behind a body the grip goes on, dimmed (`path-drag.ts`). Where the two halves of
  an orbit are drawn together, at the limb or edge-on, it goes on the way it was going, so a pointer that turns back there takes
  it around. The text under the grip says when the burn ignites and where the ship is then. Each drag is one undo step. The
  handles are DOM elements over the canvas: a touch that starts on one edits, any other touch moves the camera.
  Each handle pair lies along its burn axis as the camera sees it (the node's frame at the node: prograde, normal,
  radial out from the spacecraft state relative to the reference body, built as the physics builds the thrust
  direction; ICRF axes for an inertial node; for a node relative to the ground, along its path over the turning surface,
  with the ground speed after the burn under the grip), re-projected every frame. An axis seen end-on keeps a 50 px minimum
  length and blends toward a fixed screen angle; the end toward the camera is bright and on top, the far end dim and
  smaller; crowded pairs are pushed apart so no two round 44 px hit areas overlap. A pull is measured outward along
  the handle's on-screen direction. A tap on the grip without a drag acts as a tap on the node's marker beneath it.
- **Rotating with the Sun, pole up** (`sun-frame.ts`, key `sun:<body>`): centered on a body, z along its north pole, x toward the
  mean Sun, turning at the mean Sun's rate. A sun-synchronous plane holds still in it (within 0.1° over a year), where in the
  two-body frame with the Sun it rocks because of the body's tilt. Offered where the body's rotation is known and the Sun
  stays near enough to its equator (not Uranus or Pluto); a link that asks for it elsewhere opens in the fixed stars.
- Viewer pieces: `frames.ts`, `paths.ts`, `scene.ts`, `labels.ts`, `hud.ts`, `camera.ts`, `time.ts`.

Keys (the in-app "Help and shortcuts" dialog, `?`, lists the same, with the map legend and the
windows): Space plays and pauses the flight, `,` and `.` change warp, J and K move the time cursor, T brings it back to now. With a node selected: W/S prograde, D/A
normal, E/Q radial (Alt, none, Shift: the small, medium, large step, 0.1, 1, 10 m/s and 1 s, 1 min, 10 min for time), `[` `]` move it in time, Delete
removes it, Esc clears the selection, N (or Enter) adds a node at the picked trajectory point or else at the time cursor. Ctrl/Cmd Z undoes any plan edit and Shift Ctrl/Cmd Z (or Ctrl Y) redoes it
(`history.ts`: a drag or a burst of step clicks on one value is one step); the status bar has Undo / Redo buttons.
The Burns window is for exact values (`editor-ui.ts` NodesPanel, `nodes.css`): a line per burn, and for the selected one a stepper row (`tuner.ts`, `step.ts`)
each for the time and the three components. Type a value; press − or + by the step size chosen for the Δv rows (0.001, 0.01, 0.1, 1 or 10 m/s; for one click Shift takes the next larger, Alt the next smaller), or for the time by the part picked in it ("Setting a time" above); drag a
row's label sideways; or use Arrow Up / Down or the mouse wheel in the field that has the focus. The steps below 0.1 m/s tune the projection, where 0.01 m/s before a
flyby can move the next pass by 100,000 km and more; the burn is still flown only as closely as its engine allows ("Release: burn execution errors"), as their tooltips say. The name, engine and the remaining numbers are under Details.
Always in view are the burn's Δv, its length and *Δv left* (`dvLeft` in `nodes.ts`): what the stage that fires it still has after this burn, on the same engine and with all above it as payload
(the kilograms are in its tooltip and under Details). The readout *Δv left at end* in My readouts is another number: the spacecraft's, after every burn in the plan.
"Aim for a flyby…" there (`aim-tool.ts`) adjusts the selected burn, one that has not fired yet, so the flight passes a body at the height and on the side asked for. It
opens under the burn, needs no planner window, and runs the same corrector as the planner's Refine (`corrector.ts`). A result stays with the burn it is for, also when
another is selected while it is worked out. For a burn that has fired the window offers "Correct course…" instead: a new burn for what the fired one missed by.

Adding a node is select-then-confirm, the same on desktop and touch: a click or tap on the trajectory picks that point
(the time cursor moves there, its readout pops up) and "Add node here", N or Enter adds it. A click never adds a node by
itself, a click that ends a camera drag does nothing, and far-side points hidden behind a body are not hit-testable.
A double click or double tap focuses what is under the pointer; when several things are there `pick.ts` decides, in
this order: the spacecraft, maneuver nodes and burn markers, event and AN / DN markers, launch sites, bodies (nearest
the camera first), a trajectory point (the time cursor moves there and the spacecraft is focused). Single clicks use
the same order, without bodies. Touch: one-finger drag orbits the camera, pinch zooms, two-finger drag
tilts and turns; every control has a tap target of about 44 px and nothing needs hover or a keyboard.
Tapping a cluster of markers fans it out; tapping the time cycles the time display.
Full screen (`fullscreen.ts`): where the Fullscreen API exists (desktop browsers, Android Chrome, iPad) the
topbar's full-screen button or F toggles it, and the button follows `fullscreenchange` (Esc or the system can
leave on their own). iPhone Safari has no element full screen, so the button is hidden there; instead the site is
installable (`public/manifest.webmanifest`, `display: fullscreen` with `standalone` as fallback, and
`apple-mobile-web-app-capable`), and a dismissible "Add to Home Screen" hint shows once on iOS Safari. Launched
from the home screen, the layout fills the screen inside the safe-area insets.
The URL hash may also set the initial view, e.g. `#frame=rot:earth:moon&focus=earth&dist=1.3e9`.

## Planet textures (`src/app/body-visuals.ts`, `texture-tiers.ts`)

Each textured body bundles two WebP tiers (512 wide, and 1024 or 2048) from
`scripts/make-planet-textures.py`. Earth, its night lights and the Moon also have streamed tiers
(4096 and 8192; night lights 4096) that are not in git: `scripts/build-remote-textures.sh` downloads
the public-domain sources (SHA-256 pinned), and `scripts/make-remote-textures.py` writes them to
`public/textures/` as `<body>-<width>.<hash>.webp` plus `manifest.json`. The build bakes the manifest
into the bundle; without the directory the app has only the bundled tiers. The deploy workflow builds
them before every site deploy (sources cached between runs); `scripts/deploy.sh` uploads them under
`/textures/` with a one-year immutable `Cache-Control` and never deletes old ones. If the sources
cannot be fetched the deploy continues with a warning and the bundled tiers only. The streamed tiers
are WebP quality 88 (75 visibly smoothed relief at 100%); textures use the GPU's maximum anisotropy.

The app picks the smallest tier whose width is at least the body's on-screen circumference in device
pixels (CSS pixels times the render pixel ratio, so a retina screen asks for twice the width), streams the steps up to it one at a time (only after the page has been idle once), cross-fades
each new tier in, aborts a fetch the camera has moved away from (with hysteresis), and frees tiers
above the wanted one about five seconds after they stop being wanted. Tiers wider than
`MAX_TEXTURE_SIZE` are never fetched. Phones (touch, screen under 900 px) stop at 4096 unless the
browser reports at least 4 GB of memory, and even then take 8192 only when the body is more than
1400 CSS px in radius on screen; devices reporting under 2 GB stay on the bundled tiers. Sources and
licenses: `src/assets/planets/CREDITS.md` (also served as `/credits.html`, linked from the app). Most maps
are public-domain mission mosaics; the Sun, Venus, Saturn and Neptune, which have none, use
Solar System Scope maps under CC BY 4.0 (credited there). The Sun's single 1024 tier goes on its unlit
material once the page is idle. Every body has a map
(`planet-texture-files.test.ts` checks). Two sets are made here from mission images first: Uranus from
Hubble's OPAL maps (`scripts/make-uranus-map.py`) and its five moons from Voyager 2 images
(`scripts/make-uranian-moon-maps.py`, needs SPICE). Voyager 2 saw only their southern hemispheres; the
rest of each is one flat tone, and that is the side in sunlight from 2007 to 2050.

**Sky** (`src/app/sky.ts`). Real stars (8,849, to magnitude 6.5, from NASA's SKY2000 catalog) and the Milky
Way's glow (from a NASA star map), about 190 kB together, stored in ICRF directions and turned by the
plotting frame's axes and the camera's rotation only: no parallax, behind everything, no depth. In a surface or
rotating frame the sky turns, as it should. Strength presets (`subtle`, `medium`, `strong`) are in
`SKY_STRENGTHS`; the default, `subtle`, is `DEFAULT_SKY_STRENGTH`. Try one from the console with
`sendit.scene.sky.strength = 'strong'` and then move the camera. Assets: `scripts/make-sky.py`; sources and
licenses: `src/assets/sky/CREDITS.md`.

**Drawing only when needed** (`src/app/map-loop.ts`, `tick` in `main.ts`). A full frame is drawn when something can have
changed: the clock running, input, the store, the camera, chunks or a flight arriving, a body's map arriving or fading in.
Eight seconds after the last sign of use (input, a change, the clock running; `REST_AFTER_MS`, longer than a sweep of the
Earth's orbit) the orbit animation and the Sun's prominences slow down and fade within 1.5 s, and the map is *at rest*: it
asks for no animation frames and draws nothing. The next sign of use starts them from where they stopped (their clock stands
still at rest). Hidden pages do nothing.
- New code that changes the map from outside the store or an input event (a worker's message, a timer) sets `viewDirty` and
  calls `wake()`. If it forgets `wake()`, the look the loop takes every 250 ms at rest finds it, at no measurable cost.
- A change that sets no flag at all is drawn by the heartbeat, once a second while awake and every 10 s at rest. It is a
  safety net: nothing known depends on it.
- The bodies' maps draw frames without waking the map (`BodyVisuals.onChange`, `fading`, `due`).
- `sendit.atRest()` tells; `e2e/map-rest.e2e.ts` and `map-loop.test.ts` check it.

**Orbit animation** (`src/app/orbit-glow.ts`; "Animate orbits" in View, on unless the system asks for reduced
motion, an explicit choice wins). A head with a crisp front runs along each orbit line in the direction of motion, and
what it has passed fades slowly; then 3 s without it. Within an orbit it moves evenly in orbital time.
- *A body's orbit* is swept from the body once around (a line that doesn't close: from its start to its end), the tail
  a quarter of a lap. A sweep lasts the true orbital period, compressed: `1.5 s * (period / 90 min)^0.15`, the same in
  every frame.
- *The trajectory* has one head that runs the whole flight in order, `0.3 s * (period / 90 min)^0.15` per orbit, with a
  tail over the 10 orbits behind it, so the lit bundle moves with the precession. An arc that completes no revolution (a
  transfer, an escape), or a stretch of so few orbits that they would flash by, takes a body's sweep in all, with its own
  duration as the period. On long flights another head follows every 30 s (100 low orbits), so a pass is never longer.
- While it runs, the flight's lines are drawn at 4/9 of their opacity, all alike (burn arcs and the bodies' lines are
  not): a lit orbit would be lost among its neighbors otherwise. Turned off, they are as they were.
- The faint revolutions are drawn once per pixel, so an unlit one could keep a lit one off its pixels: their glow is drawn over
  them on its own, only the pieces of the line that can be lit.

The constants are at the top of the file. Every vertex carries the time the head gets there, its pace and how long it
fades, built with the path from its own part of the flight and those before, so a drag keeps the numbers of what it does not change;
between full frames only a uniform changes and the scene is redrawn (about 60 fps while a head takes under 2.5 s per orbit,
else 30; nothing while every line pauses or the map is at rest, which looks like the pause). `glowAt` and the shader are the same formula. Browser specs run with it off (`e2e/test.ts`).

**Atmosphere and clouds** (`src/app/atmosphere.ts`). Earth has an atmosphere shell 80 km up, drawn
from inside and additively with an analytic scattering approximation (blue limb on the day side, a warm
band at the terminator, nothing at night), a limb haze added in Earth's own surface shader, and a cloud
sphere 8 km up: the NASA Blue Marble cloud map as an alpha map on a Lambert material, so it is lit by
the Sun and dark at night, drifting eastward once per 60 simulated days (driven by simulation time).
Both draw before the trajectory lines and markers, which stay untinted. The cloud map has a bundled
1024 tier and a streamed 2048 one (the largest the source offers), the latter on desktops only once
Earth shows a 2048 day map; phones keep the bundled tier and skip the disk haze; devices reporting
under 2 GB of memory get no clouds. Clouds are hidden while Earth is under 24 device px in radius
(the depth buffer cannot separate 8 km from the ground at that range). Cosmetic only: nothing here
touches the physics. `e2e/atmosphere.e2e.ts` checks the layers and takes screenshots.

**The Sun** (`src/app/sun-fx.ts`, `sun-corona.ts`, `sun-prominences.ts`). Two looks that cross-fade by the size of
the disc on screen (`flareAt`, `detailAt`, roughly 15 to 70 px across). Far away, a bright star: a soft glare over the
map whose strength is the part of the disc no body covers, and a small halo at the Sun's own depth. Close up: limb
darkening, a thin chromosphere, a corona whose streamers belong to places on the Sun, and prominences, 3D strands
standing on the surface that go around the limb with the camera. Planets cover all of it. No bloom pass and no image
assets; the same Sun on every load. The prominences drift slowly while the map is awake: between full frames they are redrawn at 15 fps at
most, only while the disc is on screen and over 80 px across, and not under reduced motion (`sunTick` in `main.ts`;
tests hold the time with `senditSunFx.hold`). `e2e/sun-fx.e2e.ts` checks it and takes screenshots.

To try the streamed tiers locally: `scripts/build-remote-textures.sh`, then `pnpm dev`.
`e2e/texture-tiers.e2e.ts` checks the tiers in the built site (the streamed part only when
`public/textures/` exists, so not in CI).

## Develop

Requires Node 22 and pnpm.

```sh
pnpm install
pnpm test        # vitest
pnpm typecheck
pnpm dev         # Vite dev server
pnpm build       # static site in dist/
pnpm preview     # serve dist/ locally
pnpm test:browsers   # Playwright: every suite on Chromium, Firefox and WebKit (builds first)
```

Which UI tests run on which engine, what Playwright's WebKit does not prove about iOS Safari, and a
ten-minute manual script for real phones: [docs/mobile-testing.md](docs/mobile-testing.md).

The browser suite can be narrowed the way CI splits it (`e2e/playwright.config.ts`):
`PW_SUITE=engines` runs only the cross-engine determinism file (`determinism`),
`PW_SUITE=ui` every other file; `PW_PREBUILT=1` serves the existing `dist/` instead of
building first. For example `PW_SUITE=ui pnpm test:browsers --project=chromium --shard=2/4`.

**Chromium draws on the GPU on a Mac.** Local runs on macOS start headless Chromium with `--use-angle=metal`
(`e2e/chromium-launch.mjs`); Playwright's default is SwiftShader, which draws in software on 6 to 8 cores. CI and
Linux draw in software too, and there without WebGL antialiasing (`--webgl-antialiasing-mode=none`): it took two thirds of the time of each
frame. WebKit draws with it everywhere. `SENDIT_SOFTWARE_GL=1` goes back to SwiftShader, e.g. to reproduce a failure that only CI's slow
frames show. A script that starts its own browser uses the same options: `chromium.launch(chromiumLaunch)`.

### Heavy local work: leases

Many agents and worktrees share one Mac, so heavy local commands (Playwright, full vitest runs, builds,
cargo) run under a machine-wide lease: `scripts/lease.sh [--preset browser|unit|build|cargo|light]
[--cpu N] [--mem 6G] -- <command>`. The budget (default: cores minus 2 CPU slots, half the RAM; override
with `SENDIT_LEASE_CPU_BUDGET`, `SENDIT_LEASE_MEM_BUDGET` or `~/.cache/sendit-leases/config.json`) lives in
`~/.cache/sendit-leases/`, outside every worktree. Requests wait in strict FIFO order, so a big job is not
starved by small ones, and also while the 1-minute load is above 1.5 x the core count (work outside the
system). A lease records its wrapper's and its command's PIDs with their start times and is reclaimed once
both are gone, so a killed agent does not leak capacity.

Inside a lease the tools are capped to it: `SENDIT_LEASE_WORKERS` sets Playwright's `workers`
(`e2e/playwright.config.ts`; 1 outside a lease locally), `VITEST_MAX_WORKERS` vitest's `maxWorkers`,
`CARGO_BUILD_JOBS` cargo (also `core/scripts/build-web.sh`), `RAYON_NUM_THREADS`/`GOMAXPROCS` the bundler.
`--workers`, `-j` and `--maxWorkers` on the command line are clamped to the lease and `--repeat-each` to 3
(`SENDIT_LEASE_MAX_REPEAT`). The browser preset is 2 CPU slots with 1 worker and holds port 4173 (the
preview server's fixed port) exclusively. `scripts/lease.sh status` lists leases, the queue and free
capacity; `scripts/test-lease.sh` tests the mechanism. `scripts/when-idle.sh` is kept as a wrapper.

## CI

`.github/workflows/ci.yml` runs on every pull request, on every push to `main`, and twice a week on `main`, as parallel jobs:

| job | what | needs |
|---|---|---|
| `changes` | what has to run: nothing for documentation, no `rust` jobs for a pull request that changes nothing they read, and on `main` only what the pull request did not test on the same tree (below) | |
| `ui-exceptions` | the exceptions to the shared controls did not grow ("Shared controls" below) | |
| `unit` | `pnpm typecheck`, `pnpm test` | |
| `rust` (×8) | the Rust core on x86_64 and arm64, in 4 parts each ("The Rust jobs" below) | |
| `build` | `pnpm build` (uploaded as the artifact `site-dist`), `pnpm build:leaderboard` | |
| `engines` (×3) | `PW_SUITE=engines` on Chromium, Firefox and WebKit, one job per engine, against `site-dist` | `build` |
| `plan` | which test runs in which `ui` job ("Browser shards" below) | |
| `ui` (×13) | `PW_SUITE=ui` (every UI suite, including `smoke` and `mobile`) on Chromium and WebKit, one job per shard of the plan, against `site-dist` | `build`, `plan` |
| `firefox` | `e2e/smoke.e2e.ts` on Firefox, `PW_FIREFOX_HEADED=1 xvfb-run -a` (headless Linux Firefox has no WebGL) | `build` |
| `report` | merges every browser job's blob report into one HTML report, writes the run summary, and fails when a planned test has no result | `plan`, `engines`, `ui`, `firefox` |
| `deploy` | `.github/workflows/deploy.yml` (below); pushes to main only | all of the above |

Dependencies come from the pnpm store cache (`actions/setup-node`), browsers from a cache per
engine and Playwright version, and the site is built once and shared as an artifact, so no
browser job rebuilds it. There are no retries: a flaky test fails its job (the summary table
would mark a flaky pass separately if retries were ever turned on).

`.github/workflows/leap-table.yml` runs apart from this, every Monday (and on demand): it fails when fewer than 120
days are left of the leap second table, and says how to update it (`node scripts/leap-table-check.mjs [YYYY-MM-DD]`).
It blocks no merge and no deploy.

### Reusing the pull request's result

A push to `main` does not test again what its pull request already tested. The job `changes` (`scripts/ci-changes.mjs`)
looks for the merged pull request's green run of `ci.yml` on **exactly the pushed git tree**. With one, the verification
jobs are skipped and the deploy follows, about 6 minutes after the merge instead of 35 to 50. The run's Summary page links the
run it relied on, or says why everything runs.

- **Same tree or a full run.** When `main` moved after the pull request was tested, the merged tree is a new one and
  everything runs. So it does for a direct push, a pull request from a fork, a run that is missing, not green or older than 7
  days, two runs of the tree that disagree, or when GitHub does not answer.
- **Only what ran counts.** Every job of that run must have succeeded. The one exception: when it skipped the Rust jobs, all of
  them, `main` reuses the rest and runs those (the deploy waits for them), or relies on an earlier run of `main` for them
  ("Skipping the Rust jobs" below). If it skipped any other job, or only some of the
  Rust jobs, everything runs on `main`. `REQUIRED_JOBS` and `RUST_JOBS` in the script list the jobs; a unit test holds
  them to `ci.yml`.
- **What it believes.** Only GitHub's own records, never an artifact, cache, output or log of the pull request's run. The tree
  comes from the commit GitHub recorded for the run's call of `deploy.yml`, which must be GitHub's signed merge of that pull
  request. That is why `deploy.yml` stays called by its local path, even in runs that skip it.
- **The deploy's own checks are the same** (release gate, template, smoke check, verdicts), and it builds everything itself.
- **Switch it off:** `gh variable set CI_REUSE --body off`. Not set, `on` or `true` means reuse; any other value means that
  `main` always runs everything. For one run: "Re-run all jobs" runs everything.
- **The scheduled run** (Mondays and Thursdays 10:23 UTC) tests all of `main` and never deploys. It keeps the browser tests'
  recorded times fresh, since GitHub drops a cache nobody used for 7 days, and it shows flaky tests that reuse hides. It has
  its own concurrency group, so no push waits for it.

To see what past merges would have done (it only reads):
`GH_TOKEN=$(gh auth token) node scripts/ci-changes.mjs check <owner>/<repo> <merge commit>...`

**Documentation only** (`*.md`, `docs/`) skips the verification jobs. On `main` this must hold against the last push and against
the last commit a run of `main` deployed. The code before a documentation commit may not be live: its run was canceled or
failed, or its deploy stood back for a newer commit. The documentation commit's own run then tests and deploys it. While
`DEPLOY_ENABLED` is off nothing is deployed, so documentation that follows code gets a full run.

### Skipping the Rust jobs

A pull request that changes nothing the `rust` jobs read skips them. After the merge `main` skips them too when an earlier run of
`main` already passed them on the same files; otherwise it runs them, before the deploy.

**On `main`** an earlier run counts only where the pull request's run is reused but skipped the Rust jobs:

- It is the newest run of `main` (push or scheduled) that ran them, at most 7 days old, and it passed all eight. If one failed
  or was canceled, no older run is looked for: the Rust jobs run on `main` until they pass there again. What the other
  jobs of that run did does not matter.
- Nothing they read differs between its commit and the pushed one, which must descend from it.
- A run that skipped them is passed over and never counts itself. So is one that was canceled before it had any job.
- When GitHub does not answer or anything is odd, the Rust jobs run; the rest of the pull request's run is still reused.

Every other run of `main` runs them whatever changed: when `main` had moved, the scheduled run, "Re-run all jobs", `CI_REUSE` off.
The run's Summary page links the run relied on, or says why they run.

**What they read:**
`scripts/ci-rust-inputs.mjs` works it out from the checked-out commit each time; there is no list to maintain.

- **Everything counts unless it is known not to matter.** Left out are documentation and, in `src/`, `test/`, `server/`, `e2e/`,
  `scripts/`, `infra/`, `public/` and the HTML pages, the files that the trace does not reach. All of `core/`, `.github/`,
  the lock file, settings files in any folder, and any new top-level folder count.
- **The trace** starts from every file in `core/` and follows each path written in it (imports, `new URL`, `include_str!`, the
  test files `test.sh` runs), and so on from there. It takes too much rather than too little: a path in a comment of a script
  or Rust file counts, and a path to a folder counts for all of it. Deleted files count, and so do new ones that an import would now find.
- **What it cannot see** is a path put together from pieces. `test/ci-rust-inputs.test.ts` therefore fails when a file that
  opens files or starts programs joins the trace, until someone has looked at it.
- When the diff or the trace cannot be read, and after "Re-run all jobs", the Rust jobs run.

`node scripts/ci-rust-inputs.mjs` lists what is read outside `core/` and why; with paths it says for each whether changing it runs the jobs.

### Browser shards

`scripts/ci-shards.mjs` splits the UI tests over 13 jobs by how long each test takes, so that the jobs end at about the
same time. Nobody tunes it, and a new spec needs no change to `ci.yml`. How the 13 are divided between Chromium and WebKit
follows from the times too. (Playwright's own `--shard` counts tests, and most of WebKit's are skipped.)

- **Times.** On `main` (a push that runs everything, or the scheduled run), once its browser jobs are green, `report` saves how long each test took in the Actions cache
  (`browser-timings-v1-…`), which pull requests can read. A test is weighed by the median of its last 5 runs, and the
  times of a whole job on a slow runner are corrected before they are saved, since the same test varies by up to 1.7 times between runners.
  So is the time a test ran while the other worker was idle: two tests share the runner's cores, and alone each is about 1.9 times faster (#408).
  A new test weighs as much as the average of its file, in a new
  file as the engine's average, and a skipped one next to nothing.
- **Without recorded times** (none saved yet, or a damaged file) the averages of each file in `scripts/ci-shards-seed.json`
  are used. They need no upkeep: a wrong time makes a shard longer, it never drops a test.
- **Serial files stay whole.** A spec with `mode: 'serial'` runs on one worker in one shard, so it can never take less
  than all its tests together. Leave `serial` out unless the tests need each other, and say in the file why they do.
  Tests that only must not run at the same time, because each loads the whole machine, take a lock instead
  (`test.describe.configure({ lock: 'planner' })` in `planner.e2e.ts`): the other worker then runs other files' tests.
  Where only tests with the lock are left, one worker is idle, but they go so much faster alone that the shard takes hardly longer.
- **More jobs** only help while GitHub runs them: it runs at most 20 of this account's jobs at once. One run uses 18 of them
  (26 for the first minutes, when it has the Rust jobs).
- **No test is lost.** `plan` fails unless each listed test is in exactly one shard, and `report` fails when a planned
  test has no result (skipped is one). That second check matters: Playwright passes when a test list matches nothing.
  A test's title cannot contain `›`, which separates the names in those lists.
- **Balance.** The run's Summary page has the planned and the actual time of each shard, and warns when the slowest is far above the
  mean, or when one test or serial file takes longer than an even shard. It never fails for that.

To see the plan for the tests as they are:
`PW_SUITE=ui PLAYWRIGHT_JSON_OUTPUT_FILE=tests.json pnpm test:browsers --list --reporter=json --project=chromium --project=webkit`,
then `node scripts/ci-shards.mjs plan tests.json shard-plan`. To run one CI shard's tests, download the run's artifact
`shard-plan` and use `PW_SUITE=ui pnpm test:browsers --project=webkit --test-list=shard-plan/webkit-1.txt`.

### Repeating a browser test

One green run says little about a test that fails 1 time in 50. `.github/workflows/repeat.yml` runs chosen tests many times on
several runners, set up like the `ui` jobs (two workers, WebGL in software, no retries), and is started by hand:

```sh
gh workflow run repeat.yml --ref my-branch -f files=gizmo.e2e.ts -f grep='behind the planet' -f engine=chromium -f repeats=100 -f runners=4
```

- **Inputs.** `files`: one or more UI specs, separated by spaces. `grep`: a regular expression for the titles (empty: all
  tests of the files). `engine`: `chromium`, `webkit` or `both`. `repeats`: runs of each test on each engine over all runners, at most 200.
  `runners`: per engine, at most 5. `--ref` is the branch to test, which must have the workflow file.
- **Time.** The plan's summary estimates it. The tests of a runner stop after 50 min, and what ran until then is
  reported; a plan that would take more than twice as long is refused.
- **Neighbors.** Each runner repeats the tests on both workers, so they run beside each other. Tests that take a lock (`planner.e2e.ts`) cannot, so
  tests of other specs run beside them, and the summary marks those as neighbors.
- **Result.** The run's Summary page has the runs, failures, median and slowest time of each test. The run is red when one
  failed or not everything ran; then the reports and traces are its artifacts `repeat-report-<engine>-<runner>`.
- **Serial files** (`editor.e2e.ts`): a filter also leaves out the earlier tests that a chosen one may build on.

It has nothing to do with "CI passed" or the deploy, and its times do not go into the shard plans. `scripts/ci-repeat.mjs` plans the
run and writes the summary.

### Shared controls

Every control of the interface, its look and every chart is made in one place, and `/controls.html` shows them. Two checks keep it so:

- `test/shared-controls.test.ts` (in `unit`) reads the sources. It finds buttons, inputs, checkboxes, sliders, dropdowns
  without `ui-input`, folds and dialogs made outside the shared modules, by `el`, `createElement` or in HTML, and elements given a control's
  role; rules outside `window.css` that say how a control looks (placing one is fine); SVG and canvas drawings and wheel
  handling outside the chart modules; and shared controls that are not on `/controls.html`. Each message has the file and line and what to use instead.
- `scripts/shared-controls-growth.mjs` (the job `ui-exceptions`) compares the recorded exceptions with those of the base.
  When they grew the PR fails, unless the owner has put the label `ui-exception` on it. It says so when the rule itself was changed.

`test/shared-controls.json` is the record: the shared modules, the chart modules with how many drawings each has, and the
exceptions, a number for each file and kind with the reason. More than recorded fails, and so does less, so that a cleanup
takes its room away with it: `SHARED_CONTROLS=lower pnpm vitest run test/shared-controls.test.ts` brings the numbers down
(never up). In a conflict in this file keep the higher number and run that. Two PRs that each take one control out of
the same file can merge to a number one too high; on `main` that is only a warning, so it holds up no deploy, and the next PR brings it down.

Putting the label on runs the failed jobs again, not the whole CI (`.github/workflows/ui-exception.yml`); put on while CI
still runs, it is seen at the end. It holds for the whole PR, later commits too.

What this cannot see: a second chart drawn inside a drawing that is already counted, a wrapper's calls (a function that makes a
button counts once), styles set from TypeScript, colors written out in `window.css`, and a widget made of plain elements without a role.

Finding a failure: the run's Summary page lists every failed test with its file and line and
the artifact that holds it. Each failing browser job uploads `playwright-report-engines-<engine>`
or `playwright-report-ui-<engine>-<shard>` / `playwright-report-firefox-smoke` (HTML report, traces); the merged report of all jobs is
`playwright-report`. Failures are also annotated on the commit by Playwright's `github` reporter.

### The Rust jobs

They run `core/scripts/test.sh` on x86_64 and arm64, in four parts that take about the same time:

| part | what |
|---|---|
| `native` | clippy's ban on float methods, data drift, the no-FMA check, `cargo test` (with the native parity suite), and on arm64 the Lambda package |
| `wasm` | the WebAssembly parity suites (scalar and SIMD), the frozen TypeScript results in V8 (`core/ts/*.vec.ts`), the unit tests that fly in the core on each architecture, the native Lambda verifier, and the modules' import list |
| `engine-full-scalar`, `engine-full-simd` | `core/ts/engine-full.vec.ts` on one module each |

Long checks that use one core run beside each other (`together` in `test.sh`; the campaigns of `lambda-parity.vec.ts`, five at a time).

The `engines` jobs run `check.html` in Chromium, Firefox and WebKit: every check there flies in the core and is
compared with the golden digests recorded on V8.

## Hosting

`infra/site.yaml` creates a private S3 bucket, a CloudFront distribution (Origin
Access Control, HTTPS only, HTTP/2 and HTTP/3), a DNS-validated ACM certificate and
alias records. It must be deployed in us-east-1, into an account that owns the
Route 53 hosted zone for the domain.

```sh
aws cloudformation deploy \
  --profile <profile> --region us-east-1 \
  --stack-name <stack-name> \
  --template-file infra/site.yaml \
  --parameter-overrides DomainName=<site.example.com> HostedZoneId=<hosted-zone-id>
```

Creation waits on certificate validation and CloudFront propagation (often 5 to 30 minutes).

Deploy the site:

```sh
AWS_PROFILE=<profile> scripts/deploy.sh <stack-name>
```

The script builds, uploads hashed files under `/assets/` (and the streamed texture tiers under `/textures/`, if built) with
`Cache-Control: public, max-age=31536000, immutable`, uploads everything else
(including `index.html` and `check.html`) with `max-age=0, must-revalidate`, deletes
files no longer in the build, and invalidates `/` and `/index.html`. Both HTML files are
revalidated on every request, so `check.html` needs no invalidation of its own unless an
older copy without revalidation headers is cached. The web app manifest
(`public/manifest.webmanifest`) is uploaded with an explicit `application/manifest+json`
type, revalidated like the HTML; the home-screen icons are `public/icons/*.png`.

## Leaderboard (`server/leaderboard/`, `src/leaderboard/`, `infra/leaderboard.yaml`)

Per mission version, three boards (combined score, delta-v, time), each for every launch site
the mission offers and for all sites together (`site=<id>` or `site=all`, the default). A
player keeps a best per site on each board; the all-sites view shows each player once, with
their best over all sites and the site it was flown from. Scoring (par) is one per mission, so
the all-sites board compares sites directly; each offered site has its own delta-v and time
limits (`src/mission/campaign-sites.ts`). The server never trusts a
result: the Rust core decodes the submitted plan strictly, checks it against the mission (the
mission layer's conformance rules plus server limits), re-flies it with the real ephemeris and
scores it with the mission layer's quantised keys, bit for bit as the browser does. API shapes:
`src/leaderboard/api.ts`. Browser client: `src/leaderboard/client.ts`; import it dynamically when
needed.

Three Lambda functions. `submit` and `read` run one Node bundle (`server/leaderboard/`, no
physics in it): `submit` validates the request, applies rate limits and the name filter, keeps
the score cache, entries and ranks in DynamoDB, and asks `verify` for every verdict; `read`
serves boards and own rank. `verify` is the Rust core's native verifier
(`core/src/bin/lambda.rs`, `provided.al2023` arm64, built by `core/scripts/package-lambda.sh`),
invoked synchronously by `submit` (Lambda Invoke; the submit role may invoke only that
function) with two operations: `check` (decode, launch validation, physics version, rules; no
replay, before the rate limits) and `verify` (the same, then the replay and objectives). Its
work is bounded deterministically, so a verdict never depends on machine speed: `MAX_STEPS`
integrator steps (100 000; over it the plan is refused as `replay-limit` and that is cached)
and the server's own span limits (`SERVER_RULES` in `check-engine.ts`: 40 years and dates to 2100, not the longer ones of Sandbox; a rule-conforming flight needs at most about 21 ephemeris
chunks). Its chunk cache keeps at most `MAX_CHUNKS` (160) built chunks, least recently used
evicted first (they rebuild bit-identically from the checkpoints). Measured worst case, on
a function like the deployed one: about 26 s (all 21 chunks of jupiter-saturn's span cold, 15 s, plus a
full step budget low over the Moon, 11 s; `docs/lunar-gravity.md`), so every bounded verdict finishes inside its 45 s timeout.
`REPLAY_BUDGET_MS` (45 s; the former 30 s wall-clock replay budget) is now only how long
`submit` waits for an answer: if `verify` stalls or fails, the reply is a retryable
`replay-timeout` (503) and nothing is cached. The function URLs of `submit` and
`read` accept only the site's CloudFront distribution (origin access control), which serves
them under `/api/*` on the site origin, so the browser needs no CORS; `verify` has no URL.

### First deployment

```sh
# 0. Once: a private bucket for Lambda bundles (any name), and a salt for IP hashing.
aws s3api create-bucket --profile <profile> --region us-east-1 --bucket <artifact-bucket>
aws s3api put-public-access-block --profile <profile> --bucket <artifact-bucket> \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

# 1. Leaderboard stack (reads the distribution id from the site stack).
AWS_PROFILE=<profile> SITE_STACK=<site-stack> ARTIFACT_BUCKET=<artifact-bucket> \
  IP_HASH_SALT="$(openssl rand -hex 32)" scripts/deploy-leaderboard.sh <leaderboard-stack>

# 2. Route /api/* through the site's distribution (once): apply the reviewed change,
#    then update the site stack with the two origins the script printed.
git apply infra/site-leaderboard.patch
aws cloudformation deploy --profile <profile> --region us-east-1 \
  --stack-name <site-stack> --template-file infra/site.yaml \
  --parameter-overrides DomainName=<site.example.com> HostedZoneId=<hosted-zone-id> \
    LeaderboardSubmitOrigin=<submit-origin-domain> LeaderboardReadOrigin=<read-origin-domain>
```

Later code updates: step 1 only (the salt is kept). Leaving both origin parameters empty
deploys the site stack exactly as before.

### Operations

`pnpm build:leaderboard` also builds `dist-server/leaderboard/admin.mjs`, run locally with
the operator's credentials (`eval "$(aws configure export-credentials --profile <profile> --format env)"`
and `TABLE_NAME=<table>` from the stack outputs):

- `node dist-server/leaderboard/admin.mjs missions` lists mission versions and the physics version.
- `... show|hide|unhide --mission <id> --version <v> --pid <pid>` inspects or hides a player
  (all their entries: every site board and the all-sites boards; a hidden player stays
  hidden when they submit again, from any site).
- `... reverify --mission <id> [--from <old-version>] [--dry-run] [--force]` re-flies stored plans
  on the deployed verifier: also set `VERIFIER_FUNCTION=<leaderboard-stack>-verify` (stack
  output `VerifyFunctionName`); the operator needs `lambda:InvokeFunction` on it. Each plan is
  one invocation with the submit path's step budget (100 000, `MAX_STEPS`), so a plan accepted
  at submission always fits; `--max-steps <n>` (at most 200 000) raises it. A verifier
  invocation takes well under a second for real plans; a plan that uses the whole budget about
  10-13 s warm, or 24 s low over the Moon, plus up to about 15 s of cold chunk building, inside the
  function's 45 s timeout. `--max-steps 200000` fits for flights elsewhere (18.5-20.0 s measured, before the chunks), not for
  one that spends them all low over the Moon: that one times out and is counted as skipped.
  When the verifier gives no verdict on a plan (timed out, unreachable, out of steps, or a
  refusal that is not about the plan), that player's entries are left exactly as they are and
  counted as `skipped`; after three such players in a row (an outage) the run stops. Either way
  the command exits with status 2: run it again. Only a verdict on the plan itself (it no
  longer decodes, breaks the rules, or flies and fails) marks an entry invalid.

Re-verification. Boards show only entries verified under the server's current physics
version (`PHYSICS_MODEL` plus the world data fingerprint) and the current mission version,
because both are part of the board key. When a change alters replay results (the golden
digests and frozen fixtures change (`test/fixtures/golden.json`, `core/fixtures/frozen/`),
so `PHYSICS_MODEL` or the data fingerprint changes) or a mission's `version` is bumped:

0. In the release PR, regenerate the post-deploy check plans for the lunar free return
   (`scripts/leaderboard-check-plans.json`, `core/ts/gen-check-plans.vec.ts`): they carry the
   physics version and lunar-free-return's mission version, and the first automatic deploy
   after the release fails its verifier check if they are stale (the manual release deploy
   skips that check, so it does not notice):
   `(cd core && cargo build --release --bin lambda) && LAMBDA_BIN=core/target/release/lambda pnpm vitest run --config core/ts/vitest.config.ts core/ts/gen-check-plans.vec.ts`
   (add `CORE_WASM=<module>` to also cross-check the WebAssembly verifier). It flies both plans
   on the native verifier as production does (execution errors included) and fails unless the
   reference succeeds and the tampered copy flies and fails.
1. Deploy the new bundle (step 1). The affected boards are empty from that moment, and
   plans made with the old build are refused with `version-mismatch`.
2. With the same build, run `admin.mjs reverify --mission <id>` for every mission (for a
   new mission version, add `--from <old-version>`). Use `--dry-run` first to see what would change.
   Entries whose plans still succeed come back with recomputed values and their original
   submission times; the others are kept but marked invalid, with the reason.
3. Run it again until it reports `written: 0` and `skipped: 0` (an entry that changed while it was being
   re-verified is retried on the next run).

#### Release: physics model 2

Physics model 2 changes replay results (force model, the altitude reference radius, the
time-dependent pole for inclination objectives) and every campaign mission's rules (fixed
parking orbit, re-derived par and limits), so all boards move to new partitions: physics
`2.<fingerprint>` and new mission versions (plane-change 1 -> 2, every other mission 2 -> 3).
Build the site and the leaderboard bundle from the same commit, then:

```sh
# 1. Leaderboard first: from now on model-1 plans are refused ("made for an older version
#    of the game", version-mismatch) and model-1 pages get "mission is now version N".
AWS_PROFILE=<profile> SITE_STACK=<site-stack> ARTIFACT_BUCKET=<artifact-bucket> \
  scripts/deploy-leaderboard.sh <leaderboard-stack>
# 2. The site, right after (same commit), so players get the model-2 game.
AWS_PROFILE=<profile> scripts/deploy.sh <site-stack>
# 3. Check what the server runs: physics 2.<fingerprint>, the mission versions below.
pnpm build:leaderboard
eval "$(aws configure export-credentials --profile <profile> --format env)"
export TABLE_NAME=<table>
node dist-server/leaderboard/admin.mjs missions
# 4. Re-fly every stored plan under model 2 and file it under the new mission version.
#    Each command covers all of the mission's launch sites (a player's group holds one
#    entry per site plus the all-sites entry). Dry run first, then for real; repeat each
#    until it reports written: 0.
for m in plane-change:1 geo-from-leo:2 earth-escape:2 lunar-flyby:2 lunar-free-return:2 \
         lunar-orbit:2 venus-flyby:2 mars-flyby:2 mars-orbit:2 venus-to-mercury:2 \
         solar-escape:2 jupiter-saturn:2; do
  node dist-server/leaderboard/admin.mjs reverify --mission "${m%%:*}" --from "${m##*:}" --dry-run
done
for m in plane-change:1 geo-from-leo:2 earth-escape:2 lunar-flyby:2 lunar-free-return:2 \
         lunar-orbit:2 venus-flyby:2 mars-flyby:2 mars-orbit:2 venus-to-mercury:2 \
         solar-escape:2 jupiter-saturn:2; do
  node dist-server/leaderboard/admin.mjs reverify --mission "${m%%:*}" --from "${m##*:}"
done
```

Re-verification checks each stored plan against the new rules before re-flying it: a plan
whose parking orbit is not the mission's fixed altitude (or that changed the ascent time,
downrange angle or circularisation) is marked invalid with that reason, as is any plan
whose flight no longer meets the objectives or the new limits under model 2. Valid
entries keep their original submission times. The old version's boards stay in the table
but are no longer served.

Re-verification also migrates entries stored before launch sites existed (one item per
player, no per-site items): their plans are re-flown and filed under the site they launched
from. Missions whose version did not change with the launch-site release (plane-change) need
`reverify --mission plane-change` once after that deploy, because board partitions now
include the site.

#### Release: launch vehicles (mission versions 4; plane-change 3)

Every campaign mission now launches on a catalog vehicle (`rules.vehicle`), charges the
ascent, and scores and limits the total delta-v (ascent plus flight). The physics model
does not change (no `PHYSICS_MODEL` bump: replay results of existing plans are
unchanged), but every mission version does: plane-change 2 -> 3, every other mission
3 -> 4. Plans made for the old versions were free deliveries to the parking orbit
(format 1, no lower stages); the new versions refuse them. In the editor and from the
server, they are refused with the same reason: *"this plan was made for an earlier version of
the mission, whose launch delivered the spacecraft to its parking orbit free of charge;
this version launches on its vehicle and charges the ascent, so the plan must be
rebuilt"*. The server returns it as `rule-violation` when the plan is submitted under the
new version, and as `mission-version` (409) when it is submitted under the old version
number. So no stored result carries over, and the new boards start empty.

Cost of a submission. Every vehicle launch runs the ascent model before the replay:
5-9 ms per call for the campaign's vehicles (the former `bench.mjs ascent`). Only the
mission's own vehicle can reach it, because the rule check comes first, and it is bit for
bit. A warm lunar free return, ascent included, re-flies in about 25 ms (395 ms cold, with
one chunk built). Decoding the largest staged plan the format allows takes about 0.3 ms,
and checking its rules about 0.01 ms (the former `bench.mjs checks`). That plan has 6 stages of 8
engines, 5 separations and 200 burns, encodes to 14 676 characters (under
`maxEncodedLength` 16 384) and makes a 14.8 kB request (under `MAX_BODY_BYTES` 20 000).
Each stored entry holds at most three plans, about 45 kB, well under DynamoDB's 400 KB
item limit. The replay budget (`REPLAY_BUDGET_MS`, `MAX_STEPS`) is unchanged.

Build the site and the leaderboard bundle from the same commit, then:

```sh
# 1. Leaderboard first: from now on old-version plans are refused with the reason above,
#    and pages still on the old build get "mission is now version N".
AWS_PROFILE=<profile> SITE_STACK=<site-stack> ARTIFACT_BUCKET=<artifact-bucket> \
  scripts/deploy-leaderboard.sh <leaderboard-stack>
# 2. The site, right after (same commit).
AWS_PROFILE=<profile> scripts/deploy.sh <site-stack>
# 3. Check what the server runs: the same physics version as before, mission versions
#    plane-change 3 and 4 for every other mission.
pnpm build:leaderboard
eval "$(aws configure export-credentials --profile <profile> --format env)"
export TABLE_NAME=<table>
node dist-server/leaderboard/admin.mjs missions
# 4. Optional: confirm that nothing carries over. Every old plan is logged as refused
#    with the reason above, and the run reports written: 0.
for m in plane-change:2 geo-from-leo:3 earth-escape:3 lunar-flyby:3 lunar-free-return:3 \
         lunar-orbit:3 venus-flyby:3 mars-flyby:3 mars-orbit:3 venus-to-mercury:3 \
         solar-escape:3 jupiter-saturn:3; do
  node dist-server/leaderboard/admin.mjs reverify --mission "${m%%:*}" --from "${m##*:}" --dry-run
done
```

The old versions' boards stay in the table but are no longer served. Rolling back means
redeploying the previous commit's two bundles. The old boards are served again from that
moment, and nothing has to be re-verified, because nothing was written to them.

#### Release: Venus to Mercury, Mariner 10 style (venus-to-mercury version 5)

Venus to Mercury moves from the late-2031 window to a Mariner 10-style flight in the
December 2029 window: launch window 2029-11-01 to 2030-02-01, a gentle departure (C3 about
20 km²/s²), a close Venus pass (300 to 30,000 km; the references pass at about 5,800 km),
then Mercury below 50,000 km at under 12.5 km/s (was 13; the references pass 1,000 km at
10.9 km/s). The per-site references were flown on the core by `test/helpers/chain-flight.ts`
(Atlas V 401: the Centaur departs, the probe makes one trim of 18-72 m/s after Venus), and
the limits follow the usual rule (ascent + flight × 1.08; time × 1.15), so the old
brute-force shot (C3 about 45, Venus at 199,000 km, about 14,500 m/s) no longer fits. Only
mission data changes; the physics model does not. The mission keeps its place, tenth in the
campaign.

Old (version 4) plans launch in 2031, outside the new window, so none carries over. The
automatic deploy's release gate stops on the version change; deploy with a manual run
(Actions → Deploy → Run workflow, acknowledging the version change), then run the
re-verification so the old entries are processed and marked:

```sh
node dist-server/leaderboard/admin.mjs reverify --mission venus-to-mercury --from 4 --dry-run
node dist-server/leaderboard/admin.mjs reverify --mission venus-to-mercury --from 4
```

#### Release: burn execution errors (physics model 3; mission versions +1)

Issue #165. Every flight-plan burn is now flown with a small execution error, so a plan's
burns are no longer delivered exactly as typed. The commanded values stay exact; the error
is a pure function of them, so replay stays deterministic and the server checks it.

- **Error model** (`core/src/mission/dispersion.rs`, sigmas in `src/mission/plan.ts`
  `BURN_DISPERSION`, generated into `core/data/mission-data.json`). Per engine class (by
  thrust): a 1σ cutoff-timing error (probe below 50 kN 0.07 s, upper stage below 1 MN
  0.25 s, booster 0.8 s), which changes the impulse by thrust × dt, so about 0.1 m/s for a
  4 kN probe on 2.7 t, about 1 m/s for a 100 kN upper stage on 25 t and about 10 m/s for a
  4 MN booster on 300 t; and a 1σ pointing error per axis across the thrust (probe 0.05°,
  upper stage 0.02°, booster 0.5°). Engines that cannot be shut down (solids) have no
  cutoff error. The cutoff error is applied as a thrust factor over the commanded window
  (same impulse and propellant as a longer or shorter burn; the burn windows, and so the
  no-overlap and separation rules, are unchanged). The ascent is not dispersed.
- **Determinism.** SplitMix64 over the bit patterns of the burn's commanded values, its
  index, and the plan's mission context (epoch and start); an Irwin-Hall (sum of four
  uniforms) unit normal, bounded at ±3.46σ. Integer operations and + − × ÷ √ only, in the
  order written in the module's header, which is the specification.
- **The map** draws one error band around the planned (blue) path: display-only flights that
  draw an error for *every* burn not yet flown, so past the second burn it holds the
  first one's error carried on plus the second's own (#203). Each of a burn's three error
  axes (timing, two pointing) is set to plus or minus its bound (3.46σ), with sign patterns from a
  two-level orthogonal design (`dispersion.rs` `sample_draws`): 8 flights for one burn ahead (all the
  corners of its error box), 16 for two, 32 for three or more. Every axis is balanced and
  independent of every other, so while errors stay small the flights' mean square spread in any direction is
  that of all the errors combined, without the 8ⁿ flights of every combination. Past ten burns
  sign patterns are reused. Of a leg's 16 or 32 flights the 8 outermost are drawn. The band
  covers each leg's first three revolutions. Burns already flown add what tracking has left open of their errors, around
  their estimate (#206).
  It is flat rather than round: cutoff timing (along the thrust) outweighs pointing by 1.4 to 1
  at a 4 km/s injection, 3 to 1 at 600 m/s and 19 to 1 at a 6 m/s probe trim, and
  the flight stretches that: an hour after the injection the spread's longest axis is 5 times the
  next one, a day after it 12 times.
  The editor and the gizmo show each burn's 1σ precision in m/s.
- **The planner reports the flight as flown** (#171; model 3 only, see the next release for what model 4 changes). Refine and Target flyby design the
  burn for the exact flight, then judge it by the scoring replay with every burn's error:
  the result is on target (`data-ok`) only when the flown closest approach is within 5 % of
  the requested altitude (at least 10 km). A burn that misses as flown is still applied
  (it is the right design) and the result offers **Add correction trims**: midcourse trims
  of the spacecraft in the coast before the encounter, an early one (5 % of the way, at most
  10 days), one at 75 % and a late one 2 days out, plus final trims closer in (down to 2 h)
  when the firing engine's cutoff error is too coarse for the request. The spacecraft fires
  them (a separation is added a day after the burn when a lower stage is still attached),
  on its most precise engine. Each trim is an inertial node whose delta-v vector is solved
  (minimum-norm Newton on the B-plane, then an altitude secant) from the state actually
  flown before it; the last one is iterated against the scoring replay with its own error
  included. "Use this chain" adds them for each leg (a checkbox, on by default) and counts a
  leg only when it is on target as flown. Solved as flown: Earth to Mars 2026 (sandbox,
  500 km: 293,220 km as refined, 511 km with five trims, 45 m/s), the campaign Mars flyby
  and Venus to Mercury through "Use this chain" (5,939 km and 507 km, 10 m/s of trims).
- **Target flyby from a small node** (#172). The corrector's controls (two angles about
  the burn's direction, duration, start) suit big burns; a few-m/s node whose correction
  points far from its guess (Venus to Mercury from T+174d: about 125 m/s nearly normal to a
  5 m/s prograde guess) stalled its first stage ~200,000 km off. Burns under 500 m/s are
  now seeded by Newton on their delta-v vector first.
- **References.** Each reference solution got spacecraft trims after its long coasts
  (`test/helpers/dispersion-repair.ts`, `REPAIR=1` in `test/campaign-solve.test.ts`), and
  the per-site limits were re-derived from them with the usual rule.

Plans made for model 2 are refused (version-mismatch, "made for an older version of the
game"), as in the model 2 release, and every mission's version goes up by one
(plane-change 3 -> 4, venus-to-mercury 5 -> 6, the others 4 -> 5), so every board starts
empty. The automatic deploy's release gate stops on the version change: deploy with a manual
run (Actions -> Deploy -> Run workflow, acknowledging it), then re-verify so the old entries
are processed. Old plans fly with their burns' new errors and almost all miss; those are
marked invalid with the reason, and a plan that still succeeds is carried over:

```sh
for m in plane-change:3 geo-from-leo:4 earth-escape:4 lunar-flyby:4 lunar-free-return:4 \
         lunar-orbit:4 venus-flyby:4 mars-flyby:4 mars-orbit:4 venus-to-mercury:5 \
         solar-escape:4 jupiter-saturn:4; do
  node dist-server/leaderboard/admin.mjs reverify --mission "${m%%:*}" --from "${m##*:}" --dry-run
done
# then the same without --dry-run, repeated until it reports written: 0 and skipped: 0.
```

#### Release: the running clock (physics model 4; mission versions unchanged)

Issues #202, #205. A burn's error no longer follows from its commanded values. It comes from a random seed, drawn
(`crypto.getRandomValues`, `src/mission/seeds.ts`) when the game clock reaches the burn's ignition and stored in the
plan. The engine classes, sigmas and the draw itself (`dispersion.rs`) are those of model 3.

- **Plan format.** A flight that has begun is written as format 4: the plan in its own format (1 to 3), then its clock and one
  entry per burn flown, each a kind byte and the 64-bit seed. Kind 1 is a plain seed; other kinds are reserved,
  so an entry can later carry a server signature. A flight not begun is written as before, with model 4. The rules
  (`plan.ts` `flightIssues`, `plan.rs`): a burn has a seed exactly when now has reached its ignition.
- **Replay.** A burn with a seed flies with that seed's error, one without flies exactly as commanded. Seeds are taken on trust:
  a player could choose them (agreed in #202).
- **Older plans.** The core still flies model-3 plans bit for bit (the hash). Their hashes, stored as seeds, give the same
  flight in model 4, so the page opens a model-3 plan with burns as a finished flight with the errors it had,
  to view, submit, or rewind and fly on. A model-3 plan with no burns is simply a flight not
  begun. Plans of models 1 and 2 stay "made for an older version" and can be adopted as a new, unflown plan.
- **References.** Every frozen fixture and golden digest is unchanged; the ones made with model 3 replay as model 3. New for
  model 4: `src/fixtures/seeded-replay.ts`, checked on V8 and, through check.html, in every browser engine.
- **Leaderboard.** A submission is a finished flight: the plan with a seed for every burn, judged by flying it
  again. A burn not yet flown (`not-flown`), and a seed record that is cut short, of an unknown kind, missing for a burn behind the clock or
  there for one ahead of it (`invalid-plan`), are refused. Nothing records rewinds, and nothing proves a seed was drawn by chance.
- **Planner.** Corrections are planned one at a time as the flight goes ("Correcting the course" above); the automatic correction trims of
  model 3 are gone.

To release: the automatic deploy's gate stops on the version change, so deploy with a manual run acknowledging it
(leaderboard first, then the site). Boards are empty from then until re-verified. Mission versions do not change and
model-3 plans keep their flights, so re-verification (no `--from`) is expected to keep every entry that was valid:

```sh
for m in plane-change geo-from-leo earth-escape lunar-flyby lunar-free-return lunar-orbit \
         venus-flyby mars-flyby mars-orbit venus-to-mercury solar-escape jupiter-saturn; do
  node dist-server/leaderboard/admin.mjs reverify --mission "$m" --dry-run
done
# then the same without --dry-run, repeated until it reports written: 0 and skipped: 0.
```

#### Release: realistic burn errors (physics model 5; every mission version +1)

Issue #243. The sizes of the burn errors now follow what launchers and spacecraft really achieve, and tracking finds them out as fast as real
tracking does. The evidence, vehicle by vehicle, with what is an estimate: `docs/burn-errors.md`. Everything moves to model 5: the
references, par, limits, historical flights and boards start again.

- **Error model** (`src/mission/plan.ts` `BURN_ERRORS`, generated into `core/data/mission-data.json` `burnErrors`; `dispersion.rs`
  `apply_real`). 1σ. Engines that shut down: 0.02 s of thrust at the mass left at cutoff, plus 0.035 % of the burn's Δv; 0.05° per axis. Solids: 0.113 % of the Δv,
  0.5° per axis. The three classes by thrust are gone. The draws and seeds are model 4's. The Δv share is applied to thrust and specific
  impulse alike, so propellant and burn time stay as planned.
- **What the editor shows** is what is flown: the 1σ of a burn uses the mass at cutoff, as the core does, in the readout and in the correction tool
  (`test/burn-errors.test.ts` compares it with 400 flown burns, long and short).
- **Tracking** (display only): 45 minutes instead of 8 hours in low orbit, 4.5 hours instead of a day at the Moon, 4 days instead of 18 at 1 AU.
- **Campaign.** Every mission, variant and launch site solved again with these errors, so every par, reference and most limits changed, and
  every mission version went up by one.
- **Historical flights** are flights of model 5: the designs of `test/fixtures/historical-designs.json` with new trims.
- **Players' plans.** A save or link of model 3 or 4 opens as a model-5 plan that has not begun: its nodes, separations, vehicle and launch are
  kept, its flown state is not, and a notice says so if it had begun (`flight.ts` `openPlan`). Plans of models 1 and 2, or of other
  ephemeris data, are "made for an older version" as before.
- **Leaderboard.** Only model 5 is accepted.
- **Frozen fixtures** are unchanged. The core still flies plans of models 3 and 4 bit for bit, which is what they check, on the mission data of
  their release (`core/fixtures/frozen/mission-data-model3.json`). New beside them: `engine-full-model5.json`, `lambda-parity-model5.json`,
  `src/fixtures/core-check-model5.json` and `model5-replay.ts`.

To release. **Boards start empty and nothing is re-verified**: the old entries were flown with the old errors against the old par.

1. Merge the PR. The automatic deploy stops at the release gate, because the versions changed; nothing is deployed yet.
2. Actions > Deploy > Run workflow, from main, with `version_change_acknowledged` checked. It deploys the leaderboard first, then the site, and runs
   the smoke check. By hand instead, from the same commit:

   ```sh
   AWS_PROFILE=<profile> SITE_STACK=<site-stack> ARTIFACT_BUCKET=<artifact-bucket> \
     scripts/deploy-leaderboard.sh <leaderboard-stack>
   AWS_PROFILE=<profile> scripts/deploy.sh <site-stack>
   ```
3. The gate prints `reverify` commands and calls them pending. Do **not** run them for this release.

Old entries stay in the table under their old physics and mission versions, where no board reads them. Deleting them is optional and a
separate decision; nothing in the release does it.

#### Release: geostationary by way of a higher apogee (`geo-from-leo` 7)

Issue #252. From a launch site far from the equator, turning the plane is a large part of the satellite's work, and it takes less
delta-v at a higher apogee, where the satellite is slower, even with the third burn that brings apogee down again. Physics stays at model 5.

| `geo-from-leo` | version 6 | version 7 |
| --- | --- | --- |
| Baikonur reference | 14,504.1 m/s, 302,348 s, one burn at geostationary height | 14,287.3 m/s, 426,461 s, first apogee 80,000 km |
| Baikonur delta-v limit | 15,230 m/s | 14,980 m/s |
| Time limit | 6 days | 6 days |
| Score | delta-v and time, equally | delta-v only (`scoring`), as the comsat |
| Par (reference site) | 13,277.9 m/s, 316,521 s | the same; the time no longer counts |

- **Other sites** keep their references and limits; scores change, as time no longer counts.
- **Solver.** `geostationary` takes `highApogee` (`docs/mission-format.md`; `test/helpers/high-apogee.ts`). It decides the reference only: players fly as they like.
- **Room for errors.** The test pilot, which now corrects such a flight too, won 60 of 60 flights from Baikonur with burn errors (14,301 to 14,322 m/s, 4.4 to 5.9 days).
- **Briefings** of the mission and of `geo-from-leo.comsat` ask where the plane is best turned. The comsat's version stays 2: its references, limits,
  par and scores are the same, only text changed.
- **Saves and links** carry the plan, not its score: an old one opens as before and is judged by version 7. A plan over the new Baikonur limit no longer succeeds.
- **Frozen fixtures** are unchanged; the `-model5` ones are checked on the mission data of their release (`mission-data-model5.json`,
  `src/fixtures/release5.ts`). New beside them: `engine-full-high-apogee.json`, `lambda-parity-high-apogee.json`, `src/fixtures/core-check-high-apogee.json`.

To release: the automatic deploy stops at the release gate, because a mission version changed. Deploy with a manual run with
`version_change_acknowledged` checked (Actions > Deploy). The `geo-from-leo` boards are empty from then until its entries are flown again and scored
by the new weights:

```sh
node dist-server/leaderboard/admin.mjs reverify --mission geo-from-leo --from 6 --dry-run
# then the same without --dry-run, repeated until it reports written: 0 and skipped: 0.
```

#### Release: six real launch sites (six mission versions +1; physics model unchanged)

The equatorial reference site (0° N, 0° E, `equator`) is gone: no such place launches rockets. The physics model stays 5, and every flight from the six
real sites is the same as before, bit for bit. The site had set par for six missions, which now open at, and score against, the best real site.
Their versions go up by one, since a flight's score depends on par (on its delta-v alone for the two geostationary missions):

| Mission | Version | Par site | Par Δv, m/s | Par time, days |
| --- | --- | --- | --- | --- |
| geo-from-leo (Δv only) | 7 → 8 | equator → kourou | 13,277.9 → 13,302.1 | 3.66 → 3.73 |
| geo-from-leo.comsat (Δv only) | 2 → 3 | equator → kourou | 12,848.4 → 12,857.9 | 4.55 → 4.73 |
| earth-escape | 6 → 7 | equator → kourou | 12,610.4 → 12,614.2 | 3.03 → 3.01 |
| lunar-flyby | 6 → 7 | equator → cape-canaveral | 12,157.3 → 12,165.3 | 4.43 → 4.38 |
| solar-escape | 6 → 7 | equator → tanegashima | 16,467.1 → 16,468.4 | 830.34 → 830.39 |
| jupiter-saturn | 6 → 7 | equator → kourou | 16,413.5 → 16,438.2 | 2,334.29 → 2,334.59 |

- **The other seven missions keep their versions and boards.** Their par and every remaining site's limits are what they were. Lunar orbit's mission-wide
  Δv limit, the loosest of its sites', goes from 13,910 to 13,830 m/s, but a flight is judged by the limits of the site it launches from (`missionForSite`).
- **Saves and links** that launch from the site, Sandbox included, open with their burns kept and a notice that the site was removed. They fly once the
  player picks another (`missions.ts` `missionForLoadedPlan`).
- **Entries.** The six missions' boards start empty until re-verified. On the others that offered it (every one but plane-change), an entry flown from `equator` stays valid and on the all-sites
  board after the deploy, since neither version in its key changed; the site's own board is gone (`bad-request`, with the sites there are).
  A plain `reverify` calls such entries up to date and leaves them; `--force` flies them and marks them invalid ("unknown launch site equator"), and the player's
  best flight from another site takes their place. Nothing is deleted.
- **Frozen fixtures** of earlier releases are unchanged. The `-high-apogee` ones are now checked on their own release's missions, as the `-model5` ones are
  (`core/fixtures/frozen/mission-data-high-apogee.json`, `src/fixtures/release-high-apogee.ts`). New beside them: `engine-full-six-sites.json`, `lambda-parity-six-sites.json`, `src/fixtures/core-check-six-sites.json`.

To release, after the release above (`geo-from-leo` 7) is deployed and its re-verification has finished:

1. Merge the PR. The automatic deploy stops at the release gate, because six versions changed; nothing is deployed yet.
2. Actions > Deploy > Run workflow, from main, with `version_change_acknowledged` checked.
3. With the same build and the operator's settings (Operations, above), carry the six missions' entries over. Plans from real sites keep their flights
   and submission times and get new scores; those from `equator` are refused and not carried:

   ```sh
   for m in geo-from-leo:7 geo-from-leo.comsat:2 earth-escape:6 lunar-flyby:6 solar-escape:6 jupiter-saturn:6; do
     node dist-server/leaderboard/admin.mjs reverify --mission "${m%%:*}" --from "${m##*:}" --dry-run
   done
   # then the same without --dry-run, repeated until it reports skipped: 0 and exits with status 0.
   ```

   If the re-verification of `geo-from-leo` 7 was not run before this deploy, its entries are still under version 6: run `geo-from-leo:6` as well.
4. Take the site's entries off the boards that go on:

   ```sh
   for m in lunar-free-return lunar-orbit venus-flyby mars-flyby mars-orbit venus-to-mercury; do
     node dist-server/leaderboard/admin.mjs reverify --mission "$m" --force --dry-run
   done
   # then once without --dry-run; again only for a mission that reports skipped entries or one that changed meanwhile.
   ```

#### Release: finer gravity for the Moon, the inner planets and Jupiter's moons, and faster orbits (physics model 6; eleven mission versions +1)

Issue #281. Near the Moon a flight now feels its gravity to degree 50 instead of 4 ("Force model" above; the evidence is in `docs/lunar-gravity.md`). Low
orbits wander and many decay within weeks or months, as real ones did; some inclinations hold.

Earth, Mars and Venus have their gravity to degree 18 and Mercury to 16 (`docs/planet-gravity.md`), instead of 4, zonal terms only, and none. After a day 300 km up a flight is typically 2 km from
where it was at Earth, 30 at Mars, 6 at Venus and 17 at Mercury, and after a month 70, 1,100, 200 and 440. Interplanetary flights start from low Earth orbit, so they change too.

Jupiter's four large moons have their shape for a craft too: J2 and C22, where they were point masses (`docs/galilean-gravity.md`). A 100 km orbit differs by some
600 to 1,450 km of place after a day at Io and 6 to 17 km at Callisto.

And flights near any planet or moon are computed faster ("Force model" above, "Far bodies together"): a month in low orbit takes about half to four fifths of the time it took, the finer gravity included. That changes every flight by rounding, and a flyby enlarges rounding: a flight
of years that passes planets can end somewhere else, as it does already when only its tolerance changes.

While a node is dragged, the preview flies the Moon's field to degree 20 only (`rough-preview.ts`; `docs/lunar-gravity.md`, "A coarser preview"). The replay after the drag, and all that is
scored, saved or submitted, flies the whole field.

- **Campaign.** 50 of the 71 references still complete their missions as they were. 21 were solved again: all six of `mars-orbit` and of `venus-to-mercury`, five of `jupiter-saturn` (not Baikonur),
  `mars-flyby` from Cape Canaveral and Kourou, `venus-flyby` from Baikonur and `earth-escape` from Tanegashima. A few hours to a day in the parking orbit are enough to leave it some km elsewhere, which an
  interplanetary flight enlarges. A mission whose par or limits change has a new version:

  | Mission | Version | Par before | Par now |
  | --- | --- | --- | --- |
  | `plane-change` | 5 → 6 | 10,076.1 m/s, 25,221 s | 25,252 s |
  | `geo-from-leo` | 8 → 9 | 13,302.1 m/s, 322,646 s | 282,366 s |
  | `geo-from-leo.comsat` | 3 → 4 | 12,857.9 m/s, 408,805 s | 419,996 s |
  | `lunar-flyby` | 7 → 8 | 12,165.3 m/s, 378,384 s | 378,374 s |
  | `lunar-free-return` | 6 → 7 | 12,183.6 m/s, 751,580 s | 751,518 s |
  | `lunar-orbit` | 6 → 7 | 13,137.3 m/s, 368,640 s | 368,709 s |
  | `venus-flyby` | 6 → 7 | 13,287.9 m/s, 14,873,940 s | 14,874,699 s |
  | `mars-flyby` | 6 → 7 | 12,658.6 m/s, 27,331,347 s | 12,662.3 m/s, 27,331,504 s |
  | `mars-orbit` | 6 → 7 | 13,909.3 m/s (Kourou), 26,099,120 s | 13,901.9 m/s (Cape Canaveral), 26,068,511 s |
  | `venus-to-mercury` | 7 → 8 | 13,607.3 m/s (Tanegashima), 25,971,872 s | 13,591.5 m/s (Kourou), 26,020,072 s |
  | `jupiter-saturn` | 7 → 8 | 16,438.2 m/s, 201,708,872 s | 16,437.8 m/s, 201,665,547 s |

  Limits move with the references, by at most 60 m/s and 2 days between planets, and at most 3.8 hours for `geo-from-leo.comsat` (`campaign-sites.ts`). `earth-escape` and `solar-escape` keep their versions, par and limits.
- **Historical flights.** All three are navigated again: the L1 station (775.5 m/s instead of 776.4), MESSENGER (2,682.8 instead of 2,688.7) and Parker (512.4 instead of 529.9), the last two from
  designs solved again. Every flyby is within a kilometer or so of its design.
- **Players' plans.** A save or link of model 5 becomes one of model 6 with its clock, seeds and flown burns; if the flight had begun, a notice says that it may
  now miss its target and may need a correction burn. Its path moves most after long in a low orbit, near the Moon, the inner planets or Jupiter's moons, and after planets' flybys. A flight that now ends in an impact behind its clock is over, and can be rewound to before it (`flight.ts` `openPlan`). Models 3
  and 4 open at their start, as before.
- **Leaderboard.** Only model 6 is accepted. The verifier's worst case is about 26 s of its 45 s (it was 28 s) ("Verifier" above).
- **Frozen fixtures** of earlier releases are unchanged. The `-six-sites` ones are now checked on their own release's missions
  (`core/fixtures/frozen/mission-data-six-sites.json`, `src/fixtures/release-six-sites.ts`). New beside them: `engine-full-model6.json`, `lambda-parity-model6.json`,
  `src/fixtures/core-check-model6.json` and `model6-replay.ts`.

To release. **Every board starts empty and nothing is re-verified**, as with model 5: the physics version is part of a board's key.

1. Merge the PR, after the releases above are deployed and their re-verification has finished. The automatic deploy stops at the release gate; nothing is deployed yet.
2. Actions > Deploy > Run workflow, from main, with `version_change_acknowledged` checked. The leaderboard's template does not change.
3. The gate prints `reverify` commands and calls them pending. Do **not** run them for this release.

Old entries stay in the table under model 5. They could be re-verified later: `reverify` without `--from` flies a mission's stored plans again and files
those that still succeed, except for the missions with a new version, which need `--from` the old one. It would need a change first: a stored plan is flown as the model it was made
with, so model 5's would fly the older field.

#### Release: Mars's moons (physics model 7; mission versions unchanged)

Issue #420. Phobos and Deimos are in the game: on the map with their real shapes, pulling on a craft near Mars, passed, aimed at, kept near and hit ("Force model" above; paths, errors, costs and limits in
`docs/mars-moons.md`). They go along given paths and pull on the craft alone, so the planets and moons there were move as before, to the last bit.

- **Campaign.** All 71 references complete their missions as they were, with the same delta-v and time as they score. No mission was solved again: pars, limits and versions stay.
  Of the 84 results frozen for model 6 (`engine-full-model6.json`), 72 are the same in model 7 to the last bit; the other twelve are `mars-flyby` and `mars-orbit` from each site.
- **Historical flights.** All three fly as they did, to the last bit; only the model written in their plans is new.
- **Players' plans.** A save or link of model 5 or 6 becomes one of model 7 with its clock, seeds and flown burns. If the flight had begun, a notice says what may differ: for model 6, only the way near Mars. Models 3
  and 4 open at their start, as before.
- **Leaderboard.** Only model 7 is accepted. The verifier's worst case stays the one low over the Moon, about 26 s of its 45 s ("Verifier" above).
- **Frozen fixtures** of earlier releases are unchanged. The `-model6` ones are now checked on their own release's missions (`core/fixtures/frozen/mission-data-model6.json`, `src/fixtures/release6.ts`). New beside
  them: `engine-full-model7.json`, `lambda-parity-model7.json`, `src/fixtures/core-check-model7.json` and `model7-replay.ts`.

To release. **Every board starts empty and nothing is re-verified**, as with models 5 and 6: the physics version is part of a board's key.

1. Merge the PR, after the releases above are deployed and their re-verification has finished. The automatic deploy stops at the release gate; nothing is deployed yet.
2. Actions > Deploy > Run workflow, from main, with `version_change_acknowledged` checked. The leaderboard's template does not change.
3. The gate prints `reverify` commands and calls them pending. Do **not** run them for this release.

Old entries stay in the table under model 6.

## Deploy pipeline

On a push to main, once every CI job has passed (there, or in the pull request's run of the same tree:
"Reusing the pull request's result" above), the `deploy` job
(`.github/workflows/deploy.yml`, GitHub environment `production`) deploys that exact commit:

1. Guards: runs only from main and only for a commit of main; an automatic run whose commit is
   no longer main's head stops (the newer push's run deploys the newer commit, so a slow old run
   cannot roll a new deploy back), unless only documentation is newer: that push deploys nothing. One deploy at a time (`concurrency: deploy-production`, never
   canceled half-way).
2. Release gate (`scripts/release-gate.mjs`): compares this commit's physics version and mission
   versions (`admin.mjs missions` of a fresh `pnpm build:leaderboard`) with what the live
   `/api/leaderboard/missions` serves. If the physics version or any existing mission's version
   differs, it **stops before deploying anything** and prints, in the run summary, the exact
   `reverify` commands (see "Re-verification" above). Reason: such a deploy empties those boards
   until the stored plans are re-flown, re-verification needs table write access that the deploy
   role deliberately does not have, and it must be checked with a dry run by a person. Deploying
   blindly and flagging "pending" would leave boards empty for however long nobody notices.
3. AWS credentials through GitHub OIDC (`infra/github-deploy-role.yaml`); no keys anywhere.
4. Pre-flight: both stacks are readable, and the deployed leaderboard template is identical to
   this commit's `infra/leaderboard.yaml`. The role can only swap the bundle; a template change
   is deployed by hand once (below), then automation resumes.
5. `scripts/deploy-leaderboard.sh` (it runs `pnpm test` again, builds and uploads the Node
   bundle and the Rust verifier, updates the stack), with `IP_HASH_SALT` and `EXPOSE_PLANS`
   forced empty, so CloudFormation keeps the stored salt and setting. The salt is not stored in
   GitHub at all. The verifier zip comes from the workflow's `verifier` job, which builds it with
   `core/scripts/package-lambda.sh` on an arm64 runner (the Lambda's architecture) on every deploy.
6. `scripts/deploy.sh` (site), same commit.
7. Smoke check (`scripts/smoke-check.mjs`, Chromium against the live site): the missions endpoint
   serves exactly this commit's physics and mission versions (polled for up to 4 minutes: the
   reply may be cached for 60 s), `/` loads with no console errors, and `/check.html` reports
   PASS overall and for its model-2 and staged replays, from a build with this commit's model and data
   fingerprint. Any failure fails the job, and the run summary says what was deployed and what
   to do. The same check runs by hand: `pnpm build:leaderboard && SITE_URL=https://<site> node scripts/smoke-check.mjs`.
8. Verifier check (`scripts/leaderboard-check.mjs`): the deployed `verify` function accepts the
   lunar free return's reference plan with its known score, delta-v, time and digest and refuses
   a tampered copy (its burn a minute early), and the live submit route refuses the tampered
   copy as `objectives-not-met` with the same digest (a refusal writes nothing to the boards).
   Its plans (`scripts/leaderboard-check-plans.json`) carry the physics version; after a physics
   or mission version change regenerate them with `core/ts/gen-check-plans.vec.ts` (step 0 of
   "Re-verification"; the step is skipped while re-verification is pending, so a stale file
   first fails the next automatic deploy). By hand: `SITE_URL=https://<site> LEADERBOARD_STACK=<stack>
   AWS_PROFILE=<profile> node scripts/leaderboard-check.mjs` (`CHECK_REPEAT=n` prints latencies).

Pull requests (from forks or not) can never reach the role: the deploy job runs only for
`push` events on main, the `production` environment accepts only main, and the role's trust
policy accepts only tokens whose subject is this repository's `production` environment on
`refs/heads/main` (a pull request's subject is `repo:<owner>/<repo>:pull_request`).

### Automatic deploy: one-time setup

Prerequisites: the site and leaderboard stacks exist and were deployed by hand as above (the
first leaderboard deploy sets the salt). Placeholders: `<owner>/<repo>`, `<profile>`,
`<site-stack>`, `<leaderboard-stack>`, `<artifact-bucket>`, `<site.example.com>`.

```sh
# 1. Does the account already have GitHub's OIDC provider? (then CreateOidcProvider=false)
aws iam list-open-id-connect-providers --profile <profile>

# 2. The role stack (needs CAPABILITY_IAM). Bucket and distribution from the site stack's outputs.
out() { aws cloudformation describe-stacks --profile <profile> --region us-east-1 --stack-name "$1" \
  --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue" --output text; }
aws cloudformation deploy --profile <profile> --region us-east-1 \
  --stack-name sendit-github-deploy --template-file infra/github-deploy-role.yaml \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides Repository=<owner>/<repo> CreateOidcProvider=true \
    SiteStackName=<site-stack> SiteBucketName="$(out <site-stack> BucketName)" \
    DistributionId="$(out <site-stack> DistributionId)" \
    LeaderboardStackName=<leaderboard-stack> ArtifactBucket=<artifact-bucket>
ROLE_ARN="$(out sendit-github-deploy RoleArn)"

# 3. Make the OIDC subject carry the branch as well as the environment (the trust policy expects
#    repo:<owner>/<repo>:environment:production:ref:refs/heads/main).
gh api -X PUT repos/<owner>/<repo>/actions/oidc/customization/sub \
  -F use_default=false -f 'include_claim_keys[]=repo' -f 'include_claim_keys[]=context' -f 'include_claim_keys[]=ref'

# 4. The environment, accepting deployments from main only. Add required reviewers in
#    Settings > Environments > production if every deploy should wait for a manual approval.
gh api -X PUT repos/<owner>/<repo>/environments/production \
  -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api -X POST repos/<owner>/<repo>/environments/production/deployment-branch-policies -f name=main -f type=branch

# 5. Configuration. The role ARN is a secret only to keep the account id out of public logs;
#    the rest are plain environment variables. Nothing here is the IP-hash salt.
gh secret set AWS_DEPLOY_ROLE_ARN --env production --repo <owner>/<repo> --body "$ROLE_ARN"
gh variable set SITE_URL          --env production --repo <owner>/<repo> --body https://<site.example.com>
gh variable set SITE_STACK        --env production --repo <owner>/<repo> --body <site-stack>
gh variable set LEADERBOARD_STACK --env production --repo <owner>/<repo> --body <leaderboard-stack>
gh variable set ARTIFACT_BUCKET   --env production --repo <owner>/<repo> --body <artifact-bucket>

# 6. Switch automatic deploys on (a repository variable: ci.yml reads it before the environment).
gh variable set DEPLOY_ENABLED --repo <owner>/<repo> --body true
```

| name | kind | sensitive | used for |
|---|---|---|---|
| `DEPLOY_ENABLED` | repository variable | no | kill switch: automatic deploys run only while it is `true` |
| `AWS_DEPLOY_ROLE_ARN` | `production` secret | mildly (account id) | the role to assume |
| `SITE_URL` | `production` variable | no | release gate, smoke check, environment link |
| `SITE_STACK`, `LEADERBOARD_STACK` | `production` variables | no | passed to the two scripts |
| `ARTIFACT_BUCKET` | `production` variable | no | bundle bucket for `deploy-leaderboard.sh` |
| IP-hash salt | none | yes | never in GitHub: set once by the manual first deploy, kept by CloudFormation |

### Pause, bypass, roll back

- Pause: `gh variable set DEPLOY_ENABLED --repo <owner>/<repo> --body false` (CI still runs; the
  deploy job is skipped). To stop every deploy, manual ones included, also disable the workflow:
  `gh workflow disable Deploy`, or add required reviewers to `production` and decline.
- Redeploy or roll back: Actions > Deploy > Run workflow (from main), `sha` = the commit of main
  to deploy (empty = main's head), or `gh workflow run Deploy --ref main -f sha=<commit>`. The
  same gate, pre-flight and smoke check apply; rolling back across a version change is stopped
  by the gate like any other version change.
- Deploy a physics or mission version change: preferably by hand (next section, then the
  `reverify` commands the gate printed). Or run the Deploy workflow with
  `version_change_acknowledged` checked: it deploys, and the summary marks re-verification as
  pending; run the printed commands immediately.
- If a deploy fails: a failed leaderboard update is rolled back by CloudFormation and the site is
  left alone. If the leaderboard deployed but the site did not, the server runs the new commit
  and players the old site: re-run the job (both scripts are idempotent) or roll back. If the
  smoke check fails, both are live: roll back to the last good commit, then investigate.

### Deploy by hand

Still works exactly as before, with an operator profile, and is required for the first deploy,
for changes to `infra/*.yaml`, and preferably for version changes:

```sh
AWS_PROFILE=<profile> SITE_STACK=<site-stack> ARTIFACT_BUCKET=<artifact-bucket> \
  scripts/deploy-leaderboard.sh <leaderboard-stack>
AWS_PROFILE=<profile> scripts/deploy.sh <site-stack>
pnpm build:leaderboard && SITE_URL=https://<site.example.com> node scripts/smoke-check.mjs
```

Pause automatic deploys first (`DEPLOY_ENABLED=false`) if a push could land meanwhile; the
role stack (`infra/github-deploy-role.yaml`) needs a redeploy only if a stack, bucket or
distribution it names changes.
