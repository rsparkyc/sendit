/**
 * Trajectory events (periapsis, apoapsis, impact, atmosphere, sphere crossings)
 * as the Rust core reports them in a replay (core/src/mission/events.rs, which
 * finds them). Types only: the event finder no longer exists in TypeScript.
 */
export const NODES = 4;
export const BISECT_MAX = 80;

export type EventKind =
  /** Local minimum of distance to the body (closest approach). */
  | 'periapsis'
  /** Local maximum of distance to the body. */
  | 'apoapsis'
  /** Crossed the surface radius inward. Terminal. */
  | 'impact'
  /** Crossed the atmosphere top inward. Terminal unless stopOnAtmosphere is false. */
  | 'atmosphere-entry'
  | 'atmosphere-exit'
  /** Crossed a requested sphere inward / outward. */
  | 'enter'
  | 'exit';

export interface TrajectoryEvent {
  readonly kind: EventKind;
  /** Seconds from the ephemeris epoch (same time as propagate). */
  readonly t: number;
  readonly body: string;
  /** Distance from the body centre, m. */
  readonly distance: number;
  /** distance - body radius, m. */
  readonly altitude: number;
  /** Speed relative to the body, m/s. */
  readonly speed: number;
  /** Spacecraft state relative to the body [x, y, z, vx, vy, vz]. */
  readonly rel: readonly number[];
  /** Spacecraft mass, kg. */
  readonly mass: number;
  /** For enter / exit: the sphere radius. */
  readonly sphere?: number;
}

export interface SphereSpec {
  readonly body: string;
  /** Radius from the body centre, m. */
  readonly radius: number;
}

export interface EventOptions {
  /** Body ids to watch; default all bodies in the world. */
  readonly bodies?: readonly string[];
  readonly spheres?: readonly SphereSpec[];
  /** Default true: atmosphere entry ends the flight (no aerodynamics are modelled). */
  readonly stopOnAtmosphere?: boolean;
}
