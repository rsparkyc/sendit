/**
 * "Use this chain" (Flyby chain tab, #161): the steps that turn a checked
 * flyby chain into ordinary nodes, as pure data. The planner UI runs them with
 * the existing jobs (departure burn, then the corrector per leg).
 *
 *  - Leg 1: the departure burn toward stop 2 (Lambert v-infinity from the
 *    chain), then the corrector on it toward stop 2.
 *  - Leg k > 1: a small correction burn shortly after flyby k - 1, corrected
 *    toward stop k + 1 at the chain's date.
 *
 * Each target asks for the chain's closest-approach altitude at a flyby (the
 * powered-flyby periapsis, never below the lowest safe altitude) on the
 * chain's pass side toward the next body; the arrival asks for the periapsis of
 * the orbit to capture into, or without a capture for ARRIVAL_ALTITUDE, with the
 * side kept. A capture then adds its burn at that closest approach (planner-core.ts
 * capture).
 */
import type { ChainResult } from './planning-layer';
import { DAY } from './time';

/** Closest-approach altitude asked of the final body without a capture there, m. */
export const ARRIVAL_ALTITUDE = 500e3;
/** Starting delta-v of an inserted correction burn, m/s (prograde about the sun); the corrector sizes it. */
export const CORRECTION_GUESS_DV = 5;

export interface ChainLegStep {
  /** 1-based leg number. */
  leg: number;
  from: string;
  /** Body targeted at the end of the leg. */
  body: string;
  /** Chain date of the encounter, s TDB. */
  tArr: number;
  /** Requested closest-approach altitude, m. */
  altitude: number;
  /** Pass side, deg (the chain's turn toward the next body); null keeps the side flown. */
  theta: number | null;
}

/** Altitude to ask at a chain flyby: the powered-flyby periapsis, not below the lowest safe altitude; null if the chain has none. */
export function flybyAltitude(f: Pick<ChainResult['flybys'][number], 'rpPowered' | 'minRadius' | 'radius'>): number | null {
  if (!Number.isFinite(f.rpPowered) || !Number.isFinite(f.minRadius)) return null;
  return Math.max(f.rpPowered, f.minRadius) - f.radius;
}

/** The legs to fly, or why the chain cannot be used. `arrival`: the altitude to pass the last body at, m. */
export function chainLegSteps(seq: readonly string[], times: readonly number[], r: Pick<ChainResult, 'ok' | 'flybys'>, sides: readonly number[], arrival = ARRIVAL_ALTITUDE): ChainLegStep[] | { error: string } {
  if (!r.ok) return { error: 'the chain check did not succeed' };
  if (seq.length < 2 || times.length !== seq.length) return { error: 'the chain needs a departure and at least one more stop' };
  if (r.flybys.length !== seq.length - 2) return { error: 'the chain result does not match its stops' };
  const steps: ChainLegStep[] = [];
  for (let k = 1; k < seq.length; k++) {
    const last = k === seq.length - 1;
    let altitude = arrival;
    let theta: number | null = null;
    if (!last) {
      const f = r.flybys[k - 1];
      const a = flybyAltitude(f);
      if (a === null) return { error: `flyby ${k} (${seq[k]}) has no closest-approach altitude in the chain` };
      altitude = a;
      theta = Number.isFinite(sides[k - 1]) ? sides[k - 1] : null;
    }
    if (!(times[k] > times[k - 1])) return { error: `stop ${k + 1} is not after stop ${k}` };
    steps.push({ leg: k, from: seq[k - 1], body: seq[k], tArr: times[k], altitude, theta });
  }
  return steps;
}

/**
 * Center time (s TDB) of the correction burn for the leg that leaves a flyby at tFlyby toward an encounter at
 * tNext: two days after the flyby, or a tenth of the leg if that is shorter.
 */
export function correctionTime(tFlyby: number, tNext: number): number {
  return tFlyby + Math.min(2 * DAY, 0.1 * (tNext - tFlyby));
}

/** Declination of a v-infinity vector (ICRF, so equatorial), deg. */
export function declinationDeg(v: readonly number[]): number {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 0 ? (Math.asin(v[2] / n) * 180) / Math.PI : 0;
}
