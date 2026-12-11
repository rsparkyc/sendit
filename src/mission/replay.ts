/**
 * The result of replaying a mission plan, as the Rust core computes it
 * (core/src/mission/replay.rs; the browser gets it from CoreEngine.replayFull,
 * the leaderboard from the native verifier). The replay itself no longer exists
 * in TypeScript; these are the shapes the app reads, and the options the
 * mission rules declare (the core derives the same options from the mission id).
 *
 * Deterministic: the digest hashes the bits of every number in the result, so two
 * engines that agree on the digest agree on the whole result.
 */
import type { SphereSpec, TrajectoryEvent } from './events';
import type { AscentResult, DirectAscentOk } from './ascent';

export type Outcome =
  /** Flew the whole duration. */
  | 'completed'
  /** Hit a surface. Always a failure. */
  | 'impact'
  /** Entered an atmosphere; whether that is a failure is the mission's call (reentry objective). */
  | 'atmosphere'
  | 'invalid-plan'
  | 'version-mismatch'
  | 'unsupported-start'
  | 'step-limit'
  | 'event-limit'
  /** The physics threw (e.g. a degenerate orbital-frame burn). */
  | 'physics-error'
  /** Stopped by the caller (ReplayOptions.signal / shouldStop). */
  | 'aborted';

export interface BurnReport {
  /** Actual burn time, s (shorter than planned if the tanks ran dry or the flight ended). */
  readonly burnTime: number;
  readonly propellant: number;
  /** Rocket-equation delta-v from the real mass change, m/s. */
  readonly deltaV: number;
}

/** Where a launch start put the spacecraft (launch-kind plans only). */
export interface LaunchInsertion {
  /** Orbit insertion time, ephemeris time (epoch + ascent time). */
  readonly t: number;
  /** Barycentric [x, y, z, vx, vy, vz] at insertion, ephemeris frame. */
  readonly state: readonly number[];
  /** Earth-relative [x, y, z, vx, vy, vz] at insertion. Absent for a custom resolveLaunch. */
  readonly geocentric?: readonly number[];
  /** Parking-orbit inclination to Earth's equator of date, deg. Absent for a custom resolveLaunch. */
  readonly inclinationDeg?: number;
}

/** One stage of the vehicle in a replay (every plan; a format-1 plan has one: the spacecraft). */
export interface StageReport {
  readonly stage: number;
  /** Propellant burned, kg (in the ascent and after insertion). */
  readonly propellantUsed: number;
  /** Propellant it held when it separated or the flight ended, kg. */
  readonly propellantLeft: number;
  /** Rocket-equation delta-v this stage delivered, everything above it as payload, m/s (ascent + flight). */
  readonly deltaV: number;
  /** Of which during the abstract ascent (vehicle launch), m/s. */
  readonly ascentDeltaV: number;
  /**
   * Separation time, s after the epoch; null if it never separated. For a
   * stage dropped during the ascent: the ascent model's burnout time (see
   * ascent.ts; not tied to the plan's fixed insertion time). A separated
   * stage simply stops existing: it is not tracked or simulated further.
   */
  readonly separatedAt: number | null;
  /** True if it was dropped during the ascent. */
  readonly droppedInAscent: boolean;
}

export interface ReplayResult {
  /** outcome === 'completed'. */
  readonly ok: boolean;
  readonly outcome: Outcome;
  readonly reason: string;
  readonly events: readonly TrajectoryEvent[];
  readonly burns: readonly BurnReport[];
  readonly deltaV: number;
  readonly propellantUsed: number;
  /** Seconds from the epoch to the end of the flight. */
  readonly elapsed: number;
  /** Ephemeris time at the end. */
  readonly finalT: number;
  /** [x, y, z, vx, vy, vz, mass], ephemeris frame. Empty if the flight never started. */
  readonly finalState: readonly number[];
  readonly steps: number;
  /** 16 hex digits over every number above (not over `launch`, which the plan determines). */
  readonly digest: string;
  /** Launch-kind plans that got as far as insertion: where the launch put the spacecraft. */
  readonly launch?: LaunchInsertion;
  /** Per stage of the vehicle (one for a one-stage plan). */
  readonly stages: readonly StageReport[];
  /**
   * The scoring quantity of vehicle launches (part three switches missions
   * to it): the ascent's delta-v (vehicle launch; 0 otherwise) plus `deltaV`,
   * what was flown after insertion. Equal to deltaV for every other plan.
   * No mission is scored on it yet.
   */
  readonly totalDeltaV: number;
  /** Vehicle launch: the computed ascent. */
  readonly ascent?: Extract<AscentResult, { ok: true }>;
  /** Direct-injection launch: the computed ascent (burnout, achieved C3, stages). `launch.t` is the burnout. */
  readonly directAscent?: DirectAscentOk;
}

/** Dense-output interpolant of one accepted step: writes [x,y,z,vx,vy,vz,mass] at t in [tPrev, t]. */
export type StepInterpolant = (t: number, out: Float64Array) => void;

export interface ReplayOptions {
  readonly spheres?: readonly SphereSpec[];
  /** Watch only these bodies for events (default all). Impact checks apply only to watched bodies. */
  readonly bodies?: readonly string[];
  readonly stopOnAtmosphere?: boolean;
  /** Integrator step budget. Default 2 000 000. */
  readonly maxSteps?: number;
  /** Event budget. Default 200 000. */
  readonly maxEvents?: number;
  /** Replay even if the plan's model / data fingerprint differs from this world. */
  readonly allowVersionMismatch?: boolean;
  /** Called once with the initial state (simulation start time, [x,y,z,vx,vy,vz,mass]). Observes only. */
  readonly onStart?: (t: number, y: ArrayLike<number>) => void;
  /**
   * Called for every accepted integrator step, before its events are found,
   * with the step's interpolant (valid only during the call; out needs 7
   * elements). Observes only: the result and digest do not change.
   */
  readonly onStep?: (t: number, tPrev: number, interpolate: StepInterpolant) => void;
  /** Abort: polled once per step (an AbortSignal works). */
  readonly signal?: { readonly aborted: boolean };
  /** Abort: return true to stop. Polled once per step. */
  readonly shouldStop?: () => boolean;
}
