/**
 * Whether a pass that is as high as planned, and on the planned side, also sends the ship where the plan does. Pure.
 *
 * WHY. Height and side say how a body is passed, not when, nor from where the ship came. Early or late, the body is somewhere
 * else and moves another way, and a pass that looks right leaves for somewhere else.
 *
 * THE MEASURE is the velocity the ship leaves the body with, relative to the body, less the one planned: about what a burn
 * soon after has to make up, in m/s. Relative to the Sun the two would also differ by how the body's own velocity turned in
 * the time between (Venus: 370 m/s in 9 h), but nobody has to make that up: until then the planned ship falls toward the
 * Sun just as the body does, so between the two flights it drops out. What the time does leave is a start from another place,
 * v dt beside the planned path; over the way to the next stop that is a velocity too, and it is added (leavingCost).
 *
 * THE LIMIT is no number of its own: it is what the height already allows. A pass at the edge of what counts as on target
 * for its height leaves that much off plan (Venus at 12,650 km: 86 m/s). A weak flyby turns the ship so little that this is
 * next to nothing, less than two flights to the same point differ by on arrival; there a thousandth of the body's own speed
 * about its center counts instead (Venus 35 m/s, Mars 24, Callisto 8). Both follow from the body list, so they hold for moons and
 * for made-up systems.
 */
import type { TrajectoryEvent } from './mission-layer';
import { cross3, type Vec3 } from './pass';
import { orbitSpeed } from './pass-scale';
import { BODIES } from './physics';

/** The velocity it leaves with, far from the body and relative to it, m/s (ICRF); 'stays': it goes into orbit; null: not known (the flight ends there). */
export type Leaving = Vec3 | 'stays' | null;

const SMALL = 1e-3;
const gmOf = (id: string): number => BODIES.find((b) => b.id === id)?.gm ?? NaN;

/** The velocity far away of a ship on its way out at r with v; null on a closed orbit. */
export function velocityOut(r: Vec3, v: Vec3, mu: number): Vec3 | null {
  const rn = Math.hypot(...r), w2 = v[0] ** 2 + v[1] ** 2 + v[2] ** 2 - (2 * mu) / rn;
  if (!(w2 > 0)) return null;
  const h = cross3(r, v), hn = Math.hypot(...h);
  const ev = cross3(v, h).map((x, k) => x / mu - r[k] / rn) as Vec3;
  const e = Math.hypot(...ev), w = Math.sqrt(w2);
  // Along the asymptote: at the angle from periapsis whose cosine is -1/e.
  const cos = -1 / e, sin = Math.sqrt(Math.max(0, 1 - cos * cos)), side = cross3(h, ev);
  return ev.map((x, k) => w * ((cos * x) / e + (sin * side[k]) / (hn * e))) as Vec3;
}

/** How the ship leaves the body it is closest to at `events[i]`, with every burn it makes while it is there. */
export function leavingOf(events: readonly TrajectoryEvent[], i: number): Leaving {
  const { body } = events[i], mu = gmOf(body);
  for (let j = i + 1; j < events.length; j++) {
    const e = events[j];
    if (e.body !== body) continue;
    const r = e.rel.slice(0, 3) as Vec3, v = e.rel.slice(3, 6) as Vec3;
    if (e.kind === 'exit') return velocityOut(r, v, mu);
    if ((e.kind === 'apoapsis' || e.kind === 'periapsis') && velocityOut(r, v, mu) === null) return 'stays';
  }
  return null;
}

interface Passed { body: string; altitude: number; vinf: number | null; t: number; leaves: Leaving }

/** The most the leaving velocity may be off, m/s; `tolerance`: how far off in height still counts as on target, m. */
export function leavingLimit(p: Passed, tolerance: number): number {
  const b = BODIES.find((x) => x.id === p.body), small = SMALL * (orbitSpeed(p.body) ?? 0);
  if (!b || p.vinf === null) return small;
  const w = p.vinf, rp = b.refRadius + p.altitude;
  const turn = (r: number) => 2 * Math.asin(1 / (1 + (Math.max(r, 0) * w * w) / b.gm));
  return Math.max(small, 2 * w * Math.sin((turn(rp - tolerance) - turn(rp + tolerance)) / 4));
}

/** What the pass `now` leaves to make up on the way to a stop planned at `next`, m/s; null when it cannot be told. */
export function leavingCost(planned: Passed, now: Passed, next: number): number | null {
  const a = planned.leaves, b = now.leaves;
  if (!a || !b || a === 'stays' || b === 'stays') return null;
  // Where each is at the next stop's time, both from the body, over the time to get there.
  const k = 1 - (now.t - planned.t) / (next - planned.t);
  return Math.hypot(...a.map((x, i) => b[i] * k - x));
}
