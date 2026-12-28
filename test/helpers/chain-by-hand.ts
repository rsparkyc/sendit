/**
 * What a flyby chain costs, worked out apart from src/planning: from the v-infinity vectors and body data alone, by
 * energy at periapsis and plain bisection. For checking the planner's totals.
 */
import { J2000_BODIES } from '../../src/physics/solar-system';
import type { Ephemeris } from '../../src/physics/types';
import type { ChainResult } from '../../src/planning/flyby';

/** Speed at radius r on a hyperbola with speed v far away. */
export const speedAt = (v: number, mu: number, r: number): number => Math.sqrt(v * v + (2 * mu) / r);

/** Periapsis radius at which coming in with `a` and leaving with `b` (m/s far away) turns the path by `turn`, by bisection. */
export function periapsisFor(a: number, b: number, mu: number, turn: number): number {
  // Half the turn of a hyperbola: sin = 1/e, e = 1 + r v^2/mu; as an arctangent, which holds for any e.
  const half = (v: number, r: number) => { const x = (r * v * v) / mu; return Math.atan2(1, Math.sqrt(x * (x + 2))); };
  let [lo, hi] = [-10, 60];
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (half(a, Math.exp(mid)) + half(b, Math.exp(mid)) > turn) lo = mid;
    else hi = mid;
  }
  return Math.exp((lo + hi) / 2);
}

/** The burn at periapsis from an arrival with speed `v` far away into an orbit between two altitudes, m/s: the speeds there, by energy. */
export function handCapture(v: number, mu: number, R: number, periapsis: number, apoapsis: number): number {
  const [rp, ra] = [R + periapsis, R + apoapsis];
  return speedAt(v, mu, rp) - Math.sqrt(2 * mu * (1 / rp - 1 / (rp + ra)));
}

/** Departure from a circular orbit 200 km up, each flyby's burn at its periapsis or the lowest safe radius, and `arrival`, m/s. */
export function handTotal(eph: Ephemeris, r: ChainResult, arrival = 0): number {
  const body = (id: string) => { const i = J2000_BODIES.findIndex((b) => b.id === id); return { mu: eph.gm[i], R: J2000_BODIES[i].referenceRadius }; };
  const from = body(r.legs[0].from);
  const park = from.R + 200e3;
  let sum = speedAt(Math.hypot(...r.departureVInf), from.mu, park) - Math.sqrt(from.mu / park) + arrival;
  for (const f of r.flybys) {
    const { mu } = body(f.body);
    const [a, b] = [Math.hypot(...f.vInfIn), Math.hypot(...f.vInfOut)];
    const turn = Math.acos(Math.max(-1, Math.min(1, f.vInfIn.reduce((s, x, k) => s + x * f.vInfOut[k], 0) / (a * b))));
    const rp = Math.max(f.minRadius, periapsisFor(a, b, mu, turn));
    sum += Math.abs(speedAt(b, mu, rp) - speedAt(a, mu, rp));
  }
  return sum;
}
