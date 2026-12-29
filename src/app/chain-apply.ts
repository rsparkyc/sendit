/**
 * "Use this chain" (Flyby chain tab, #161): the steps that turn a checked
 * flyby chain into ordinary nodes, as pure data. chain-flight.ts runs them as
 * planner jobs.
 *
 *  - Leg 1: the departure burn toward stop 2 (Lambert v-infinity from the
 *    chain), then the corrector on it toward stop 2.
 *  - Leg k > 1: a correction burn after flyby k - 1, or at it when the chain has
 *    a burn there, toward stop k + 1 near the chain's date (leg-solver.ts).
 *
 * Each target asks for the chain's closest-approach altitude at a flyby (the
 * powered-flyby periapsis, never below the lowest safe altitude) on the
 * chain's pass side toward the next body; the arrival asks for the periapsis of
 * the orbit to capture into, or without a capture for `arrivalAltitude`, with the
 * side kept. A capture then adds its burn at that closest approach (planner-core.ts
 * capture).
 */
import { lowestPass } from './lowest-pass';
import type { ChainResult, LegSpec } from './planning-layer';

/** Closest-approach altitude asked of the final body without a capture there, m: where that is too low, the lowest safe one. */
export const ARRIVAL_ALTITUDE = 500e3;
export const arrivalAltitude = (body: string): number => Math.max(ARRIVAL_ALTITUDE, lowestPass(body));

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
  /** The chain's v-infinity at that encounter, about the body, m/s. */
  vInf: [number, number, number];
  /** The burn the chain has at the flyby this leg leaves from, m/s: positive speeds up. */
  burn: number;
}

/** Altitude to ask at a chain flyby: the powered-flyby periapsis, not below the lowest safe altitude; null if the chain has none. */
export function flybyAltitude(f: Pick<ChainResult['flybys'][number], 'rpPowered' | 'minRadius' | 'radius'>): number | null {
  if (!Number.isFinite(f.rpPowered) || !Number.isFinite(f.minRadius)) return null;
  return Math.max(f.rpPowered, f.minRadius) - f.radius;
}

/** The legs to fly, or why the chain cannot be used. `arrival`: the altitude to pass the last body at, m. */
export function chainLegSteps(seq: readonly string[], times: readonly number[], r: Pick<ChainResult, 'ok' | 'flybys' | 'legs' | 'states'>, sides: readonly number[], arrival = arrivalAltitude(seq[seq.length - 1])): ChainLegStep[] | { error: string } {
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
    const { v2 } = r.legs[k - 1];
    const v = r.states[k];
    const left = r.flybys[k - 2];
    steps.push({ leg: k, from: seq[k - 1], body: seq[k], tArr: times[k], altitude, theta, vInf: [v2[0] - v[3], v2[1] - v[4], v2[2] - v[5]], burn: left ? Math.sign(left.mismatch) * left.periapsisDv : 0 });
  }
  return steps;
}

/** The legs of a chain as settings that give the same ones again, at other dates too. */
export function legSpecs(r: Pick<ChainResult, 'legs'>): LegSpec[] {
  return r.legs.map((l): LegSpec => {
    if (l.resonant) {
      const [m, n] = l.resonant.ratio.split(':').map(Number);
      return { resonance: l.resonant.ratio === 'half' ? 'half' : { m, n }, crank: l.resonant.crank };
    }
    return { type: !l.retrograde ? 'auto' : l.transferAngle > Math.PI ? 'long' : 'short', revs: l.revs, ...(l.branch === 'left' || l.branch === 'right' ? { branch: l.branch } : {}) };
  });
}

/** Declination of a v-infinity vector (ICRF, so equatorial), deg. */
export function declinationDeg(v: readonly number[]): number {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 0 ? (Math.asin(v[2] / n) * 180) / Math.PI : 0;
}
