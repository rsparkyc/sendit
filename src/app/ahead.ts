/**
 * What is ahead of the time cursor (issue #203, step 1 of #202): which burns are history, which stretch of which
 * flight the map draws in which color, and the sampling of the error band around the planned path. Pure; shared by
 * the replay worker (which flies it), the page (which draws it) and the tests.
 *
 * The cursor stands in for "now". A burn is history once its cutoff is behind the cursor; a burn the cursor is
 * inside is still ahead (it is being planned, not yet settled), so a node added at the cursor shows its plan.
 *  - Green: the flight as flown, with its burns' errors, up to the cursor (or the ignition of a burn around it).
 *  - Purple: on from there with no further burns: the flown path to the first burn ahead, then a coast past it.
 *  - Blue: from that burn's ignition on, every burn ahead exactly as commanded, from the state actually flown to.
 *  - Band around blue: flights that draw an error for every burn ahead (bandRuns), so it compounds from burn to burn.
 */
import { REPLAY_SAMPLE_STRIDE, type MissionPlan } from './mission-layer';
import type { AppState, ReplayView } from './store';

const S = REPLAY_SAMPLE_STRIDE;

/** Burns whose cutoff is behind time `t` (absolute, s): history. Burn number `burnsFlown` is the first one ahead. */
export function burnsFlown(plan: MissionPlan, t: number): number {
  let k = 0;
  while (k < plan.burns.length && plan.epoch + plan.burns[k].start + plan.burns[k].duration < t) k++;
  return k;
}

/**
 * The flight the map draws: burns ahead of the cursor as commanded; the scored flight itself when none is (`ahead` is
 * then null). `ahead` can be a moment newer than `replay`: an edit's planned flight arrives before its scored one.
 */
export function drawnFlight(s: Pick<AppState, 'replay' | 'ahead'>): ReplayView | null {
  return s.ahead?.flight ?? s.replay;
}

/**
 * What the flight before burn k depends on (and the coast past it, if it is not flown): two plans with the same key
 * fly the same until either's burn k starts.
 */
export function historyKey(plan: MissionPlan, missionId: string, k: number): string {
  const { duration: _d, burns, separations, ...rest } = plan;
  const start = burns[k]?.start ?? Infinity;
  return JSON.stringify({ missionId, rest, burns: burns.slice(0, k), separations: (separations ?? []).filter((x) => x.time < start) });
}

/**
 * The drag preview's key: historyKey, plus what the gizmo never changes of burn k itself (it changes the burn's
 * direction and duration, and its start with them: the node is the burn's middle).
 */
export function prefixKey(plan: MissionPlan, missionId: string, k: number): string {
  const b = plan.burns[k];
  return b ? `${historyKey(plan, missionId, k)}|${JSON.stringify([b.engine, b.stage ?? null, b.frame])}` : '';
}

/** Index of the last time at or before t (0 when t is before them all). */
export function vertexAt(times: ArrayLike<number>, t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (times[m] <= t) lo = m + 1;
    else hi = m;
  }
  return Math.max(0, lo - 1);
}

/**
 * The drawn flight's vertices by color: green [0, flown], purple [flown, burn], blue from `burn` on. `tBurn`:
 * ignition of the first burn ahead (Infinity: none). A shared end vertex joins two colors.
 */
export function splitFlight(times: ArrayLike<number>, t: number, tBurn: number): { flown: number; burn: number } {
  // A rounding past the ignition sample still counts as on it.
  const burn = Number.isFinite(tBurn) ? vertexAt(times, tBurn + 1e-6) : Math.max(0, times.length - 1);
  return { flown: Math.min(burn, vertexAt(times, t)), burn };
}

/** A stretch between two burns ahead (or the last one and the flight's end), absolute s. */
export interface Leg {
  /** The burn it starts with: ignition at t0. */
  burn: number;
  t0: number;
  t1: number;
}

/** The legs from burn k on, clipped to the end of the flight. */
export function legsFrom(plan: MissionPlan, k: number, finalT: number): Leg[] {
  const out: Leg[] = [];
  const end = Math.min(finalT, plan.epoch + plan.duration);
  for (let i = k; i < plan.burns.length; i++) {
    const t0 = plan.epoch + plan.burns[i].start;
    const t1 = i + 1 < plan.burns.length ? Math.min(end, plan.epoch + plan.burns[i + 1].start) : end;
    if (t1 > t0) out.push({ burn: i, t0, t1 });
  }
  return out;
}

/** Revolutions after a burn drawn in full (view-settings.ts drawnEnd draws the same after the last one). */
export const LEG_REVS = 3;
/**
 * End of a leg's bright stretch (the rest is faint and has no band): its first LEG_REVS revolutions from `from` (the
 * burn's cutoff) when it makes more than that on a closed orbit of `period`, else all of it.
 */
export function brightEnd(leg: Leg, from: number, period: number): number {
  return period > 0 && Number.isFinite(period) ? Math.min(leg.t1, from + LEG_REVS * period) : leg.t1;
}

// ---------------------------------------------------------------------------
// The error band's sampling

/**
 * Flights of the band for `burns` burns ahead (core/src/mission/dispersion.rs sample_draws, which explains the
 * design): three error axes per burn, each at plus or minus its bound (3.46 sigma), with orthogonal sign patterns. 8
 * flights are one burn's whole box of reachable errors; 16 and 32 carry more burns without a flight per combination.
 */
export function bandRuns(burns: number): number {
  return burns <= 1 ? 8 : burns <= 2 ? 16 : 32;
}

/** Sample flights drawn per leg: the outermost of the band's runs there (outerRails). */
export const BAND_RAILS = 8;
/** Points sent to the page per leg and rail, and for all of a band's legs together per rail. */
const LEG_POINTS = 2200;
const RAIL_POINTS = 8800;
export function legPoints(legs: number): number {
  return Math.max(40, Math.min(LEG_POINTS, Math.floor(RAIL_POINTS / Math.max(1, legs))));
}

/**
 * The samples in [t0, t1], at most `max`: every `d`-th for the smallest d up to `maxSkip` that fits, else cut off at
 * `max` (a long stretch of many revolutions keeps its first ones, drawn smoothly, rather than all of them as chords).
 */
export function cutSamples(x: Float64Array, t0: number, t1: number, max: number, maxSkip: number): Float64Array {
  const n = x.length / S;
  const EPS = 1e-6;
  let a = 0, b = n;
  while (a < n && x[a * S] < t0 - EPS) a++;
  while (b > a && x[(b - 1) * S] > t1 + EPS) b--;
  const m = b - a;
  if (m <= 0) return new Float64Array(0);
  const d = Math.max(1, Math.min(maxSkip, Math.ceil(m / Math.max(2, max - 1))));
  const idx: number[] = [];
  for (let i = a; i < b && idx.length < max; i += d) idx.push(i);
  // The stretch's last sample, when it was not cut off.
  if (idx.length < max && idx[idx.length - 1] !== b - 1) idx.push(b - 1);
  const out = new Float64Array(idx.length * S);
  idx.forEach((i, k) => out.set(x.subarray(i * S, (i + 1) * S), k * S));
  return out;
}

/** Position at t from samples (cubic Hermite), clamped to their span. */
export function positionAt(x: Float64Array, t: number, out: number[]): void {
  const n = x.length / S;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (x[m * S] <= t) lo = m;
    else hi = m;
  }
  const a = lo * S, b = hi * S, h = x[b] - x[a];
  const s = h > 0 ? Math.min(1, Math.max(0, (t - x[a]) / h)) : 0, s2 = s * s, s3 = s2 * s;
  for (let c = 0; c < 3; c++) {
    out[c] = (2 * s3 - 3 * s2 + 1) * x[a + 1 + c] + (s3 - 2 * s2 + s) * h * x[a + 4 + c] + (3 * s2 - 2 * s3) * x[b + 1 + c] + (s3 - s2) * h * x[b + 4 + c];
  }
}

/**
 * The `count` outermost of a leg's flights, by farthest-first choice: the one farthest from the planned path, then
 * each time the one farthest from it and from those already chosen. Compared by their offsets from the planned path
 * a tenth, a third and all the way along the stretch they share, each scaled by the largest there.
 */
export function outerRails(flights: readonly Float64Array[], center: Float64Array, count = BAND_RAILS): number[] {
  const ok = flights.map((_, i) => i).filter((i) => flights[i].length >= 2 * S);
  if (ok.length <= count || center.length < 2 * S) return ok;
  let t0 = center[0], t1 = center[center.length - S];
  for (const i of ok) { t0 = Math.max(t0, flights[i][0]); t1 = Math.min(t1, flights[i][flights[i].length - S]); }
  const v = ok.map(() => [] as number[]);
  const p = [0, 0, 0], q = [0, 0, 0];
  for (const f of [0.1, 1 / 3, 1]) {
    const t = t0 + f * (t1 - t0);
    positionAt(center, t, p);
    let big = 0;
    const off = ok.map((i) => {
      positionAt(flights[i], t, q);
      const o = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
      big = Math.max(big, Math.hypot(o[0], o[1], o[2]));
      return o;
    });
    off.forEach((o, j) => v[j].push(...o.map((c) => (big > 0 ? c / big : 0))));
  }
  const far = v.map((a) => Math.hypot(...a));
  const out: number[] = [];
  while (out.length < count) {
    let best = -1;
    for (let j = 0; j < ok.length; j++) if (!out.includes(j) && (best < 0 || far[j] > far[best])) best = j;
    out.push(best);
    for (let j = 0; j < ok.length; j++) far[j] = Math.min(far[j], Math.hypot(...v[j].map((c, i) => c - v[best][i])));
  }
  return out.sort((a, b) => a - b).map((j) => ok[j]);
}

/** Slices of the band's fill per leg: 300 for one leg, shared out (at least 24 each) beyond two. */
export function legRings(legs: number, one: number): number {
  return Math.max(24, Math.min(one, Math.floor((2 * one) / Math.max(1, legs))));
}

/** A leg of the band as the worker sends it: its sample flights (REPLAY_SAMPLE_STRIDE numbers per sample). */
export interface BandLeg extends Leg {
  rails: Float64Array[];
  /** The rails are the 8 corners of burn `burn`'s own error box, in order (the first leg); else the outermost runs. */
  box: boolean;
}
