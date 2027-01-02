/**
 * The leg of a flyby chain that is what a flight flew between two passes: a resonant return where it was one, else the Lambert
 * arc with its revolutions, branch and way round. Of all there are between the two dates it is the one whose v-infinity at both ends
 * comes closest to the flown ones; how far off it still is says whether it can stand for the flight at all (a burn on the way, or the
 * pull of a body that is no stop, makes two arcs of a leg).
 */
import type { BodyData } from '../physics/solar-system';
import type { Ephemeris } from '../physics/types';
import { findBody } from './bodies';
import { evaluateChain, resonantLeg, type LegSpec } from './flyby';
import { norm, sub, type ReadVec3, type Vec3 } from './kepler';
import { memberOf, systemOf } from './system';
import { meetingAt } from './tisserand';

export interface FlownLeg {
  from: string;
  to: string;
  /** Closest approaches, s TDB. */
  t0: number;
  t1: number;
  /** What the bodies' pull saves there, s (flyby.ts ChainOptions.headStart). */
  early: readonly [number, number];
  /** v-infinity leaving and arriving, m/s, and the one it came to the first body with; null: not known. */
  out: ReadVec3 | null;
  into: ReadVec3 | null;
  before: ReadVec3 | null;
}

/** `off`: the larger of the v-infinity differences at its two ends, m/s (Infinity: nothing goes there). */
export interface FoundLeg { spec: LegSpec; off: number }

/** A resonance is looked for up to so many turns of either. */
const MOST = 12;
/** A return is a resonant one when its body is back within so many ticks (days about the Sun) of the flown date, and the v-infinity is within this part of the flown one. */
const BACK = 1;
const LIKE = 0.05;

export function flownLeg(ephem: Ephemeris, bodies: readonly BodyData[], central: string | undefined, l: FlownLeg): FoundLeg {
  const system = systemOf(bodies, central);
  const [b, c, cen] = [l.from, l.to, system.center.id].map((id) => findBody(bodies, id));
  const mu = ephem.gm[cen];
  const state = (i: number, t: number): number[] => {
    const [s, o] = [new Float64Array(6), new Float64Array(6)];
    ephem.bodyState(i, t, s);
    ephem.bodyState(cen, t, o);
    return Array.from(s, (x, k) => x - o[k]);
  };
  const [t0, t1] = [l.t0 - l.early[0], l.t1 + l.early[1]];
  const s0 = state(b, t0);
  /** The ship's period on the leg, from the speed at whichever end is known. */
  const period = (s: number[], w: ReadVec3): number => {
    const v2 = (s[3] + w[0]) ** 2 + (s[4] + w[1]) ** 2 + (s[5] + w[2]) ** 2;
    const a = 1 / (2 / Math.hypot(s[0], s[1], s[2]) - v2 / mu);
    return a > 0 ? 2 * Math.PI * Math.sqrt((a * a * a) / mu) : Infinity;
  };
  const turns = l.out ? (t1 - t0) / period(s0, l.out) : l.into ? (t1 - t0) / period(state(c, t1), l.into) : 0;

  if (l.from === l.to && l.out && l.before) {
    const back = (t1 - t0) / memberOf(system, l.from)!.period;
    const at = { r: s0.slice(0, 3) as Vec3, v: s0.slice(3) as Vec3 };
    const { crank } = meetingAt(at, l.out);
    const v2: Vec3 = [at.v[0] + l.before[0], at.v[1] + l.before[1], at.v[2] + l.before[2]];
    const [m, n] = [Math.round(back), Math.round(turns)];
    const ways: LegSpec[] = [
      ...(m >= 1 && n >= 1 && m <= MOST && n <= MOST ? [{ resonance: { m, n }, crank }] : []),
      ...(Math.round(2 * back) === 1 ? [{ resonance: 'half' as const, crank: crank >= 0 ? 1 : -1 }] : []),
    ];
    for (const spec of ways) {
      const r = resonantLeg(ephem, b, cen, mu, s0, t0, { v2 }, true, spec);
      const off = r.ok ? norm(sub(sub(r.v1, at.v), l.out)) : Infinity;
      if (Math.abs(r.t1 - t1) < BACK * system.tick && off < LIKE * norm(l.out)) return { spec, off };
    }
  }
  let best: FoundLeg = { spec: { type: 'auto' }, off: Infinity };
  const whole = Number.isFinite(turns) ? Math.floor(turns) : 0;
  const ends = { central, headStart: l.early };
  const evaluate = (spec: LegSpec) => evaluateChain(ephem, bodies, [l.from, l.to], [l.t0, l.t1], { ...ends, legs: [spec] });
  const other = evaluate({ type: 'auto' }).legs[0].transferAngle > Math.PI ? 'short' : 'long';
  // (Prograde first: the other way round has to come closer.)
  for (const type of ['auto', other] as const) for (let revs = Math.max(0, whole - 1); revs <= whole + 1; revs++) for (const branch of revs ? (['left', 'right'] as const) : [undefined]) {
    const spec: LegSpec = { type, ...(revs ? { revs, branch } : {}) };
    const r = evaluate(spec);
    if (!r.ok) continue;
    const s1 = r.states[1];
    const { v2 } = r.legs[0];
    const off = Math.max(l.out ? norm(sub(r.departureVInf, l.out)) : 0, l.into ? norm(sub([v2[0] - s1[3], v2[1] - s1[4], v2[2] - s1[5]], l.into)) : 0);
    if (off < best.off) best = { spec, off };
  }
  return best;
}
