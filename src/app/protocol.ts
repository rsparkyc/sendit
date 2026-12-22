/** Messages between the main thread and the physics worker. Buffers are transferred, not copied. */

export type ToWorker =
  /** Build chunk k (and post it, plus any intermediate chunks it needed). */
  | { type: 'build'; k: number }
  /** The Rust core's module, compiled once by the page (core-module.ts), or why it could not be. */
  | { type: 'core-module'; module: WebAssembly.Module | null; error: string | null };

export type FromWorker =
  | { type: 'chunk'; k: number; coeffs: Float64Array; ms: number }
  /** The core failed (load or build): this worker builds nothing from now on. */
  | { type: 'core-error'; message: string }
  /** Finished the build request for k. */
  | { type: 'done'; k: number }
  | { type: 'error'; message: string; k?: number };

// ---------------------------------------------------------------------------
// Replay worker (replay-worker.ts): flies the plan in the Rust core (the replay
// that scores a flight) and returns its result with trajectory samples.

export type ToReplay =
  /** Chunks the main thread already has (a respawned worker starts with these). */
  | { type: 'chunks'; chunks: { k: number; coeffs: Float64Array }[] }
  /** Fly `plan`; `k`: its burns behind the time cursor (ahead.ts burnsFlown), so what is ahead is drawn from there. */
  | { type: 'run'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; k: number }
  /** The cursor passed a burn: what is ahead of it for the plan of run `id` (the latest full one) is now from burn k on. */
  | { type: 'ahead'; id: number; k: number }
  /**
   * Drag preview (the maneuver gizmo): `plan` is an edit of burn `burn` of the plan the worker last replayed in
   * full; fly it from just before that burn, a time slice at a time, posting each slice. A newer message ends it.
   */
  | { type: 'preview'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; burn: number; k: number }
  /** The Rust core's module, compiled once by the page (core-module.ts), or why it could not be. */
  | { type: 'core-module'; module: WebAssembly.Module | null; error: string | null }
  /**
   * Tests only (window.sendit.setExact): fly later runs and previews without burn execution errors (CoreEngine.setExact,
   * #165), for browser specs about something other than the errors. The game never sends it; the leaderboard's
   * verifier always flies with the errors, so an exact flight does not verify.
   */
  | { type: 'exact'; on: boolean };

export type FromReplay =
  | { type: 'ready' }
  /** A chunk this worker built (from the checkpoint asset) for a flight's span. */
  | { type: 'chunk'; k: number; coeffs: Float64Array }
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
    }
  | { type: 'error'; id: number; message: string }
  /**
   * A slice of drag preview `id`: samples after time `from` (absolute s; the first slice of a preview starts
   * there, the trajectory before it is the last full replay's), up to `t`; `done` at the end of the flight.
   */
  | { type: 'preview'; id: number; from: number; samples: Float64Array; t: number; first: boolean; done: boolean; ms: number }
  /**
   * What is ahead of the time cursor in run `id`'s plan, with its first k burns flown (display only, issue #203): the
   * planned flight (burns from k on as commanded) and the coast with none of them. Sent before the run's 'result'
   * (the scored flight), and again when the cursor passes a burn.
   */
  | { type: 'planned'; id: number; k: number; result: import('./mission-layer').ReplayResult; samples: Float64Array; coast: Float64Array | null; ms: number }
  /** The error band around run `id`'s planned path from burn k on: the legs flown so far (a later one replaces it). */
  | { type: 'band'; id: number; k: number; legs: import('./ahead').BandLeg[]; runs: number; ms: number }
  /** Drag preview `id` cannot resume (no full replay of the same plan before the burn): replay it in full. */
  | { type: 'preview-unavailable'; id: number }
  /** The core failed (load or run): the worker cannot fly anything from now on (each run answers with an error). */
  | { type: 'core-error'; message: string; missionId?: string };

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
  | { type: 'chunks'; chunks: { k: number; coeffs: Float64Array }[] }
  | { type: 'porkchop'; id: number; req: PorkchopRequest }
  | { type: 'cancel'; id: number }
  /** Tests only (window.sendit.setExact): plan with flights without burn execution errors (see ToReplay 'exact'). */
  | { type: 'exact'; on: boolean }
  | { type: 'departure'; id: number; plan: import('./mission-layer').MissionPlan; departure: string; vInf: number[]; tDep: number; tArr: number }
  | { type: 'correct'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; burn: number; target: FlybyTarget }
  /**
   * Correction trims (#171): midcourse trims of the spacecraft in the coast after burn `after`, toward the encounter
   * with target.body, each solved against the flight actually flown (burn execution errors included). See planner-core.ts.
   */
  | { type: 'trims'; id: number; plan: import('./mission-layer').MissionPlan; missionId: string; after: number; target: FlybyTarget }
  /**
   * legs: per leg way round, revolutions and branch, or a resonant return (planning/flyby.ts LegSpec). tofWindows: a
   * date search (windowDays) bounds each leg's flight time by tofWindows instead of a date window.
   */
  | { type: 'chain'; id: number; seq: string[]; times: number[]; windowDays: number | null; legs?: import('./planning-layer').LegSpec[]; tofWindows?: [number, number][] };

export type FromPlanner =
  | { type: 'ready' }
  /** The core did not load: every job answers with an error. */
  | { type: 'core-error'; message: string }
  /** After each job: propagations so far in this worker (all in the Rust core). */
  | { type: 'core-stats'; core: number }
  | { type: 'progress'; id: number; done: number; total: number; label: string }
  | {
      type: 'porkchop';
      id: number;
      ms: number;
      grid: { nDep: number; nArr: number; depTimes: Float64Array; arrTimes: Float64Array; c3: Float64Array; vInfArr: Float64Array; dvTotal: Float64Array; dla: Float64Array; rla: Float64Array; theta: Float64Array; vInfDep: Float64Array };
    }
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
      /** The flight as flown (with burn execution errors) passes within flownTolerance of the requested altitude. */
      onTarget: boolean;
      ms: number;
    }
  | {
      type: 'trims';
      id: number;
      /** Every trim was solved (the plan is in `plan`); onTarget says whether the flight as flown meets the request. */
      ok: boolean;
      message: string;
      plan: import('./mission-layer').MissionPlan | null;
      /** The trims added: burn index in `plan`, center time (s TDB), delta-v (m/s). */
      trims: { index: number; t: number; dv: number }[];
      /** Separation added so the spacecraft fires the trims (mission time, s), or null. */
      separation: number | null;
      /** Closest approach in the scoring replay of `plan` (as flown). */
      measured: { t: number; altitude: number; speed: number; impact: boolean; outcome: string } | null;
      /** Closest approach the solver predicts for the exact flight, m altitude. */
      predicted: number | null;
      onTarget: boolean;
      log: string[];
      ms: number;
    }
    /** Per flyby: the B-plane side (deg) of the turn toward the next body (planning/flyby.ts turnSide). */
  | { type: 'chain'; id: number; times: number[]; result: import('./planning-layer').ChainResult; sides: number[]; evaluations: number; ms: number }
  | { type: 'error'; id: number; message: string };
