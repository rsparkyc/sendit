/**
 * The flight's drawn line, made smooth between its samples. A flight of years sends few samples for each revolution of a low
 * orbit (some 30: corners of 12 degrees, chords passing 35 km inside the orbit), and straight lines between them show. Here
 * points are added where the line turns, by the same interpolation that places the spacecraft and the markers
 * (trajectory.ts stateAt), each taken into the frame at its own time. Display only. Pure.
 *
 * A flight can hold years of parking orbit, so the points added are capped (`budget`). They go outward from the `seeds` (the
 * time cursor and now) both ways, each side getting its share: what is near them is smooth whatever the rest of the flight
 * would cost. `near` says how far the seeds may move before it is worth doing again.
 *
 * Beyond that the samples alone would show their corners beside the smooth part, so the whole line gets some points as well (`even`):
 * as many in every revolution, as fine as a cap of their own allows. They don't depend on the seeds, and are worked out once for a line.
 *
 * While a burn is dragged a new flight comes every frame or two, and all before the burn is the same as in the one before. That
 * part is taken from the line `before` as it is, points added included: evaluating the ephemeris for it is most of the cost.
 */
import { newFrameState, toFrame, type FrameSpec } from './frames';
import { anchorSegments, frameEvaluator, SLICE_SAMPLES, trajectoryPathJob, type AnchoredSegment, type FrameContext, type FramePath, type SlicedJob } from './paths';
import { gapsAt } from './seams';
import { findInterval, SAMPLE_STRIDE, stateAt, type Trajectory } from './trajectory';

/** The most the drawn line turns from one chord to the next, rad (0.9 degrees): some 430 points a revolution, 190 m off a low orbit. */
export const SMOOTH_TURN = 0.015;
/**
 * The most the line turns from one chord to the next where no seed is near, rad: the finest of these there are points enough for (`even`).
 * If the coarsest takes too many (years of low orbit, a corner of 14 degrees at each sample) there are none.
 */
export const EVEN_TURNS: readonly number[] = [0.03, 0.045, 0.06, 0.09, 0.12];
/** A stretch whose chord passes nearer than this to the curve needs no points, m. */
const FLAT = 1;
/** Samples per block of the line (SmoothPath.blocks). */
const BLOCK = 255;

/** Points for the whole line, equally fine everywhere: those of stretch i are `at[i]` to `at[i + 1]` of `points`. */
export interface EvenPoints {
  /** The turn they leave, of EVEN_TURNS; 0: it would take more than `budget`, and there are none. */
  readonly turn: number;
  readonly budget: number;
  readonly at: Int32Array;
  readonly points: Float64Array;
  /** Of the stretches before this one only (the line goes on differently from there). */
  readonly until: number;
}

export interface SmoothPath extends FramePath {
  /** The line with a point per sample only. */
  readonly base: FramePath;
  /** Points added around the seeds, and the most there could have been. */
  readonly added: number;
  readonly budget: number;
  /** The times (absolute s) around each seed within which the line is smooth well beyond a cursor there. */
  readonly near: readonly (readonly [number, number])[];
  /** Vertex of every BLOCK-th sample: stretches between two of them that got the same points are the same from one path to the next. */
  readonly blocks: Int32Array;
  /** Per block, 1: it has no points added, or the ones it has in `before`, of the same `base`. */
  readonly same: Uint8Array;
  /** The points all of it has, whatever the seeds; null: not worked out. */
  readonly even: EvenPoints | null;
  /** Points were left out for want of `work`. */
  readonly short: boolean;
  /** What it was made from, for the next one (`before`). */
  readonly from: { readonly tr: Trajectory; readonly extra: ReadonlyMap<number, Float64Array> };
}

export interface SmoothOptions {
  readonly seeds: readonly number[];
  /** Points added at most. */
  readonly budget: number;
  /** Samples and points worked out at most, not counting those of `before`; of the points at least LEAST_POINTS. Absent: as many as there are. */
  readonly work?: number;
  /** Points for the whole line besides (EVEN_TURNS), at most. Absent: those `before` has, as far as the flights are the same. */
  readonly even?: number;
  /** The line drawn before this one, in the same frame and by the same ephemeris. */
  readonly before?: SmoothPath | null;
}

/** Points that are worked out even if the samples alone take all of `work`: two revolutions of a low orbit. */
const LEAST_POINTS = 600;

/** How many samples two flights have in common, at the start and at the end. */
export interface Shared { readonly head: number; readonly tail: number }

/** The last answer: the line, the crossings and the segments all ask for the same two flights. */
let compared: { a: WeakRef<Float64Array>; b: WeakRef<Float64Array>; is: Shared } | null = null;
/** Whoever put flight b together from a knows what they share: it need not be looked for. */
export function sharing(a: Float64Array, b: Float64Array, is: Shared): void {
  compared = { a: new WeakRef(a), b: new WeakRef(b), is };
}
/**
 * The samples of the two flights that are the same. While a burn is dragged that is all before it, and at the end what a preview has not
 * flown yet, still of the edit before.
 */
export function sharedSamples(a: Trajectory, b: Trajectory): Shared {
  if (compared && compared.a.deref() === a.data && compared.b.deref() === b.data) return compared.is;
  const head = sameSamples(a, b), most = Math.min(a.n, b.n) - head;
  const x = a.data, y = b.data, ex = a.n * SAMPLE_STRIDE - 1, ey = b.n * SAMPLE_STRIDE - 1;
  let i = 0;
  while (i < most * SAMPLE_STRIDE && x[ex - i] === y[ey - i]) i++;
  const is = { head, tail: Math.floor(i / SAMPLE_STRIDE) };
  compared = { a: new WeakRef(x), b: new WeakRef(y), is };
  return is;
}
/** Leading samples of the two flights that are the same. */
function sameSamples(a: Trajectory, b: Trajectory): number {
  const n = Math.min(a.n, b.n), x = a.data, y = b.data;
  if (x === y) return n;
  let i = 0;
  while (i < n * SAMPLE_STRIDE && x[i] === y[i]) i++;
  return Math.floor(i / SAMPLE_STRIDE);
}
const NONE: Shared = { head: 0, tail: 0 };
/** The samples of `tr` whose points `before` has (none if some of its samples had no ephemeris). */
const keptOf = (tr: Trajectory, before?: SmoothPath | null): Shared => (before && before.base.times.length === before.from.tr.n ? sharedSamples(before.from.tr, tr) : NONE);

/** trajectoryPath, smooth around the seeds. */
export function smoothPath(ctx: FrameContext, spec: FrameSpec, tr: Trajectory, opts: SmoothOptions): SmoothPath {
  return smoothTrajectoryJob(ctx, spec, tr, opts).step(Infinity)!;
}

/** smoothPath in slices; `base`: the line through the samples, when it is there already. */
export function smoothTrajectoryJob(ctx: FrameContext, spec: FrameSpec, tr: Trajectory, opts: SmoothOptions, base?: FramePath): SlicedJob<SmoothPath> {
  const shared = keptOf(tr, opts.before), old = opts.before?.base, kept = shared.head;
  const part = (a: number, z: number) => (old && z > a ? { points: old.points.subarray(3 * a, 3 * z), times: old.times.subarray(a, z) } : undefined);
  const first = base ? null : trajectoryPathJob(ctx, spec, tr, part(0, kept), old && part(old.times.length - shared.tail, old.times.length));
  let work = base ? addPoints(ctx, spec, tr, base, opts, kept, shared.tail) : null;
  return {
    step(deadline) {
      if (!work) {
        const path = first!.step(deadline);
        if (!path) return null;
        work = addPoints(ctx, spec, tr, path, opts, kept, shared.tail);
      }
      return work.step(deadline);
    },
  };
}

/** Whether the line should be made again: a seed has left the stretch that is smooth around it, or more points are allowed now (`limited`: `work` still is). */
export function smoothStale(p: SmoothPath, seeds: readonly number[], budget: number, limited = false): boolean {
  if ((p.added >= p.budget && budget > p.budget) || (p.short && !limited)) return true;
  return seeds.some((t) => !p.near.some(([a, b]) => t >= a && t <= b));
}

/** Whether the line has the points for all of it that `budget` allows. */
export const isEven = (p: SmoothPath, budget: number): boolean => p.even !== null && p.even.budget === budget && p.even.until >= p.base.times.length - 1;

/** One way out from a seed: the next stretch to look at, and the points spent so far. */
interface Side { i: number; readonly step: 1 | -1; spent: number; done: boolean; /** The first stretch left out for want of work. */ lacks?: number }

function addPoints(ctx: FrameContext, spec: FrameSpec, tr: Trajectory, base: FramePath, opts: SmoothOptions, kept: number, tail: number): SlicedJob<SmoothPath> {
  const { times, points } = base;
  const n = times.length, m = n - 1;
  const s = { pos: new Float64Array(3 * ctx.count), vel: new Float64Array(3 * ctx.count), fs: newFrameState() };
  const st = new Float64Array(6);
  const evaluated = frameEvaluator(ctx, spec, s);
  const frame = (t: number): boolean => evaluated(t) !== null;
  /** The points added in stretch i (vertex i to i + 1), and their number + 1 (0: not looked at yet). */
  const extra = new Map<number, Float64Array>();
  const pieces = new Int32Array(Math.max(0, m));
  /** Stretches left out for want of `work`. */
  const missed = new Set<number>();
  let left = Math.max(0, Math.floor(opts.budget));
  /** Points that may still be worked out, and those of the line before in the stretches whose corners are all kept. */
  let fresh = opts.work === undefined ? Infinity : Math.max(LEAST_POINTS, opts.work - (tr.n - kept - tail));
  const old = kept ? opts.before!.from.extra : null;
  let short = false;
  /** The stretches between two flights: not drawn, and no part of how the line bends. */
  const apart = new Set(gapsAt(times, tr.seams));
  /** The stretches the line before has points in, in order: once no more may be worked out, only these are worth a look. */
  const had = old && fresh < Infinity ? Int32Array.from(old.keys()).sort() : new Int32Array(0);
  /** The first of them from stretch i on, going `step`'s way; past the flight's end when there is none. */
  const nextHad = (i: number, step: 1 | -1): number => {
    let lo = 0, hi = had.length;
    while (lo < hi) {
      const k = (lo + hi) >> 1;
      if (had[k] < i || (step < 0 && had[k] === i)) lo = k + 1;
      else hi = k;
    }
    return step > 0 ? (lo < had.length ? had[lo] : m) : lo > 0 ? had[lo - 1] : -1;
  };

  /** Sample of vertex i (samples without ephemeris have none). */
  const sampleOf = (i: number): number => {
    if (n === tr.n) return i;
    const j = findInterval(tr, times[i]);
    return tr.data[j * SAMPLE_STRIDE] === times[i] ? j : j + 1;
  };
  /** Whether stretch i is one motion between two samples next to each other, not a gap in the ephemeris nor between two flights. */
  const whole = (i: number): boolean => {
    const j = sampleOf(i);
    if (apart.has(i) || sampleOf(i + 1) !== j + 1) return false;
    // The mean velocity is that of the two ends, but for a fraction of its change, unless a jump is in between.
    const d = tr.data, a = j * SAMPLE_STRIDE, b = a + SAMPLE_STRIDE, h = d[b] - d[a];
    if (!(h > 0)) return false;
    let off = 0, change = 0;
    for (let k = 1; k <= 3; k++) {
      off += ((d[b + k] - d[a + k]) / h - (d[a + 3 + k] + d[b + 3 + k]) / 2) ** 2;
      change += (d[b + 3 + k] - d[a + 3 + k]) ** 2;
    }
    return Math.sqrt(off) <= 0.3 * Math.sqrt(change) + 1e-2;
  };
  const chord = (i: number): number => Math.hypot(points[3 * i + 3] - points[3 * i], points[3 * i + 4] - points[3 * i + 1], points[3 * i + 5] - points[3 * i + 2]);
  /** How sharply the line bends at vertex i, rad/m; 0 where it does not go on there. */
  const bend = (i: number): number => {
    if (i <= 0 || i >= m || apart.has(i - 1) || apart.has(i)) return 0;
    const a = chord(i - 1), b = chord(i);
    if (!(a > 0) || !(b > 0)) return 0;
    let dot = 0;
    for (let k = 0; k < 3; k++) dot += (points[3 * i + k] - points[3 * i - 3 + k]) * (points[3 * i + 3 + k] - points[3 * i + k]);
    return (2 * Math.acos(Math.max(-1, Math.min(1, dot / (a * b))))) / (a + b);
  };
  /** How fast the frame turns, rad/s. Over a stretch in which it turns far, the samples alone don't show how the line winds. */
  let spin = 0;
  if (spec.kind !== 'inertial' && spec.kind !== 'barycentric') for (const t of opts.seeds) if (frame(t)) spin = Math.max(spin, Math.hypot(s.fs.omega[0], s.fs.omega[1], s.fs.omega[2]));
  const turnOf = (i: number): number => {
    const l = chord(i);
    const ends = Math.max(bend(i), bend(i + 1));
    let turn = Math.min(Math.PI, l * ends);
    // A flight of two samples has no corner to go by.
    if (m === 1 && frame((times[0] + times[1]) / 2) && stateAt(tr, (times[0] + times[1]) / 2, st)) {
      const q = [0, 0, 0];
      toFrame(s.fs, st, 0, q, 0);
      turn = l > 0 ? (8 * Math.hypot(...q.map((x, k) => x - (points[k] + points[3 + k]) / 2))) / l : 0;
    }
    if ((l * turn) / 8 < FLAT) turn = 0;
    const wound = spin * (times[i + 1] - times[i]);
    return wound > 1 ? Math.max(turn, wound) : turn;
  };
  /** Look at stretch i: the points it got. */
  const look = (d: Side): number => {
    const { i } = d;
    if (pieces[i]) {
      if (missed.has(i)) d.lacks ??= i; // (left out coming the other way)
      return 0;
    }
    pieces[i] = 1;
    let p = Math.min(left + 1, Math.ceil(turnOf(i) / SMOOTH_TURN));
    if (!(p > 1) || !whole(i)) return 0;
    const same = i + 2 < kept || kept === tr.n ? old?.get(i) : undefined;
    if (same?.length === 3 * (p - 1)) {
      extra.set(i, same);
      pieces[i] = p;
      left -= p - 1;
      return p - 1;
    }
    if (p - 1 > fresh) {
      short = true;
      d.lacks ??= i;
      missed.add(i);
      p = fresh + 1;
      if (p < 2) return 0;
    }
    const out = new Float64Array(3 * (p - 1));
    const ta = times[i], h = times[i + 1] - ta;
    for (let k = 1; k < p; k++) {
      const t = ta + (h * k) / p;
      if (!frame(t) || !stateAt(tr, t, st)) return 0;
      toFrame(s.fs, st, 0, out, 3 * k - 3);
    }
    extra.set(i, out);
    pieces[i] = p;
    left -= p - 1;
    fresh -= p - 1;
    return p - 1;
  };

  const given = opts.before?.even ?? null;
  /** Of those points, the stretches that are as they were. */
  const givenTo = !given || !kept ? 0 : kept === tr.n ? given.until : Math.max(0, Math.min(given.until, kept - 2));
  let even: EvenPoints | null = given && givenTo > 0 ? (givenTo === given.until ? given : { ...given, until: givenTo }) : null;
  /** Work out the points for the whole line, a stretch at a time. */
  function* evenOut(budget: number): Generator<void, void> {
    const turns = new Float64Array(Math.max(0, m)), need = EVEN_TURNS.map(() => 0);
    const none: EvenPoints = { turn: 0, budget, at: new Int32Array(0), points: new Float64Array(0), until: Math.max(0, m) };
    for (let i = 0; i < m; i++) {
      const turn = turnOf(i);
      if (turn > EVEN_TURNS[0] && whole(i)) {
        turns[i] = turn;
        EVEN_TURNS.forEach((x, k) => { need[k] += Math.ceil(turn / x) - 1; });
        if (need[need.length - 1] > budget) {
          even = none;
          return;
        }
      }
      yield;
    }
    const level = need.findIndex((x) => x <= budget), turn = EVEN_TURNS[level];
    const from = new Int32Array(m + 1), out = new Float64Array(3 * need[level]);
    let o = 0;
    for (let i = 0; i < m; i++) {
      const p = Math.max(1, Math.ceil(turns[i] / turn)), ta = times[i], h = times[i + 1] - ta, start = o;
      if (given && i < givenTo && given.turn === turn && given.at[i + 1] - given.at[i] === p - 1) {
        out.set(given.points.subarray(3 * given.at[i], 3 * given.at[i + 1]), 3 * o);
        o += p - 1;
      } else {
        for (let k = 1; k < p; k++) {
          const t = ta + (h * k) / p;
          if (!frame(t) || !stateAt(tr, t, st)) {
            o = start;
            break;
          }
          toFrame(s.fs, st, 0, out, 3 * o++);
        }
      }
      from[i + 1] = o;
      yield;
    }
    even = { turn, budget, at: from, points: out, until: m };
  }
  let evening = opts.even === undefined || (even && even.budget === opts.even && even.until >= m) ? null : evenOut(opts.even);

  const at = (t: number): number => {
    let lo = 0, hi = n;
    while (lo < hi) {
      const k = (lo + hi) >> 1;
      if (times[k] <= t) lo = k + 1;
      else hi = k;
    }
    return Math.max(0, Math.min(m - 1, lo - 1));
  };
  const starts = m > 0 ? opts.seeds.filter(Number.isFinite).map(at) : [];
  const sides: Side[] = starts.flatMap((i): Side[] => [{ i, step: 1, spent: 0, done: false }, { i: i - 1, step: -1, spent: 0, done: i === 0 }]);
  let out: SmoothPath | null = null;

  /** Where side d has half of its points behind it; without end when it got to the end of the flight. */
  const reach = (d: Side): number => {
    if (d.done && d.lacks === undefined) return d.step * Infinity;
    let i = d.i - d.step, spent = 0;
    while (i > 0 && i < m && i !== d.lacks && spent < d.spent / 2) {
      spent += pieces[i] - 1;
      i -= d.step;
    }
    return times[Math.max(0, Math.min(m, d.step > 0 ? i + 1 : i))];
  };
  const join = (): SmoothPath => {
    const near = starts.map((i, k): [number, number] => [Math.min(times[i], reach(sides[2 * k + 1])), Math.max(times[i + 1], reach(sides[2 * k]))]);
    // (Nothing to be smooth: the cursor may go anywhere.)
    if (!near.length) near.push([-Infinity, Infinity]);
    const added = opts.budget - left;
    const layer = even && even.turn > 0 ? even : null, until = layer ? Math.min(layer.until, m) : 0;
    const evenly = (i: number): number => (i < until ? layer!.at[i + 1] - layer!.at[i] : 0);
    const blocks = new Int32Array(Math.floor(m / BLOCK) + 1);
    // The stretches with points of their own around the seeds (the last one looked at may have got fewer than all have).
    const fine = [...extra.keys()].filter((i) => extra.get(i)!.length > 3 * evenly(i)).sort((x, y) => x - y);
    const more = fine.reduce((sum, i) => sum + extra.get(i)!.length / 3 - evenly(i), until ? layer!.at[until] : 0);
    const same = sameBlocks(blocks.length, layer, until);
    const rest = { base, added, budget: opts.budget, near, blocks, same, even, short, from: { tr, extra } };
    if (!more) {
      for (let b = 0; b < blocks.length; b++) blocks[b] = b * BLOCK;
      return { points, times, gaps: [...apart], ...rest };
    }
    const ps = new Float64Array(3 * (n + more)), ts = new Float64Array(n + more);
    let from = 0, o = 0, b = 0;
    /** Vertices from..to of the base as they are, with the points all have in the stretches between them. */
    const copy = (to: number) => {
      for (; from <= to && from < until; from++) {
        if (from === b * BLOCK) blocks[b++] = o;
        for (let k = 0; k < 3; k++) ps[3 * o + k] = points[3 * from + k];
        ts[o++] = times[from];
        if (from === to) continue;
        const { at, points: q } = layer!, p = at[from + 1] - at[from] + 1, h = times[from + 1] - times[from];
        for (let k = 1, x = 3 * at[from]; k < p; k++, x += 3) {
          ps[3 * o] = q[x];
          ps[3 * o + 1] = q[x + 1];
          ps[3 * o + 2] = q[x + 2];
          ts[o++] = times[from] + (h * k) / p;
        }
      }
      if (from > to) return;
      ps.set(points.subarray(3 * from, 3 * to + 3), 3 * o);
      ts.set(times.subarray(from, to + 1), o);
      for (; b < blocks.length && b * BLOCK <= to; b++) blocks[b] = o + b * BLOCK - from;
      o += to + 1 - from;
      from = to + 1;
    };
    for (const i of fine) {
      copy(i);
      const x = extra.get(i)!, p = x.length / 3 + 1, h = times[i + 1] - times[i];
      ps.set(x, 3 * o);
      for (let k = 1; k < p; k++) ts[o++] = times[i] + (h * k) / p;
    }
    copy(m);
    return { points: ps, times: ts, gaps: gapsAt(ts, tr.seams), ...rest };
  };
  /** SmoothPath.same. */
  const sameBlocks = (count: number, layer: EvenPoints | null, until: number): Uint8Array => {
    const same = new Uint8Array(count).fill(1), { before } = opts;
    const was = before?.base === base ? before : null;
    if (layer && was?.even !== even) for (let b = 0; b < count; b++) if (layer.at[Math.min(until, (b + 1) * BLOCK)] > layer.at[Math.min(until, b * BLOCK)]) same[b] = 0;
    for (const [i, x] of extra) if (was?.from.extra.get(i) !== x) same[Math.floor(i / BLOCK)] = 0;
    if (was) for (const i of was.from.extra.keys()) if (!extra.has(i)) same[Math.floor(i / BLOCK)] = 0;
    return same;
  };

  return {
    step(deadline) {
      while (!out) {
        for (let k = 0; k < SLICE_SAMPLES; k++) {
          let d: Side | null = null;
          for (const x of sides) if (!x.done && (!d || x.spent < d.spent)) d = x;
          if (!d || left <= 0) {
            if (evening && !evening.next().done) continue;
            evening = null;
            out = join();
            break;
          }
          d.spent += look(d);
          d.i += d.step;
          if (fresh < 1 && d.i >= 0 && d.i < m) {
            // (Not one by one through what may be months of low orbit.)
            const i = nextHad(d.i, d.step);
            if (i !== d.i) {
              short = true;
              d.lacks ??= d.i;
              d.i = i;
            }
          }
          if (d.i < 0 || d.i >= m) d.done = true;
        }
        if (!out && performance.now() >= deadline) return null;
      }
      return out;
    },
  };
}

/** The first vertices of the two lines that are the same, given the flights' leading samples in common: those of all but the last stretch between them. */
export function sameVertices(a: SmoothPath, b: SmoothPath, head: number): number {
  if (head < 2) return 0;
  const end = b.from.tr.data[(head - 2) * SAMPLE_STRIDE], n = Math.min(a.times.length, b.times.length);
  let i = 0;
  while (i < n && a.times[i] === b.times[i] && b.times[i] <= end) i++;
  return i;
}

/**
 * The last vertices of the two lines that are the same, none of them among the first `head`: while a burn is dragged, what the preview has
 * not flown yet, still of the edit before. Read off the vertices themselves, as the two lines need not have the same number of them.
 */
export function sameEnd(a: FramePath, b: FramePath, head: number): number {
  const p = a.points, q = b.points, n = a.times.length, m = b.times.length, most = Math.min(n, m) - head;
  let k = 0;
  for (let i = n - 1, j = m - 1; k < most && a.times[i] === b.times[j]; i--, j--, k++) {
    if (p[3 * i] !== q[3 * j] || p[3 * i + 1] !== q[3 * j + 1] || p[3 * i + 2] !== q[3 * j + 2]) break;
  }
  return k;
}

/** The line's segments as last drawn, by what they cover (LineSegments). */
type Drawn = Map<string, AnchoredSegment[]>;

/**
 * anchorSegments of stretches of a SmoothPath, cut at its blocks. A stretch with the same points as in the line drawn before is the
 * same object, and the scene leaves it on the GPU: years of parking orbit are not sent anew. Those are the blocks whose points are the
 * same when only the smooth part has moved (`again`), and all in the vertices two lines have in common (sameVertices, sameEnd).
 *
 * Blocks are counted from the start, so a line with more or fewer samples in the middle has them elsewhere at its end. There it is cut
 * where the line before was, counted from the end.
 */
export class LineSegments {
  private before: Drawn = new Map();
  private now: Drawn = new Map();
  private again = false;
  private same = 0;
  private end = 0;
  /** The line being drawn, and the vertices it is cut at: its own blocks, then at its end what it has from the line before. */
  private cuts: { of: FramePath; at: ArrayLike<number> } | null = null;
  /** Where the line before was cut in the vertices at the end that this one has too, counted from the end. */
  private endCuts: number[] = [];
  /** Vertices made ready for the graphics card since the page was loaded, for tests. */
  sent = 0;

  /** A line is about to be drawn; `again`: the one drawn before, smooth elsewhere; `same`: its first vertices that are also the one's before, glow included; `end`: its last ones that are (none with `again`). */
  begin(again: boolean, same = 0, end = 0): void {
    this.before = again || same > 0 || end > 0 ? this.now : new Map();
    this.again = again;
    this.same = same;
    this.end = end;
    const was = this.cuts, n = was?.of.times.length ?? 0;
    this.endCuts = was && end > 0 ? Array.from(was.at).filter((v) => v >= n - end).map((v) => n - v) : [];
    this.cuts = null;
    this.now = new Map();
  }

  private cutsOf(path: FramePath, blocks: Int32Array): ArrayLike<number> {
    if (this.cuts?.of !== path) {
      const n = path.times.length;
      this.cuts = { of: path, at: this.end > 0 ? [...blocks.filter((v) => v < n - this.end), ...this.endCuts.map((k) => n - k)] : blocks };
    }
    return this.cuts.at;
  }

  /** The same segment with `apart`, one object for as long as the segment is. */
  private readonly pasts = new WeakMap<AnchoredSegment, AnchoredSegment>();
  private past(x: AnchoredSegment): AnchoredSegment {
    if (x.apart) return x;
    let y = this.pasts.get(x);
    if (!y) this.pasts.set(x, (y = { ...x, apart: true }));
    return y;
  }

  /** Vertices a to z (inclusive), but for the stretches at its gaps. `glow`: of the whole line. */
  of(path: FramePath & { blocks?: Int32Array; same?: Uint8Array }, a: number, z: number, unit: number, glow?: Float32Array): AnchoredSegment[] {
    const cut = (i: number, j: number) => {
      this.sent += j - i + 1;
      return anchorSegments(path.points.subarray(3 * i, 3 * j + 3), unit, 256, glow?.subarray(3 * i, 3 * j + 3));
    };
    if (!(z > a)) return [];
    const gap = path.gaps?.find((g) => g >= a && g < z);
    // (Of what is past it the first says so, for the scene's count of vertices.)
    if (gap !== undefined) return [...this.of(path, a, gap, unit, glow), ...this.of(path, gap + 1, z, unit, glow).map((x, k) => (k ? x : this.past(x)))];
    if (!path.blocks) return cut(a, z);
    const out: AnchoredSegment[] = [];
    const at = this.cutsOf(path, path.blocks), end = path.times.length - this.end;
    let b = 0;
    while (b < at.length && at[b] <= a) b++;
    for (let i = a; i < z; b++) {
      const j = b < at.length ? Math.min(z, at[b]) : z;
      const key = `${path.times[i]} ${path.times[j]} ${j - i}`;
      const seg = (j < this.same || i >= end || (this.again && path.same?.[b - 1]) ? this.before.get(key) : undefined) ?? cut(i, j);
      this.now.set(key, seg);
      out.push(...seg);
      i = j;
    }
    return out;
  }
}
