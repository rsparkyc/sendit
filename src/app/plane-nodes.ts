/**
 * Ascending and descending nodes of the spacecraft's orbit relative to a
 * reference plane (a body's equator, or another body's orbital plane). Pure.
 *
 * Crossings are found on the replayed trajectory itself: the sign change of
 * the out-of-plane coordinate z = n . r between consecutive samples, refined
 * by cubic Hermite interpolation (positions and velocities at both ends)
 * followed by a few bisection steps on that cubic. Ascending: z goes from
 * negative to positive. The relative inclination at a crossing is the angle
 * between the orbit normal r x v and the plane normal.
 */
import { SLICE_SAMPLES, type SlicedJob } from './paths';

/** Relative position and velocity of the craft about the plane's center body at one sample. */
export interface RelSample {
  t: number;
  /** x y z vx vy vz relative to the reference body, m and m/s (any inertial axes). */
  s: ArrayLike<number>;
  /** Unit normal of the reference plane at t (same axes). */
  n: ArrayLike<number>;
}

export interface PlaneCrossing {
  t: number;
  ascending: boolean;
  /** Angle between the orbit's plane and the reference plane, degrees (0..180). */
  inclinationDeg: number;
  /** Relative position at the crossing (interpolated), same axes as the samples. */
  r: [number, number, number];
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>, ao = 0) => a[ao] * b[0] + a[ao + 1] * b[1] + a[ao + 2] * b[2];

/** Cubic Hermite of scalar f on [0, h] with values f0, f1 and derivatives d0, d1; u in [0, 1]. */
function hermite(f0: number, d0: number, f1: number, d1: number, h: number, u: number): number {
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * f0 + (u3 - 2 * u2 + u) * h * d0 + (-2 * u3 + 3 * u2) * f1 + (u3 - u2) * h * d1;
}

/** Where the craft crosses the plane between two consecutive samples, or null. */
function crossingBetween(a: RelSample, b: RelSample): PlaneCrossing | null {
  // Use the plane at the later sample for both ends (it turns very slowly against a step).
  const n = b.n;
  const za = dot(a.s, n), zb = dot(b.s, n);
  if (!(za < 0 && zb >= 0) && !(za > 0 && zb <= 0)) return null;
  if (za === 0) return null; // counted at the previous step
  const h = b.t - a.t;
  if (!(h > 0)) return null;
  const da = dot(a.s, n, 3), db = dot(b.s, n, 3);
  // Bisection on the Hermite cubic (which matches z and dz/dt at both ends); a linear guess bounds nothing better.
  let lo = 0, hi = 1;
  const flo = za;
  for (let k = 0; k < 50; k++) {
    const m = 0.5 * (lo + hi);
    const fm = hermite(za, da, zb, db, h, m);
    if (fm === 0) { lo = hi = m; break; }
    if ((fm < 0) === (flo < 0)) lo = m;
    else hi = m;
  }
  const u = 0.5 * (lo + hi);
  const r: [number, number, number] = [0, 0, 0];
  const v: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    r[k] = hermite(a.s[k], a.s[k + 3], b.s[k], b.s[k + 3], h, u);
    v[k] = a.s[k + 3] + (b.s[k + 3] - a.s[k + 3]) * u;
  }
  const hx = r[1] * v[2] - r[2] * v[1], hy = r[2] * v[0] - r[0] * v[2], hz = r[0] * v[1] - r[1] * v[0];
  const hm = Math.hypot(hx, hy, hz);
  const c = hm > 0 ? (hx * n[0] + hy * n[1] + hz * n[2]) / hm : 1;
  return { t: a.t + u * h, ascending: za < 0, inclinationDeg: (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI, r };
}

export function planeCrossings(samples: readonly RelSample[]): PlaneCrossing[] {
  const out: PlaneCrossing[] = [];
  for (let i = 1; i < samples.length; i++) {
    const c = crossingBetween(samples[i - 1], samples[i]);
    if (c) out.push(c);
  }
  return out;
}

/** A flight's crossings, and where each is drawn (null: nowhere). */
export interface PlacedCrossings {
  crossings: PlaneCrossing[];
  pos: (Float64Array | null)[];
  /** The later of the two samples each was found between. */
  at: number[];
}

/**
 * The crossings along `n` samples (`sampleAt`: null where the plane or the craft's place about its center is not
 * known, or out of reach; no crossing is looked for across such a gap, nor between sample i - 1 and one that is `apart`, of another flight), then the place of each, in slices
 * (paths.ts SlicedJob): the same as planeCrossings on each stretch between gaps.
 *
 * `before`: the crossings of a flight of `n` samples whose first `same.head` and last `same.tail` samples are these ones too, against
 * the same plane and placed in the same frame: those between them are taken as they are. While a burn is dragged that is all before it,
 * which may be months of low orbit, and after it what the preview has not come to yet.
 */
export function crossingsJob(
  n: number, sampleAt: (i: number) => RelSample | null, place: (c: PlaneCrossing) => Float64Array | null, before?: { found: PlacedCrossings; same: { head: number; tail: number }; n: number } | null,
  apart: (i: number) => boolean = () => false,
): SlicedJob<PlacedCrossings> {
  // (Not the ones by the last sample that is the same: the way through it may depend on the next.)
  let i = Math.max(0, Math.min(n, before?.same.head ?? 0) - 2), kept = 0;
  const old = before?.found;
  while (old && kept < old.at.length && old.at[kept] <= i) kept++;
  const crossings = old ? old.crossings.slice(0, kept) : [];
  const pos = old ? old.pos.slice(0, kept) : [];
  const at = old ? old.at.slice(0, kept) : [];
  // The ones between two of the last samples in common, and where the search ends for them (at the first of those samples).
  const shift = n - (before?.n ?? 0);
  let rest = old ? old.at.length : 0;
  while (old && rest > kept && old.at[rest - 1] > before!.n - before!.same.tail) rest--;
  const to = before && before.same.tail > 1 ? Math.max(i, n - before.same.tail + 1) : n;
  let last: RelSample | null = null;
  return {
    step(deadline) {
      while (i < to) {
        for (const end = Math.min(to, i + SLICE_SAMPLES); i < end; i++) {
          const x = sampleAt(i);
          const c = last && x && !apart(i) && crossingBetween(last, x);
          if (c) {
            crossings.push(c);
            at.push(i);
          }
          last = x;
        }
        if (performance.now() >= deadline) return null;
      }
      while (pos.length < crossings.length) {
        for (const end = Math.min(crossings.length, pos.length + SLICE_SAMPLES); pos.length < end;) pos.push(place(crossings[pos.length]));
        if (pos.length < crossings.length && performance.now() >= deadline) return null;
      }
      if (old && to < n) for (let k = rest; k < old.at.length; k++) {
        crossings.push(old.crossings[k]);
        pos.push(old.pos[k]);
        at.push(old.at[k] + shift);
      }
      return { crossings, pos, at };
    },
  };
}

/**
 * Which crossings to mark in the view: the next ascending and next descending
 * one after the cursor (the last two when the cursor is past them all), or
 * every crossing when there are at most `max`. On a repeating orbit the
 * previous crossings sit on the same spots, so they are left out.
 * Returns indices into `crossings` (sorted by time).
 */
export function crossingsNear(crossings: readonly PlaneCrossing[], t: number, max = 6): number[] {
  if (crossings.length <= max) return crossings.map((_, i) => i);
  let k = 0;
  while (k < crossings.length && crossings[k].t < t) k++;
  const from = Math.min(k, crossings.length - 2);
  return [from, from + 1];
}

/**
 * Collapse runs of crossings for the events list: runs of 4 or more crossings
 * whose relative inclination stays within `tolDeg` become one group (like
 * the near-circular apsides). Returns groups of indices.
 */
export function groupCrossings(crossings: readonly PlaneCrossing[], tolDeg = 0.5): number[][] {
  const out: number[][] = [];
  let run: number[] = [];
  // The run's inclination range, kept as it grows: recomputing it from the whole run for every crossing was
  // quadratic, seconds for the thousands of crossings of a long parking orbit (re-rendered on every time-mode toggle).
  let lo = Infinity, hi = -Infinity;
  const flush = () => {
    if (run.length >= 4) out.push(run);
    else for (const i of run) out.push([i]);
    run = [];
    lo = Infinity;
    hi = -Infinity;
  };
  crossings.forEach((c, i) => {
    const x = c.inclinationDeg;
    if (run.length && Math.max(hi, x) - Math.min(lo, x) > tolDeg) flush();
    run.push(i);
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  });
  flush();
  return out;
}
