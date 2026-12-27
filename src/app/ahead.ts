/**
 * What is ahead of now (issues #203, #205; steps 1 and 2 of #202): which stretch of the flight the map draws in which
 * color, and the sampling of the error band around the planned path. Pure; shared by the replay worker (which flies
 * it), the page (which draws it) and the tests. The clock itself is in flight.ts.
 *
 * All of it is the best estimate (issue #206, tracking.ts): the burns already flown have the errors tracking makes out
 * so far, not their actual ones.
 *
 *  - Green: the flight as flown, up to now.
 *  - Purple: on from there with no further burns: to the next burn, then a coast past it.
 *  - Blue: from the next ignition on, every burn ahead exactly as commanded, from the state actually flown to.
 *  - While a burn fires, purple is the coast if the engine shut down now, and blue starts at now with the rest of the burn (cut.ts).
 *  - Band around blue: flights that draw an error for every burn ahead (bandRuns), so it compounds from burn to burn,
 *    and what tracking has left open of the burns flown.
 *  - Band around purple: the latter alone, from now on, while any of it is open.
 */
import { REPLAY_SAMPLE_STRIDE, type MissionPlan, type TrajectoryEvent } from './mission-layer';
import { BAND_SIGMAS } from './pass';
import type { AppState, ReplayView } from './store';

const S = REPLAY_SAMPLE_STRIDE;

/**
 * The player's best estimate of the flight: what the map, the readouts, the status and the planner's starting points
 * show. It starts off after each burn as commanded and closes in on the true path (tracking.ts). The replay worker flies
 * it; the true path itself never reaches the page while any flown burn's error is open.
 */
export function bestEstimate(s: Pick<AppState, 'replay'>): ReplayView | null {
  return s.replay;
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
 * The drawn flight's vertices by color: green [0, flown] (`t`: now), purple [flown, burn], blue from `burn` on. `tBurn`:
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
/**
 * Display points per integrator step of a coast or a band sample, taken from the step's dense output: far out the
 * adaptive steps are long, and one point per step drew the samples as a few straight chords (issue #174). Thinned to
 * no fewer than AHEAD_PER_STEP / AHEAD_MAX_SKIP per step to fit their point budgets (CLAUDE.md, cap display data).
 */
export const AHEAD_PER_STEP = 16;
export const AHEAD_MAX_SKIP = 8;
/**
 * How the drawn path (vertices 0 to total - 1) is split (issue #218). `now`: the vertex the clock is at; `window`: the
 * stretch around the time cursor; `drawEnd`: the last vertex drawn (never before now), past it faint when `faintRest`, else
 * not at all. Green up to now, bright in the window and dimmer before and after it (flownOpacity); purple from there on,
 * bright in the window, else a trace.
 */
export interface PathSplit { flownBefore: [number, number]; flown: [number, number]; flownAfter: [number, number]; coast: [number, number]; coastFaint: [number, number] }
export function splitPath(now: number, total: number, window: readonly [number, number] = [0, total - 1], drawEnd = total - 1, faintRest = false): PathSplit {
  const v = Math.round(now);
  const E = Math.min(total - 1, Math.max(v, Math.round(drawEnd)));
  const w0 = Math.max(0, Math.min(v, Math.round(window[0])));
  const w1 = Math.max(w0, Math.min(E, Math.round(window[1])));
  const g = Math.min(v, w1), p = Math.max(v, w1);
  return { flownBefore: [0, w0], flown: [w0, g], flownAfter: [g, v], coast: [v, p], coastFaint: [p, faintRest ? total - 1 : E] };
}

/**
 * Opacity of the flown path away from the cursor. It shows how the craft got here, so it stays readable; each pixel is
 * drawn once (scene.ts), so many revolutions of a low orbit make an even wash, dimmer the more there are.
 */
export function flownOpacity(revolutions: number): number {
  return 0.55 - 0.27 * Math.min(1, Math.max(0, revolutions - 5) / 45);
}

/** When each revolution of the flight ends (absolute s, in order): the periapses about the body that has the most. */
export function revolutionTimes(events: readonly { kind: string; body: string; t: number }[]): number[] {
  const of = new Map<string, number[]>();
  for (const e of events) if (e.kind === 'periapsis') (of.get(e.body) ?? of.set(e.body, []).get(e.body)!).push(e.t);
  return [...of.values()].reduce((a, b) => (b.length > a.length ? b : a), []);
}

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

/** The farthest the pull on the craft turns between two samples that are drawn, when some are left out (rad): some 30 points a revolution, as in a long flight in low orbit around the Earth. */
const DRAWN_TURN = 0.2;
/** Samples `thinSamples` leaves out in a row, at most. */
const DRAWN_SKIP = 7;

/** The direction of the mean pull between sample i and the next, into d (not numbers when there is none). */
function pullAt(x: Float64Array, i: number, d: number[]): void {
  const a = i * S + 4, b = a + S;
  const u = x[b] - x[a], v = x[b + 1] - x[a + 1], w = x[b + 2] - x[a + 2], l = Math.hypot(u, v, w);
  d[0] = u / l; d[1] = v / l; d[2] = w / l;
}
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The turn between drawn samples (rad) that brings a flight's samples down to about `cap`; 0 when there are no more than that. */
export function drawnTurn(x: Float64Array, cap: number): number {
  const n = x.length / S;
  if (n <= cap) return 0;
  let a = [0, 0, 0], b = [0, 0, 0], sum = 0;
  pullAt(x, 0, a);
  for (let i = 1; i < n - 1; i++, [a, b] = [b, a]) {
    pullAt(x, i, b);
    sum += Math.acos(Math.min(1, dot(a, b))) || 0;
  }
  return Math.min(DRAWN_TURN, sum / cap);
}

/**
 * Whether a flight sampled `perStep` times a step is drawn well enough by the ends of its steps alone: at most one step in
 * a hundred turns the pull by more than DRAWN_TURN. So it is low over the Moon in physics model 6, not in a low orbit
 * around the Earth. Points inside a step cost the integrator three evaluations more, a fifth of its time.
 */
export function drawnBySteps(x: Float64Array, perStep: number): boolean {
  const least = Math.cos(DRAWN_TURN), from = [0, 0, 0], to = [0, 0, 0];
  let steps = 0, wide = 0;
  for (let i = 0; i + perStep < x.length / S - 1; i += perStep, steps++) {
    pullAt(x, i, from);
    pullAt(x, i + perStep, to);
    if (!(dot(from, to) > least)) wide++;
  }
  return steps > 0 && wide * 100 <= steps;
}

/**
 * A flight's samples for the page, without those that add nothing to the drawing. Low over the Moon the integrator takes some 70
 * steps a revolution, for the bumps in its gravity (physics model 6), and a month there would send four times the points it
 * needs. A sample stays where the pull has turned by `turn` since the last one kept (drawnTurn), so a flight with few steps a
 * revolution keeps them all; so do the first, the last and those next to the times `edges` (ascending: burns' starts and ends).
 */
export function thinSamples(x: Float64Array, turn: number, edges: readonly number[] = []): Float64Array {
  const n = x.length / S;
  if (!(turn > 0) || n < 3) return x;
  const least = Math.cos(turn);
  const out = new Float64Array(x.length);
  let m = 0, kept = 0, e = 0;
  const keep = (i: number) => { out.set(x.subarray(i * S, (i + 1) * S), S * m++); kept = i; };
  const from = [0, 0, 0], to = [0, 0, 0];
  keep(0);
  pullAt(x, 0, from);
  for (let i = 1; i < n - 1; i++) {
    while (e < edges.length && edges[e] < x[(i - 1) * S] - 1e-6) e++;
    const edge = e < edges.length && edges[e] <= x[(i + 1) * S] + 1e-6;
    pullAt(x, i, to);
    if (!edge && i - kept <= DRAWN_SKIP && dot(from, to) > least) continue;
    keep(i);
    from[0] = to[0]; from[1] = to[1]; from[2] = to[2];
  }
  keep(n - 1);
  return out.slice(0, m * S);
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

/** BandLeg.share: how the spread of all the band's flights compares to that of the outermost, where they end. */
export function railShare(flights: readonly Float64Array[], rails: readonly Float64Array[], center: Float64Array): number {
  const t = Math.min(center[center.length - S], ...flights.map((f) => f[f.length - S] ?? Infinity));
  const p = [0, 0, 0], q = [0, 0, 0];
  positionAt(center, t, p);
  const ms = (xs: readonly Float64Array[]) => xs.reduce((s, x) => { positionAt(x, t, q); return s + (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2; }, 0) / Math.max(1, xs.length);
  const b = ms(rails);
  return b > 0 ? Math.sqrt(ms(flights.filter((f) => f.length)) / b) : 1;
}

/** Slices of the band's fill per leg: 300 for one leg, shared out (at least 24 each) beyond two. */
export function legRings(legs: number, one: number): number {
  return Math.max(24, Math.min(one, Math.floor((2 * one) / Math.max(1, legs))));
}

/** BandLeg.burn of the band around the purple line: what tracking has left open of the burns flown, with no further ones. */
export const COAST_LEG = -1;

/** A leg of the band as the worker sends it: its sample flights (REPLAY_SAMPLE_STRIDE numbers per sample). */
export interface BandLeg extends Leg {
  /** The path the band is around, when it is not the planned flight (COAST_LEG). */
  center?: Float64Array;
  rails: Float64Array[];
  /** The rails are the 8 corners of burn `burn`'s own error box, in order (the first leg); else the outermost runs. */
  box: boolean;
  /** Root mean square distance of all its flights from the path, over that of the rails sent (1 when absent). */
  share?: number;
}

// ---------------------------------------------------------------------------
// How far off the estimate's numbers can be, from the band's flights

/** Closest approaches and positions over the band's flights. Their errors are at the bound, 3.46 sigma, per axis; the ± given are 95 % ranges (pass.ts). */
export interface Spread {
  /** The band around the coast (COAST_LEG): where the craft can be; null when no flown burn's error is open. */
  coast: BandLeg | null;
  /** Per encounter ahead: the body, the estimate's time, the distance from its altitude that 95 % of flights keep to (m), and the share that hit. */
  encounters: { body: string; t: number; within: number; hit: number }[];
}

/** A closest approach ahead to follow through the band's flights, in [a, b] (absolute s). */
export interface Encounter { body: string; t: number; altitude: number; a: number; b: number }

/** At most this many bodies' passes, this many passes of one body (more is an orbit, not an encounter). */
const MAX_ENCOUNTERS = 8;
const MAX_PASSES = 3;
/** Farther than this at closest (m) is not an encounter. */
const ENCOUNTER_DISTANCE = 2e9;
const CLOSEST_KINDS: readonly string[] = ['periapsis', 'impact', 'atmosphere-entry'];

/** The estimate's closest approaches worth a range: after `t0`, the first time its errors are not known (a burn's cutoff, or now). */
export function encountersAhead(events: readonly TrajectoryEvent[], t0: number, end: number): Encounter[] {
  const by = new Map<string, { t: number; altitude: number }[]>();
  for (const e of events) {
    if (e.t <= t0 || e.body === 'sun' || e.distance > ENCOUNTER_DISTANCE || !CLOSEST_KINDS.includes(e.kind)) continue;
    const ts = by.get(e.body) ?? [];
    // (An entry and the impact after it are one pass.)
    if (!ts.length || e.t - ts[ts.length - 1].t > 3600 || e.kind === 'periapsis') ts.push({ t: e.t, altitude: e.altitude });
    by.set(e.body, ts);
  }
  const out: Encounter[] = [];
  for (const [body, ts] of by) {
    if (ts.length > MAX_PASSES) continue;
    ts.forEach(({ t, altitude }, i) => out.push({ body, t, altitude, a: i ? (ts[i - 1].t + t) / 2 : Math.max(t0, t - 10 * 86400), b: i + 1 < ts.length ? (t + ts[i + 1].t) / 2 : Math.min(end, t + 10 * 86400) }));
  }
  return out.sort((x, y) => x.t - y.t).slice(0, MAX_ENCOUNTERS);
}

/**
 * Closest distance of the pass nearest in time to `t` in a flight relative to a body (7 numbers per sample: t, position,
 * velocity), by cubic Hermite between samples. A flight still coming closer at its end (an impact) is closest there; one
 * without a pass, wherever it is closest. A periapsis of the orbit it left long before is not the pass.
 */
export function closestDistance(x: Float64Array, t: number): number {
  const p = [0, 0, 0];
  const n = x.length / 7;
  const r = (i: number) => Math.hypot(x[7 * i + 1], x[7 * i + 2], x[7 * i + 3]);
  const rv = (i: number) => x[7 * i + 1] * x[7 * i + 4] + x[7 * i + 2] * x[7 * i + 5] + x[7 * i + 3] * x[7 * i + 6];
  let best = Infinity, off = Infinity, least = Infinity;
  for (let i = 0; i < n; i++) {
    least = Math.min(least, r(i));
    const pass = i + 1 < n ? rv(i) < 0 && rv(i + 1) >= 0 : rv(i) < 0;
    if (!pass || Math.abs(x[7 * i] - t) >= off) continue;
    off = Math.abs(x[7 * i] - t);
    best = r(i);
    if (i + 1 >= n) continue;
    const h = x[7 * i + 7] - x[7 * i];
    for (let q = 1; q <= 32; q++) {
      const s = q / 32, s2 = s * s, s3 = s2 * s;
      for (let c = 0; c < 3; c++) p[c] = (2 * s3 - 3 * s2 + 1) * x[7 * i + 1 + c] + (s3 - 2 * s2 + s) * h * x[7 * i + 4 + c] + (3 * s2 - 2 * s3) * x[7 * i + 8 + c] + (s3 - s2) * h * x[7 * i + 11 + c];
      best = Math.min(best, Math.hypot(p[0], p[1], p[2]));
    }
  }
  return Number.isFinite(best) ? best : least;
}

/** How far from the estimate the craft can be at t (absolute s), m (2 sigma, all directions together); null when its position is known or not covered. */
export function positionSpread(spread: Spread | null, t: number): number | null {
  const c = spread?.coast;
  if (!c?.center || t < c.center[0] || t > c.center[c.center.length - S]) return null;
  const p = [0, 0, 0], q = [0, 0, 0];
  positionAt(c.center, t, p);
  let sum = 0;
  for (const x of c.rails) {
    positionAt(x, t, q);
    sum += (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
  }
  return ((2 / BAND_SIGMAS) * (c.share ?? 1) * Math.sqrt(sum / c.rails.length));
}

/** How far off an event's closest altitude can be, if it is one of the encounters followed. */
export function spreadOf(spread: Spread | null, ev: TrajectoryEvent): { within: number; hit: number } | null {
  if (!spread || !CLOSEST_KINDS.includes(ev.kind)) return null;
  let best: Spread['encounters'][number] | null = null;
  for (const e of spread.encounters) if (e.body === ev.body && Math.abs(e.t - ev.t) < 2 * 86400 && (!best || Math.abs(e.t - ev.t) < Math.abs(best.t - ev.t))) best = e;
  return best && { within: best.within, hit: best.hit };
}
