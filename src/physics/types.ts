/**
 * Shared types and constants of the physics, which now runs only in the Rust core
 * (core/): the ephemeris interface the app evaluates (chunks the core built), the
 * burn and propagation shapes the planner hands to the core (CoreEngine.propagate),
 * standard gravity. No integration happens in TypeScript.
 */
export const G0 = 9.80665; // standard gravity, m/s^2 (defines Isp)
export const STATE_SIZE = 7;

export interface Ephemeris {
  readonly count: number;
  /** Gravitational parameters GM, m^3/s^2. */
  readonly gm: ArrayLike<number>;
  /** Write x,y,z of every body at time t into out[3*i ..]. */
  positions(t: number, out: Float64Array): void;
  /** Write position and velocity of one body into out[0..5]. */
  bodyState(body: number, t: number, out: Float64Array): void;
}

export type BurnFrame =
  /** Direction is a fixed vector in the inertial frame. */
  | { kind: 'inertial' }
  /**
   * Direction is (prograde, normal, radial-out) relative to `body`, and the
   * thrust vector tracks that frame for the whole burn.
   */
  | { kind: 'orbital'; body: number };

export interface Burn {
  /** Ignition time, s. */
  tStart: number;
  /** Requested burn time, s. Cut short if propellant runs out. */
  duration: number;
  /** Thrust, N. */
  thrust: number;
  /** Specific impulse, s. */
  isp: number;
  /** Thrust direction in `frame`. Need not be normalised. */
  direction: readonly [number, number, number];
  frame: BurnFrame;
}

export interface PropagateOptions {
  /** Relative tolerance per step. Default 1e-12. */
  rtol?: number;
  /** Mass at which the tanks are empty, kg. Default 0. */
  dryMass?: number;
  /**
   * Called after every accepted step. `y` is reused; copy it to keep it.
   * `interpolate(t, out)` gives the state at any t in [tPrev, t] of the step just
   * taken, using the right-hand side that step was integrated with. It is valid
   * only during this callback and throws if kept and called later.
   * Returning `false` stops the propagation after this step (cancellation,
   * progress-driven slicing): `propagate` then returns that step's state with
   * `stopped: true`. Any other return value continues.
   */
  onStep?: (t: number, y: Float64Array, interpolate: Interpolator, tPrev: number) => unknown;
}

export type Interpolator = (t: number, out: Float64Array) => void;

export interface PropagateResult {
  t: number;
  y: Float64Array;
  accepted: number;
  rejected: number;
  /** True if onStep returned false and the propagation ended early, at `t`. */
  stopped?: boolean;
}
