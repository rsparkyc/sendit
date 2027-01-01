/** Messages between the main thread and the physics worker. Buffers are transferred, not copied. */

export type ToWorker =
  /** Build chunk k (and post it, plus any intermediate chunks it needed). */
  | { type: 'build'; k: number }
  /** The Rust core's module, compiled once by the page (core-module.ts), or why it could not be. */
  | { type: 'core-module'; module: WebAssembly.Module | null; error: string | null };

export type FromWorker =
  | { type: 'chunk'; k: number; coeffs: Float64Array; ms: number }
  /** The core failed: this worker builds nothing from now on, unless `recovered` (it stopped, and there is a new one: core-trap.ts). */
  | { type: 'core-error'; message: string; recovered?: boolean }
  /** Finished the build request for k. */
  | { type: 'done'; k: number }
  | { type: 'error'; message: string; k?: number };

// ---------------------------------------------------------------------------
// Replay worker (replay-worker.ts): flies the plan in the Rust core (the replay
// that scores a flight) and returns its result with trajectory samples.

export type ToReplay =
  /** Chunks the main thread already has (a respawned worker starts with these). */
  | { type: 'chunks'; chunks: { k: number; coeffs: Float64Array }[] }
  /**
   * Fly `plan` as known at the game clock `now` (mission time; null: not begun): its flown burns with what tracking
   * makes of their errors by then, the rest as commanded. `update`: only the clock has moved since the last run.
   */
  | { type: 'run'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; now: number | null; update: boolean }
  /**
   * Drag preview (the maneuver gizmo): `plan` is an edit of burn `burn` of the plan the worker last replayed in
   * full; fly it from just before that burn, a time slice at a time, posting each slice. A newer message goes first; the
   * rest of the flight of an earlier one is still flown in between (replay-worker.ts runPreview).
   */
  | { type: 'preview'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; burn: number }
  /** The Rust core's module, compiled once by the page (core-module.ts), or why it could not be. */
  | { type: 'core-module'; module: WebAssembly.Module | null; error: string | null }
  /** A burn is firing: fly the coast if the engine shut down at `t` (mission time) from run `id`, with its band up to `until` (absolute s; null: none; cut.ts). Always answered. */
  | { type: 'cut'; id: number; t: number; until: number | null }
  /** Fly run `id` with no burn from `burn` on, for a drag of that burn's time (burn-way.ts). (The next burn's coast comes with the run.) */
  | { type: 'way'; id: number; burn: number }
  /**
   * Tests only (window.sendit.setExact): fly later runs and previews without burn execution errors (CoreEngine.setExact,
   * #165), flown burns included. The game never sends it, and the leaderboard's verifier always flies with the errors.
   */
  | { type: 'exact'; on: boolean }
  /** The lunar field of drag previews (rough-preview.ts), sent once to a new worker; without it they fly as the replay does. */
  | { type: 'rough'; rough: import('./rough-preview').RoughPreview };

export type FromReplay =
  | { type: 'ready' }
  /** A chunk this worker built (from the checkpoint asset) for a flight's span. */
  | { type: 'chunk'; k: number; coeffs: Float64Array }
  /** A long flight: chunks run `id` is going to build one after another, in order, unless they come as 'chunks' first. */
  | { type: 'wants'; id: number; ks: number[] }
  /** ... and how many of its `total` chunks are still to come. */
  | { type: 'loading'; id: number; left: number; total: number }
  /** Run `id` has its ephemeris span and is now propagating. */
  | { type: 'replaying'; id: number; chunkMs: number }
  | {
      type: 'result';
      id: number;
      result: import('./mission-layer').ReplayResult;
      evaluation: import('./mission-layer').Evaluation | null;
      samples: Float64Array;
      ms: number;
      /** Non-null for a preview: the plan was flown only to this mission time (s), not scored. */
      preview: number | null;
      /** What tracking knew when this was flown; null when no flown burn's error is open. */
      tracking: import('./tracking').Tracked | null;
    }
  | { type: 'error'; id: number; message: string }
  /**
   * A slice of drag preview `id`: samples after time `from` (absolute s) up to `t`; `done` at the end of the flight. Before the `first`
   * one's `from` the trajectory is the last full replay's.
   */
  | { type: 'preview'; id: number; from: number; samples: Float64Array; t: number; first: boolean; done: boolean; ms: number }
  /** The coast from run `id`'s next burn (k) with no further burns (display only, issue #203). Sent just before its 'result'. */
  | { type: 'coast'; id: number; k: number; coast: Float64Array | null }
  /** The answer to 'way' (null: it could not be flown, or a newer run is in the core). */
  | { type: 'way'; id: number; burn: number; coast: Float64Array | null }
  /** The coast if the firing burn shut down now: just before run `id`'s results (`first`, no band yet), or the answer to 'cut' (null: it could not be flown). */
  | { type: 'cut'; id: number; first: boolean; cut: import('./cut').Cut | null; ms: number }
  /** The error band of run `id` (next burn: k): the legs flown so far (a later one replaces it; `done`: the last one). */
  | { type: 'band'; id: number; k: number; legs: import('./ahead').BandLeg[]; runs: number; ms: number; spread: import('./ahead').Spread; done: boolean }
  /** Drag preview `id` cannot resume (no full replay of the same plan before the burn): replay it in full. */
  | { type: 'preview-unavailable'; id: number }
  /** The core failed: the worker cannot fly anything from now on (each run answers with an error), unless `recovered` (it stopped, and there is a new one: core-trap.ts). */
  | { type: 'core-error'; message: string; missionId?: string; recovered?: boolean };

// ---------------------------------------------------------------------------
// Planner worker (planner-worker.ts): porkchop grids, departure burns, the
// differential corrector and flyby-chain checks. Advisory: it returns plans
// whose new burns are ordinary nodes, plus measurements from the real replay.

export interface PorkchopRequest {
  departure: string;
  arrival: string;
  depStart: number;
  depEnd: number;
  nDep: number;
  arrStart: number;
  arrEnd: number;
  nArr: number;
}

export interface FlybyTarget {
  body: string;
  /** Requested closest-approach altitude, m. */
  altitude: number;
  /** B-plane side, deg (see transfer.ts PassSide); null keeps the current side. */
  theta: number | null;
  /** Lambert arrival time (s TDB) when refining a fresh departure; enables the position stage. */
  tArr: number | null;
}

/** A correction at another time (`at`: mission time of its middle, what the planner is asked with; `start`: its ignition, what is shown): the delta-v it would likely take and the miss it would leave (95 %). */
export interface CorrectionOption {
  at: number;
  start: number;
  dv: number;
  within: number;
  /** With a stop after this one: what the miss left would typically cost to make up after the pass, m/s. */
  later: number | null;
}

export interface StageReport {
  label: string;
  converged: boolean;
  /** Final miss of that stage, m. */
  miss: number;
  iterations: number;
  evaluations: number;
  ms: number;
}

export type ToPlanner =
  /** The Rust core's module, compiled once by the page (core-module.ts), or why it could not be. */
  | { type: 'core-module'; module: WebAssembly.Module | null; error: string | null }
  /** `upTo`: the last chunk the jobs after it want, those included that the worker builds itself. */
  | { type: 'chunks'; chunks: { k: number; coeffs: Float64Array }[]; upTo: number }
  | { type: 'porkchop'; id: number; req: PorkchopRequest }
  | { type: 'cancel'; id: number }
  /** Before every job: what is known of the errors of its plan's flown burns (tracking.ts planningLevels): it plans from the best estimate. */
  | { type: 'tracking'; levels: number[] | null }
  /** Tests only (window.sendit.setExact): plan with flights without burn execution errors (see ToReplay 'exact'). */
  | { type: 'exact'; on: boolean }
  | { type: 'departure'; id: number; plan: import('./mission-layer').MissionPlan; departure: string; vInf: number[]; tDep: number; tArr: number }
  | { type: 'correct'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; burn: number; target: FlybyTarget }
  /**
   * The leg of a flyby chain after its stop chain.at, a flyby: the correction burn that takes the least together with what
   * the rest of the chain then takes, over its time and the arrival's (leg-solver.ts, planning/chain-rest.ts). The burn
   * comes last in the plan. altitude: how high that flyby passes; arrival: how high to pass the last stop, m.
   * near: only burns this long (days; ticks of another system than the Sun's) after the flyby, each beginning at the delta-v of one for nearly the same leg (null: all).
   */
  | { type: 'leg'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; altitude: number; arrival: number; near: { days: number; dv?: readonly [number, number, number] }[] | null; chain: Omit<import('./planning-layer').FlownChain, 'soi' | 'arrival'>; arrivalOrbit: import('./planning-layer').ArrivalOrbit }
  /**
   * A departure that the stage at burn `burn` cannot complete (the burn asks more than it has): that stage burns out and is
   * dropped, and the next one finishes, worked out together toward the first stop. `leave`: the chain's v-infinity at the
   * departure, m/s. The rest as for 'leg'.
   */
  | { type: 'split'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; burn: number; leave: number[]; target: FlybyTarget & { tArr: number }; vInf: number[]; nextStop: number | null }
  /**
   * The next correction (#207): one burn toward the encounter with target.body, from the best estimate of the flight.
   * `now`: the game clock. `at`: when (the burn's middle; null: as soon as possible). `replace`: a burn ahead that it
   * takes the place of. `nextStop`: the planned time (s TDB) at the stop after this one, if there is one: arriving on time
   * (target.tArr) is then worth something. See planner-core.ts.
   */
  | { type: 'correction'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; now: number; target: FlybyTarget; at: number | null; replace: number | null; nextStop: number | null }
  /**
   * legs: per leg way round, revolutions and branch, or a resonant return (planning/flyby.ts LegSpec). tofWindows: a
   * date search (windowDays) bounds each leg's flight time by tofWindows instead of a date window. arrivalOrbit: what
   * happens at the last stop (default: a flyby). search: look for dates in these ranges instead (planning/chain-search.ts); the
   * answer has the legs with the crank angles found.
   */
  | { type: 'chain'; id: number; /** What it goes around (default: the body everything goes around). */ central?: string; seq: string[]; times: number[]; windowDays: number | null; legs?: import('./planning-layer').LegSpec[]; tofWindows?: [number, number][]; arrivalOrbit?: import('./planning-layer').ArrivalOrbit; /** As in ChainOptions; a search takes none. */ headStart?: number[]; /** Without a range: as far as the planet positions held around the first departure go. */ search?: Omit<import('./planning-layer').DateSearch, 'range'> & { range?: import('./planning-layer').DateSearch['range'] } }
  /** A capture burn at the closest approach to `body` near tPeri (s TDB), the plan's last burn, into an orbit of these altitudes, m. */
  | { type: 'capture'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; body: string; tPeri: number; periapsis: number; apoapsis: number }
  /** Tours of a planet's moons to a goal there (moon-types.ts). plan: the flight that comes to it, whose arrival near ask.t is read; null: as ask has it. */
  | { type: 'moon-search'; id: number; plan: import('./mission-layer').MissionPlan | null; ask: import('./moon-types').MoonAsk; /** Go on from this tour (MoonNext.tour) instead of from the arrival. */ from?: import('./planning-layer').MoonCapture }
  /** The passes that can follow a tour's last one (null: the first after the capture). Quick with the ask of a `moon-search` answer and plan null; with a plan the arrival is read from its flight first, which takes a second, and the first time for an arrival the ways to begin are worked out, a few seconds. */
  | { type: 'moon-next'; id: number; plan: import('./mission-layer').MissionPlan | null; ask: import('./moon-types').MoonAsk; tour: import('./planning-layer').MoonCapture | null }
  /** One of them as burns at the end of the plan, up to the goal; takes a minute or two. Can be canceled. */
  | { type: 'moon-fly'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; ask: import('./moon-types').MoonAsk; capture: import('./planning-layer').MoonCapture; /** Tours to go on to when that one cannot be flown to its end, at most `tries` in all (default 3), none begun later than `minutes` (default 5). */ others?: import('./planning-layer').MoonCapture[]; tries?: number; minutes?: number };

/** A leg of a chain as the replay flies it. */
export interface LegOption {
  /** The plan with the burn; as it was, when none is needed. */
  plan: import('./mission-layer').MissionPlan;
  /** The burn, and what the stage that fires it has for it, m/s; null: none is needed. */
  burn: { index: number; dv: number; has: number } | null;
  /** Days after the flyby it is fired. */
  days: number | null;
  measured: { t: number; altitude: number; speed: number; impact: boolean; outcome: string };
  side: number;
  /** The altitude asked at the stop, and the rest of the chain as it is then best flown: dates and legs. */
  asked: number;
  rest: { times: number[]; legs: import('./planning-layer').LegSpec[] };
  /** What the rest should take after this leg, m/s. */
  after: number;
}

export type FromPlanner =
  | { type: 'ready' }
  /** The core did not load: every job answers with an error; or, `recovered`, it stopped and there is a new one (core-trap.ts). */
  | { type: 'core-error'; message: string; recovered?: boolean }
  /** After each job: propagations so far in this worker (all in the Rust core). */
  | { type: 'core-stats'; core: number }
  | { type: 'progress'; id: number; done: number; total: number; label: string; moons?: import('./moon-types').MoonProgress }
  | {
      type: 'porkchop';
      id: number;
      ms: number;
      grid: { nDep: number; nArr: number; depTimes: Float64Array; arrTimes: Float64Array; c3: Float64Array; vInfArr: Float64Array; dvTotal: Float64Array; dla: Float64Array; rla: Float64Array; theta: Float64Array; vInfDep: Float64Array };
    }
  | ({ type: 'moon-search'; id: number; ms: number } & import('./moon-types').MoonSearchAnswer)
  | ({ type: 'moon-next'; id: number; ms: number } & import('./moon-types').MoonNextAnswer)
  | ({ type: 'moon-fly'; id: number; ms: number } & import('./moon-types').MoonFlyAnswer)
  | { type: 'departure'; id: number; plan: import('./mission-layer').MissionPlan; index: number; dv: number; asymptoteErrorDeg: number; tImpulse: number; ms: number; warning: string | null; split: { plan: import('./mission-layer').MissionPlan; first: number; second: number } | null }
  | {
      type: 'correct';
      id: number;
      ok: boolean;
      message: string;
      plan: import('./mission-layer').MissionPlan | null;
      stages: StageReport[];
      /** Closest approach measured in the real replay of the corrected plan. */
      measured: { t: number; altitude: number; speed: number; impact: boolean; outcome: string } | null;
      /** Corrector's own prediction (for comparison), m altitude. */
      predicted: number | null;
      /** The side it passes on, deg (transfer.ts PassSide). */
      side: number | null;
      /** The flight as flown (with burn execution errors) passes within flownTolerance of the requested altitude. */
      onTarget: boolean;
      ms: number;
    }
  | {
      type: 'leg';
      id: number;
      ok: boolean;
      message: string;
      /** Ways to fly it, the best first by what they and the rest of the chain should take; a second one only when it is close. */
      options: LegOption[];
      /** The burn there is not enough propellant for, and what the stage that fires it has, m/s. */
      burn: { index: number; dv: number; has: number } | null;
      /** What was tried: days after the flyby, the delta-v it takes (null: found none), and as a vector. */
      tried: { days: number; dv: number | null; burn?: readonly [number, number, number] }[];
      ms: number;
    }
  | {
      type: 'split';
      id: number;
      ok: boolean;
      message: string;
      plan: import('./mission-layer').MissionPlan | null;
      /** The two parts: burn index, delta-v, what the stage has for it, m/s, and how long it burns, s. Null: none was found. */
      parts: { index: number; dv: number; has: number; duration: number }[] | null;
      measured: { t: number; altitude: number; speed: number; impact: boolean; outcome: string } | null;
      side: number | null;
      onTarget: boolean;
      ms: number;
    }
  | {
      type: 'capture';
      id: number;
      ok: boolean;
      message: string;
      /** The plan with the burn (`index`); null when there is none. */
      plan: import('./mission-layer').MissionPlan | null;
      index: number;
      /** Its delta-v, m/s, and length, s. */
      dv: number;
      duration: number;
      /** What the stage that would fire it has left, m/s, when that is too little; else null. */
      has: number | null;
      /** The orbit after it, altitudes in m: as the real replay flies the next pass of each, or from its state after the burn if the flight ends before. One that ends in the body has no plan, and the height it ended at for its periapsis. */
      orbit: { periapsis: number; apoapsis: number; flown: boolean } | null;
      /** The closest approach it is burned at, as the replay flies it with the burn, m altitude; null: not flown. */
      pass: number | null;
      ms: number;
    }
  | {
      type: 'correction';
      id: number;
      ok: boolean;
      message: string;
      /**
       * fine: the pass is on target already, as far as anyone can tell. small: less than the engine can do accurately.
       * wait: it would hardly improve the pass, since tracking does not know enough yet. worth: it would.
       */
      verdict: 'fine' | 'small' | 'wait' | 'worth' | null;
      /** The plan with the correction (burn `index`); null when there is none worth a burn. */
      plan: import('./mission-layer').MissionPlan | null;
      index: number;
      /** Mission time of its middle, its ignition, delta-v, and the 1-sigma cutoff error of the engine that fires it, m/s. */
      at: number;
      start: number;
      dv: number;
      precision: number;
      /** Separation added so the spacecraft fires it (mission time, s), or null. */
      separation: number | null;
      /** Closest approach with the correction, s TDB. */
      tEnc: number;
      /** The pass with no correction, by the estimate: 95 % of flights are within `within` of it and within `off` of the altitude asked. */
      before: { altitude: number; t: number; within: number; off: number; hit: number; later: number | null } | null;
      /** With it: 95 % of flights are within `within` of the altitude asked; what tracking and its own error each make of that; and `again`, should it be worked out again just before it fires. */
      after: { altitude: number; t: number; within: number; hit: number; tracking: number; own: number; again: number; later: number | null } | null;
      options: CorrectionOption[];
      log: string[];
      ms: number;
    }
    /** Per flyby: the B-plane side (deg) of the turn toward the next body (planning/flyby.ts turnSide). */
  | { type: 'chain'; id: number; times: number[]; result: import('./planning-layer').ChainResult; legs?: import('./planning-layer').LegSpec[]; flyable: boolean; sides: number[]; evaluations: number; ms: number }
  | { type: 'error'; id: number; message: string };
