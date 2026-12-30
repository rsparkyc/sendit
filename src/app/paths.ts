/**
 * Body paths and spacecraft trajectories in a plotting frame, as float64
 * point lists, and their split into locally-anchored float32 segments for the
 * GPU. Pure: takes an evaluator callback rather than the ephemeris itself.
 */
import { computeFrame, newFrameState, toFrame, type FrameSpec, type FrameState, type Orientation, type Sunward } from './frames';
import { SAMPLE_STRIDE, type Trajectory } from './trajectory';

/** Positions and velocities of all bodies at t; false if not available. */
export type Evaluator = (t: number, pos: Float64Array, vel: Float64Array) => boolean;

export interface FrameContext {
  readonly count: number;
  readonly gm: ArrayLike<number>;
  readonly evaluate: Evaluator;
  /** The same numbers for the bodies `which` only, one after the other: a frame about one body does not need the rest. */
  readonly evaluateSome?: (t: number, which: readonly number[], pos: Float64Array, vel: Float64Array) => boolean;
  /** Body orientation, for surface-fixed frames. */
  readonly orient?: Orientation;
  /** Axes of frames turning with the Sun. */
  readonly sunward?: Sunward;
  /** Display pole for body-centered inertial frames (BodySnapshot.pole). */
  readonly pole?: (body: number, out: Float64Array) => boolean;
}

/** Points (3 per sample) in frame coordinates, plus the sample times. */
export interface FramePath {
  readonly points: Float64Array;
  readonly times: Float64Array;
  /** Start index of each contiguous run of samples (a new run begins after a gap). Absent: one run. */
  readonly runs?: readonly number[];
  /** Samples filled from the Kepler orbit rather than evaluated. */
  readonly filled?: number;
  /** Vertices from which no line goes to the next one: that is of another flight (seams.ts). */
  readonly gaps?: readonly number[];
}

/** The bodies whose place a frame goes by; null: all of them. */
const bodiesOf = (spec: FrameSpec): readonly number[] | null =>
  (spec.kind === 'inertial' || spec.kind === 'surface' ? [spec.center] : spec.kind === 'rotating' ? [spec.center, spec.secondary] : null);

/** Work out the frame at t (false: no ephemeris there), asking for no more bodies than it takes; the rest of `s` stays as it is. */
export function frameEvaluator(ctx: FrameContext, spec: FrameSpec, s: FrameScratch = scratch(ctx)): (t: number) => FrameState | null {
  const which = ctx.evaluateSome ? bodiesOf(spec) : null;
  const p = new Float64Array(3 * (which?.length ?? 0)), v = new Float64Array(p.length);
  let axes = false;
  return (t) => {
    if (which) {
      if (!ctx.evaluateSome!(t, which, p, v)) return null;
      // An inertial frame only goes along with its center: its axes hold for all times.
      if (axes) {
        s.fs.origin.set(p);
        s.fs.originVel.set(v);
        return s.fs;
      }
      axes = spec.kind === 'inertial';
      for (let j = 0; j < which.length; j++) for (let k = 0; k < 3; k++) {
        s.pos[3 * which[j] + k] = p[3 * j + k];
        s.vel[3 * which[j] + k] = v[3 * j + k];
      }
    } else if (!ctx.evaluate(t, s.pos, s.vel)) return null;
    return computeFrame(spec, { count: ctx.count, pos: s.pos, vel: s.vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole, sunward: ctx.sunward }, s.fs);
  };
}

type FrameScratch = { pos: Float64Array; vel: Float64Array; fs: FrameState };
function scratch(ctx: FrameContext): FrameScratch {
  return { pos: new Float64Array(3 * ctx.count), vel: new Float64Array(3 * ctx.count), fs: newFrameState() };
}

/** Frame state at t, or null if the ephemeris does not cover t. */
export function frameAt(ctx: FrameContext, spec: FrameSpec, t: number, s = scratch(ctx)): FrameState | null {
  if (!ctx.evaluate(t, s.pos, s.vel)) return null;
  return computeFrame(spec, { count: ctx.count, pos: s.pos, vel: s.vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole, sunward: ctx.sunward }, s.fs);
}

/**
 * Path of body `body` over [ta, tb] with n+1 evenly spaced samples, each
 * transformed with the frame at its own time. Samples the ephemeris cannot
 * evaluate are dropped (so the caller may pass an unclipped window), and the
 * path is split there (`runs`) so a gap is never bridged by a straight chord.
 *
 * With `fill` (an inertial frame centered on the body's parent), missing
 * samples are instead filled by a two-body Kepler orbit from the nearest
 * evaluated sample: display only, so an outer planet's orbit stays a closed
 * ellipse while the ephemeris covers only part of its period.
 */
export function bodyPath(ctx: FrameContext, spec: FrameSpec, body: number, ta: number, tb: number, n: number, fill = false): FramePath {
  const s = scratch(ctx);
  const q = [0, 0, 0];
  const ok = new Array<boolean>(n + 1).fill(false);
  const pts = new Float64Array(3 * (n + 1));
  // Relative state (body - center, ICRF) of each evaluated sample, and the frame axes of one of them.
  const rel = fill && spec.kind === 'inertial' ? new Float64Array(6 * (n + 1)) : null;
  let axes: Float64Array | null = null;
  let filled = 0;
  for (let i = 0; i <= n; i++) {
    const t = ta + ((tb - ta) * i) / n;
    if (!ctx.evaluate(t, s.pos, s.vel)) continue;
    computeFrame(spec, { count: ctx.count, pos: s.pos, vel: s.vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole, sunward: ctx.sunward }, s.fs);
    toFrame(s.fs, s.pos, 3 * body, q, 0);
    pts[3 * i] = q[0];
    pts[3 * i + 1] = q[1];
    pts[3 * i + 2] = q[2];
    ok[i] = true;
    if (rel && spec.kind === 'inertial') {
      const c = spec.center;
      for (let k = 0; k < 3; k++) {
        rel[6 * i + k] = s.pos[3 * body + k] - s.pos[3 * c + k];
        rel[6 * i + 3 + k] = s.vel[3 * body + k] - s.vel[3 * c + k];
      }
      if (!axes) axes = Float64Array.from(s.fs.axes);
    }
  }
  if (rel && axes && spec.kind === 'inertial') {
    const mu = ctx.gm[spec.center] + ctx.gm[body];
    const r = [0, 0, 0];
    const evaluated = ok.slice();
    for (let i = 0; i <= n; i++) {
      if (ok[i]) continue;
      // Nearest evaluated sample.
      let j = -1;
      for (let d = 1; j < 0 && d <= n; d++) {
        if (i - d >= 0 && evaluated[i - d]) j = i - d;
        else if (i + d <= n && evaluated[i + d]) j = i + d;
      }
      if (j < 0) break;
      const dt = ((tb - ta) * (i - j)) / n;
      if (!keplerPosition(mu, rel, 6 * j, dt, r)) continue;
      for (let k = 0; k < 3; k++) pts[3 * i + k] = axes[3 * k] * r[0] + axes[3 * k + 1] * r[1] + axes[3 * k + 2] * r[2];
      ok[i] = true;
      filled++;
    }
  }
  const out: number[] = [];
  const ts: number[] = [];
  const runs: number[] = [];
  for (let i = 0; i <= n; i++) {
    if (!ok[i]) continue;
    if (i === 0 || !ok[i - 1]) runs.push(ts.length);
    out.push(pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]);
    ts.push(ta + ((tb - ta) * i) / n);
  }
  return { points: Float64Array.from(out), times: Float64Array.from(ts), runs, filled };
}

/**
 * Position after dt on the bound two-body orbit through state s[o..o+6)
 * (relative position, m; velocity, m/s), about gravitational parameter mu.
 * False if the orbit is not bound. Display only (not the mission physics).
 */
export function keplerPosition(mu: number, s: ArrayLike<number>, o: number, dt: number, out: number[]): boolean {
  const x = s[o], y = s[o + 1], z = s[o + 2];
  const vx = s[o + 3], vy = s[o + 4], vz = s[o + 5];
  const r0 = Math.hypot(x, y, z);
  const v2 = vx * vx + vy * vy + vz * vz;
  const inv = 2 / r0 - v2 / mu;
  if (!(r0 > 0) || !(inv > 0) || !(mu > 0)) return false;
  const a = 1 / inv;
  const nMean = Math.sqrt(mu / (a * a * a));
  const sig = (x * vx + y * vy + z * vz) / Math.sqrt(mu * a); // e sin E0
  const ec = 1 - r0 / a; // e cos E0
  // Only the phase matters for the position: wrap to one period.
  let m = (nMean * dt) % (2 * Math.PI);
  if (m < 0) m += 2 * Math.PI;
  // Solve m = dE + sig (1 - cos dE) - ec sin dE for dE.
  let dE = m;
  for (let it = 0; it < 50; it++) {
    const f = dE + sig * (1 - Math.cos(dE)) - ec * Math.sin(dE) - m;
    const fp = 1 + sig * Math.sin(dE) - ec * Math.cos(dE);
    const step = f / fp;
    dE -= step;
    if (Math.abs(step) < 1e-13) break;
  }
  const f = 1 - (a / r0) * (1 - Math.cos(dE));
  const g = m / nMean - (dE - Math.sin(dE)) / nMean;
  out[0] = f * x + g * vx;
  out[1] = f * y + g * vy;
  out[2] = f * z + g * vz;
  return true;
}

/** anchorSegments for each contiguous run of a path, so gaps stay gaps. */
export function anchorRuns(p: FramePath, unit: number, glow?: Float32Array): AnchoredSegment[] {
  const runs = p.runs ?? [0];
  const n = p.times.length;
  const out: AnchoredSegment[] = [];
  for (let k = 0; k < runs.length; k++) {
    const end = k + 1 < runs.length ? runs[k + 1] : n;
    out.push(...anchorSegments(p.points.subarray(3 * runs[k], 3 * end), unit, 256, glow?.subarray(3 * runs[k], 3 * end)));
  }
  return out;
}

/** Largest turn between consecutive chords that refinePath leaves alone, radians (about 6 degrees). */
export const PATH_MAX_TURN = 0.1;

/**
 * Smooth a body path by bisection: wherever the line turns by more than
 * `maxTurn` at a vertex, the two intervals beside it get a midpoint sample,
 * pass after pass, until the line is smooth or holds `maxSamples` points. A
 * frame centered on another body adds that body's motion to the path (Uranus
 * seen from Earth makes one loop a year, 84 loops an orbit), which an even
 * sampling over the orbit cuts into corners; refinement puts the points where
 * the line bends. Rendering only: samples are fresh ephemeris evaluations.
 */
export function refinePath(ctx: FrameContext, spec: FrameSpec, body: number, path: FramePath, maxSamples: number, maxTurn = PATH_MAX_TURN): FramePath {
  const s = scratch(ctx);
  const q = [0, 0, 0];
  const cosMax = Math.cos(maxTurn);
  let pts = Array.from(path.points);
  let ts = Array.from(path.times);
  for (let pass = 0; pass < 12 && ts.length < maxSamples; pass++) {
    const m = ts.length;
    const mark = new Uint8Array(m);
    let any = false;
    for (let i = 1; i < m - 1; i++) {
      const ax = pts[3 * i] - pts[3 * i - 3], ay = pts[3 * i + 1] - pts[3 * i - 2], az = pts[3 * i + 2] - pts[3 * i - 1];
      const bx = pts[3 * i + 3] - pts[3 * i], by = pts[3 * i + 4] - pts[3 * i + 1], bz = pts[3 * i + 5] - pts[3 * i + 2];
      const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
      if (la === 0 || lb === 0) continue;
      if ((ax * bx + ay * by + az * bz) / (la * lb) < cosMax) {
        mark[i - 1] = 1;
        mark[i] = 1;
        any = true;
      }
    }
    if (!any) break;
    const np: number[] = [];
    const nt: number[] = [];
    let budget = maxSamples - m;
    for (let i = 0; i < m; i++) {
      np.push(pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]);
      nt.push(ts[i]);
      if (i === m - 1 || !mark[i] || budget <= 0) continue;
      const t = 0.5 * (ts[i] + ts[i + 1]);
      if (t <= ts[i] || t >= ts[i + 1] || !ctx.evaluate(t, s.pos, s.vel)) continue;
      computeFrame(spec, { count: ctx.count, pos: s.pos, vel: s.vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole, sunward: ctx.sunward }, s.fs);
      toFrame(s.fs, s.pos, 3 * body, q, 0);
      np.push(q[0], q[1], q[2]);
      nt.push(t);
      budget--;
    }
    if (nt.length === m) break;
    pts = np;
    ts = nt;
  }
  return { points: Float64Array.from(pts), times: Float64Array.from(ts) };
}

/** refinePath on each contiguous run of a path (bodyPath's `runs`), keeping the split between runs. */
export function refineRuns(ctx: FrameContext, spec: FrameSpec, body: number, path: FramePath, maxSamples: number, maxTurn = PATH_MAX_TURN): FramePath {
  const runs = path.runs ?? [0];
  const n = path.times.length;
  const pts: number[] = [];
  const ts: number[] = [];
  const out: number[] = [];
  for (let k = 0; k < runs.length; k++) {
    const a = runs[k];
    const b = k + 1 < runs.length ? runs[k + 1] : n;
    // Each run gets a share of the sample budget in proportion to its length.
    const share = Math.max(b - a, Math.floor((maxSamples * (b - a)) / Math.max(1, n)));
    const r = refinePath(ctx, spec, body, { points: path.points.subarray(3 * a, 3 * b), times: path.times.subarray(a, b) }, share, maxTurn);
    out.push(ts.length);
    for (const v of r.points) pts.push(v);
    for (const v of r.times) ts.push(v);
  }
  return { points: Float64Array.from(pts), times: Float64Array.from(ts), runs: out, filled: path.filled };
}

/** Work done in slices: `step` works until `performance.now()` passes the deadline and gives the result once all is done (null until then). */
export interface SlicedJob<T> {
  step(deadline: number): T | null;
}

/** Every trajectory sample in the frame (samples outside ephemeris coverage are dropped). */
export function trajectoryPath(ctx: FrameContext, spec: FrameSpec, tr: Trajectory): FramePath {
  return trajectoryPathJob(ctx, spec, tr).step(Infinity)!;
}

/**
 * trajectoryPath in slices: a parking orbit flown for years has millions of samples, each needing the ephemeris, which
 * in one go block the page for seconds. The same operations on the samples in the same order, so the same path.
 * `head`, `tail`: the points of the first and of the last samples, when they are there already.
 */
export function trajectoryPathJob(ctx: FrameContext, spec: FrameSpec, tr: Trajectory, head?: FramePath, tail?: FramePath): SlicedJob<FramePath> {
  const frame = frameEvaluator(ctx, spec);
  const to = tr.n - (tail?.times.length ?? 0);
  const pts = new Float64Array(3 * tr.n);
  const ts = new Float64Array(tr.n);
  let m = head?.times.length ?? 0;
  let i = m;
  if (head) {
    pts.set(head.points);
    ts.set(head.times);
  }
  return {
    step(deadline) {
      while (i < to) {
        for (const end = Math.min(to, i + SLICE_SAMPLES); i < end; i++) {
          const o = i * SAMPLE_STRIDE;
          const t = tr.data[o];
          const fs = frame(t);
          if (!fs) continue;
          toFrame(fs, tr.data, o + 1, pts, 3 * m);
          ts[m] = t;
          m++;
        }
        if (i < to && performance.now() >= deadline) return null;
      }
      if (tail) {
        pts.set(tail.points, 3 * m);
        ts.set(tail.times, m);
        m += tail.times.length;
        tail = undefined;
      }
      if (m === tr.n) return { points: pts, times: ts };
      return { points: pts.slice(0, 3 * m), times: ts.slice(0, m) };
    },
  };
}
/** Samples between looks at the clock in a sliced job. */
export const SLICE_SAMPLES = 256;

/** pathArc in the parts that are drawn: a burn may be under way where the line goes over to another flight. */
export function pathArcs(path: FramePath, ta: number, tb: number): Float64Array[] {
  const out: Float64Array[] = [], { times } = path;
  let from = ta;
  const add = (a: number, b: number) => { const x = pathArc(path, a, b); if (x) out.push(x); };
  for (const g of path.gaps ?? []) if (times[g + 1] > from && times[g] < tb) {
    add(from, Math.min(tb, times[g]));
    from = times[g + 1];
  }
  add(from, tb);
  return out;
}

/**
 * The stretch of a drawn path between two times (a burn's ignition and cutoff): its ends interpolated along the
 * drawn line, with the path's own samples in between. Never a neighboring sample outside [ta, tb]: in a coast those
 * are days away (issue #198). Clipped to the path; null when nothing of [ta, tb] is on it.
 */
export function pathArc(path: FramePath, ta: number, tb: number): Float64Array | null {
  const { times, points } = path;
  const n = times.length;
  if (n < 2) return null;
  const a = Math.max(ta, times[0]);
  const b = Math.min(tb, times[n - 1]);
  if (!(b > a)) return null;
  // First sample after `a`, and the first at or after `b`. Samples within a rounding of an end (absolute times
  // resolve about 1e-7 s) are that end.
  const EPS = 1e-6;
  let lo = 0;
  while (lo < n && times[lo] <= a + EPS) lo++;
  let hi = lo;
  while (hi < n && times[hi] < b - EPS) hi++;
  const out = new Float64Array(3 * (hi - lo + 2));
  const at = (t: number, o: number) => {
    // The interval ending at j: the first sample at or after t.
    let j = 1, h = n - 1;
    while (j < h) {
      const m = (j + h) >> 1;
      if (times[m] < t) j = m + 1;
      else h = m;
    }
    const f = (t - times[j - 1]) / (times[j] - times[j - 1]);
    for (let k = 0; k < 3; k++) out[o + k] = points[3 * j - 3 + k] * (1 - f) + points[3 * j + k] * f;
  };
  at(a, 0);
  out.set(points.subarray(3 * lo, 3 * hi), 3);
  at(b, out.length - 3);
  return out;
}

/** A sphere around a set of points (the middle of their box), frame coordinates, m. */
export interface Bound {
  readonly center: Float64Array;
  readonly radius: number;
}

export function boundOf(points: Float64Array): Bound {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], points[i]);
    hi[i % 3] = Math.max(hi[i % 3], points[i]);
  }
  return { center: Float64Array.from(lo, (v, k) => (v + hi[k]) / 2), radius: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 };
}

/**
 * Whether something of this size is at least `minPx` long on screen from `cam` (`pxPerRadian`: the view's scale).
 * A thick line has round caps, so a shorter one is drawn as a dot of the line's width, not as a line.
 */
export function longEnough(b: Bound, cam: ArrayLike<number>, pxPerRadian: number, minPx: number): boolean {
  const d = Math.hypot(b.center[0] - cam[0], b.center[1] - cam[1], b.center[2] - cam[2]) - b.radius;
  return d <= 0 || (2 * b.radius * pxPerRadian) / d >= minPx;
}

export interface AnchoredSegment {
  /** Float64 anchor in frame coordinates, m. */
  readonly anchor: Float64Array;
  /** Vertices relative to the anchor, in render units (km), float32. */
  readonly verts: Float32Array;
  /** The glow's 3 numbers per vertex (orbit-glow.ts), when the line has one. */
  readonly glow?: Float32Array;
  /** It starts at the vertex after the last one of the segment before, not at that one: the line has a gap there (FramePath.gaps). */
  readonly apart?: boolean;
}

/**
 * Split a polyline into segments of at most `maxVerts` vertices, each stored
 * relative to its own first point. Float32 error is then relative to the
 * segment's extent, not to the distance from the frame origin. Consecutive
 * segments share an endpoint so the line is unbroken.
 */
export function anchorSegments(points: Float64Array, unit: number, maxVerts = 256, glow?: Float32Array): AnchoredSegment[] {
  const n = points.length / 3;
  const out: AnchoredSegment[] = [];
  if (n < 2) return out;
  for (let start = 0; start < n - 1; start += maxVerts - 1) {
    const end = Math.min(n, start + maxVerts);
    const anchor = Float64Array.from(points.subarray(3 * start, 3 * start + 3));
    const verts = new Float32Array(3 * (end - start));
    for (let i = start; i < end; i++) {
      for (let k = 0; k < 3; k++) verts[3 * (i - start) + k] = (points[3 * i + k] - anchor[k]) / unit;
    }
    out.push(glow ? { anchor, verts, glow: glow.slice(3 * start, 3 * end) } : { anchor, verts });
  }
  return out;
}

/** The bound of a burn's error draws, 2√3 σ (core/src/mission/dispersion.rs DRAW_BOUND). */
export const CONE_DRAW_BOUND = 2 * Math.sqrt(3);
/**
 * The cone fill's brightness falloff (issue #179 follow-up): the GPU fades the fill per pixel as
 * CONE_FILL_PEAK * exp(-CONE_FILL_FALLOFF * t * t), t being 0 on the centre flight and 1 on the bound (scene.ts
 * ConeFills), so the edge keeps CONE_FILL_PEAK * exp(-CONE_FILL_FALLOFF): faint but hard.
 */
export const CONE_FILL_PEAK = 0.3;
export const CONE_FILL_FALLOFF = 1.1;
/**
 * Most matched time slices in a cone's fill (CLAUDE.md, cap display data): enough that the strips between
 * slices stay short along a curving or spiralling flight (so no chord cuts across a bend), while the geometry stays
 * bounded at about CONE_FILL_RINGS * 17 vertices and CONE_FILL_RINGS * 56 triangles per cone.
 */
export const CONE_FILL_RINGS = 300;

/** An anchored triangle mesh (positions relative to `anchor`, in render units). */
export interface AnchoredMesh {
  anchor: Float64Array;
  verts: Float32Array;
  index: Uint32Array;
}

/** A cone fill piece: an anchored mesh with, per vertex, its place `t` from the centre flight (0) to the bound (1). */
export interface ConeMesh extends AnchoredMesh {
  t: Float32Array;
}

/**
 * The sample flights at matched times (issue #179): `rings` times at most, from the reference flight's own (the
 * centre's, else the first sample's) inside the span every flight covers, each flight interpolated linearly in
 * its dense output. Per ring, the samples' points then the centre's (3 numbers each; the centre is the samples'
 * centroid without `center`), every sample first scaled toward the centre by `scale`. Null with fewer than two
 * usable samples or no common span.
 */
export function coneRings(paths: readonly FramePath[], opts: { center?: FramePath | null; scale?: number; rings?: number } = {}): { times: Float64Array; points: Float64Array; perRing: number } | null {
  const ps = paths.filter((p) => p.times.length >= 2);
  const center = opts.center && opts.center.times.length >= 2 ? opts.center : null;
  if (ps.length < 2) return null;
  const scale = opts.scale ?? 1, maxRings = opts.rings ?? 250;
  let t0 = -Infinity, t1 = Infinity;
  for (const p of center ? [...ps, center] : ps) { t0 = Math.max(t0, p.times[0]); t1 = Math.min(t1, p.times[p.times.length - 1]); }
  if (!(t1 > t0)) return null;
  const ref = center ?? ps[0];
  const inside: number[] = [];
  for (let i = 0; i < ref.times.length; i++) if (ref.times[i] >= t0 && ref.times[i] <= t1) inside.push(ref.times[i]);
  if (inside.length < 2) return null;
  const n = Math.min(maxRings, inside.length), m = ps.length, k1 = m + 1;
  const times = new Float64Array(n);
  for (let i = 0; i < n; i++) times[i] = inside[i === n - 1 ? inside.length - 1 : Math.floor((i * (inside.length - 1)) / (n - 1))];
  const points = new Float64Array(3 * k1 * n);
  const ks = new Array<number>(m).fill(0);
  let kc = 0;
  for (let i = 0; i < n; i++) {
    const o = 3 * k1 * i, oc = o + 3 * m;
    for (let j = 0; j < m; j++) ks[j] = interpAt(ps[j], times[i], ks[j], points, o + 3 * j);
    if (center) kc = interpAt(center, times[i], kc, points, oc);
    else for (let j = 0; j < m; j++) for (let c = 0; c < 3; c++) points[oc + c] += points[o + 3 * j + c] / m;
    if (scale !== 1) for (let j = 0; j < m; j++) for (let c = 0; c < 3; c++) points[o + 3 * j + c] = points[oc + c] + (points[o + 3 * j + c] - points[oc + c]) * scale;
  }
  return { times, points, perRing: k1 };
}

function interpAt(p: FramePath, t: number, k: number, out: Float64Array, o: number): number {
  const ts = p.times;
  while (k < ts.length - 2 && ts[k + 1] < t) k++;
  const span = ts[k + 1] - ts[k];
  const f = span > 0 ? Math.min(1, Math.max(0, (t - ts[k]) / span)) : 0;
  for (let c = 0; c < 3; c++) out[o + c] = p.points[3 * k + c] + (p.points[3 * (k + 1) + c] - p.points[3 * k + c]) * f;
  return k;
}

/** The cone fill in world coordinates (coneFillGeometry): points (3 numbers each), their t, and triangles. */
export interface ConeFillGeometry {
  points: Float64Array;
  t: Float32Array;
  index: Uint32Array;
  /** Vertices per slice: the samples' cross-section points, the centre, the samples at the slice's time. */
  perRing: number;
  rings: number;
  /** The slices' times. */
  times: Float64Array;
  /** Sample flights (vertices 0..samples - 1 of each slice; the centre follows). */
  samples: number;
  /** Per slice and sample: whether the fill reaches it there, by a cross-section point or a same-time chord. */
  present: Uint8Array;
  /** The first slice where any sample stops being coherent (`rings`: never): the whole fill ends before it. */
  coherent: number;
  /** Per sample: the slice where it stops being coherent (`rings`: never). */
  diverged: Int32Array;
}

/**
 * A same-time chord from the centre to a sample is drawn when at most this many times the sample's distance from
 * the centre flight (coneFillGeometry): longer, the sample is mostly ahead or behind along the track, and the chord
 * would cut across the curve.
 */
const ACROSS_RATIO = 2;
/**
 * A sample stays coherent with the cone (coneFillGeometry) while its distance from the centre flight does not
 * suddenly reach CONE_DIVERGE_JUMP times the cone's reach (any sample's largest distance) from before the last 1% of
 * its duration; more, by the cube of the time since the burn, while the cone is young. A cone fanning out from its
 * burn grows steadily, however wide it gets or however its path bends (a translunar injection's error spreads to
 * hundreds of thousands of km), and a cone in orbit breathes in and out within its earlier reach. Samples kept close
 * until a flyby and then thrown onto different orbits leave it suddenly, far beyond. Pairing stays local anyway: the
 * match only searches MATCH_LOOKAHEAD slices ahead, and the triangle guard drops any long edge.
 */
export const CONE_DIVERGE_JUMP = 4;
/** A fill triangle whose longest edge exceeds this many times its slice's local scale is dropped (no-bleed guard). */
const CONE_TRIANGLE_GUARD = 4;
/** Segments of the centre flight searched ahead of the last match (coneFillGeometry). */
const MATCH_LOOKAHEAD = 32;

/**
 * The filled envelope of a set of sampled flights (the uncertainty cone, issues #174 and #179), with a gradient
 * coordinate t per vertex: 0 on the centre flight, 1 on the samples. A tube of cross-sections along the centre
 * flight, so it never bridges across a bend, a fold or the loops of a spiral, and its outer boundary is the
 * outermost sample lines:
 * - each sample point at a slice (coneRings) is matched to the nearest point of the centre flight, searched
 *   forward from its previous match (continuous, never jumping to another loop; a sample run past the centre
 *   flight's end stays unmatched), so a sample far ahead or behind along the track pairs with the centre beside it;
 * - at each centre slice, each sample's cross-section point: where along that sample's flight its match passes
 *   the slice (interpolated), or none where it doesn't;
 * - per sample, a strip from the centre out to its cross-section points, joined between consecutive slices;
 * - per slice, the triangles from the centre to each edge of the error box (corners differing in one sign bit of
 *   sample_draws), filling between the strips where the flight runs toward the camera;
 * - the same strips and triangles from the samples at the slice's own time, where those lie across the track
 *   (ACROSS_RATIO): they fill a sample swung far out sideways, whose nearest centre point stops advancing, and
 *   the cone's ends, where the tube's cross-sections are incomplete.
 * Drawn max-blended (scene.ts), a pixel takes its smallest t: the strip reaching farthest out that way, so the fade
 * runs smoothly from the centre flight to the outermost sample.
 */
export function coneFillGeometry(paths: readonly FramePath[], opts: { center?: FramePath | null; rings?: number; box?: boolean } = {}): ConeFillGeometry | null {
  const r = coneRings(paths, opts);
  if (!r) return null;
  const { points: P, perRing: k, times } = r, n = times.length;
  const m = k - 1;
  const edges: [number, number][] = [];
  for (let a = 0; a < m; a++) for (let b = a + 1; b < m; b++) if (m !== 8 || opts.box === false || [1, 2, 4].includes(a ^ b)) edges.push([a, b]);
  const C = (i: number, c: number) => P[3 * (k * i + m) + c];
  // Nearest point of centre segment g (slices g, g + 1) to the point at `o`: its parameter, squared distance, and
  // the parameter before clamping to the segment.
  const near = (g: number, o: number): [number, number, number] => {
    let dd = 0, ds = 0;
    for (let c = 0; c < 3; c++) { const d = C(g + 1, c) - C(g, c); dd += d * d; ds += d * (P[o + c] - C(g, c)); }
    const raw = dd > 0 ? ds / dd : 0;
    const f = Math.min(1, Math.max(0, raw));
    let e = 0;
    for (let c = 0; c < 3; c++) { const x = C(g, c) + (C(g + 1, c) - C(g, c)) * f - P[o + c]; e += x * x; }
    return [f, e, raw];
  };
  // The centre flight's step from each slice to the next.
  const step = new Float64Array(n);
  for (let i = 0; i < n - 1; i++) step[i] = Math.hypot(C(i + 1, 0) - C(i, 0), C(i + 1, 1) - C(i, 1), C(i + 1, 2) - C(i, 2));
  // The first slice where the cone stops being coherent (n: never), and per slice the samples' largest distance from
  // the centre flight (the local scale for the triangle guard).
  let coherent = n;
  const diverged = new Int32Array(m).fill(n);
  const reach = new Float64Array(n);
  // Per slice: the samples' cross-section points (0..m - 1), the centre (m), the samples at the slice's time.
  const K = 2 * m + 1;
  const points = new Float64Array(3 * K * n);
  const t = new Float32Array(K * n);
  // Whether sample j has a cross-section point at slice i; whether its same-time point lies across the track.
  const has = new Uint8Array(m * n);
  const across = new Uint8Array(m * n);
  for (let i = 0; i < n; i++) {
    points.set(P.subarray(3 * (k * i + m), 3 * (k * i + m) + 3), 3 * (K * i + m));
    points.set(P.subarray(3 * k * i, 3 * (k * i + m)), 3 * (K * i + m + 1));
  }
  // Per sample: the match (a slice parameter u = segment + fraction) of each of its points (NaN past the centre's end)
  // and its distance from the centre flight there.
  const U = Array.from({ length: m }, () => new Float64Array(n));
  const dist = Array.from({ length: m }, () => new Float64Array(n));
  for (let j = 0; j < m; j++) {
    const u = U[j];
    let g = 0, past = false;
    for (let i = 0; i < n; i++) {
      const o = 3 * (k * i + j);
      if (past || n < 2) { u[i] = past ? NaN : 0; continue; }
      let [bf, be, br] = near(g, o);
      for (let h = g + 1; h < Math.min(n - 1, g + 1 + MATCH_LOOKAHEAD); h++) {
        const [hf, he, hr] = near(h, o);
        if (he < be) { be = he; bf = hf; br = hr; g = h; }
      }
      // Ahead of the centre's last point by more than a rounding error: past its end. The first such point keeps
      // its parameter beyond the end, so the slices before it still get the sample's cross-section points.
      if (g === n - 2 && br > 1 + 1e-9) { past = true; u[i] = n - 2 + br; continue; }
      dist[j][i] = Math.sqrt(be);
      u[i] = Math.max(i > 0 && !Number.isNaN(u[i - 1]) ? u[i - 1] : 0, g + bf);
    }
  }
  // The cone's reach up to each slice: the samples' largest distance from the centre flight so far.
  const peak = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let p = i > 0 ? peak[i - 1] : 0;
    for (let j = 0; j < m; j++) if (!Number.isNaN(U[j][i])) p = Math.max(p, dist[j][i]);
    peak[i] = p;
  }
  // Per slice: the last slice at least 1% of the cone's duration earlier (-1: none). Slices crowd where the flight is
  // fast, as at a flyby, so the window is measured in time.
  const span = times[n - 1] - times[0], back = new Int32Array(n);
  for (let i = 0, w = -1; i < n; i++) {
    while (w + 1 < n && times[w + 1] <= times[i] - 0.01 * span) w++;
    back[i] = w;
  }
  for (let j = 0; j < m; j++) {
    const u = U[j];
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(u[i])) continue;
      const d = dist[j][i], w = back[i];
      // Coherent while it does not suddenly reach CONE_DIVERGE_JUMP
      // times the cone's reach before the last 1% of its duration. An error growing from the burn as fast as the
      // cube of the time since then is allowed for (generously: in orbit it swings as it grows), and the cone's first 5% is skipped, so a young cone still
      // opening up never counts.
      const grow = w > 0 ? (times[i] - times[0]) / (times[w] - times[0]) : Infinity;
      const fast = times[i] - times[0] >= 0.05 * span && w > 0 && d > CONE_DIVERGE_JUMP * peak[w] * grow ** 3;
      if (fast) {
        // Diverged: the error box is no longer bounded by its corners, so the whole fill ends here (and before the
        // slice the sample was last matched beside); only the lines go on.
        diverged[j] = i;
        coherent = Math.min(coherent, i, i > 0 && !Number.isNaN(u[i - 1]) ? Math.floor(u[i - 1]) : 0);
        for (let r = i; r < n; r++) u[r] = NaN;
        break;
      }
      reach[i] = Math.max(reach[i], d);
      // The same-time chord from the centre to the sample runs across the track (not along the curve) when it is
      // little longer than the sample's distance from the centre flight.
      const o = 3 * (k * i + j);
      const chord = Math.hypot(P[o] - C(i, 0), P[o + 1] - C(i, 1), P[o + 2] - C(i, 2));
      across[m * i + j] = chord <= ACROSS_RATIO * d + 1e-9 * chord ? 1 : 0;
    }
  }
  for (let j = 0; j < m; j++) {
    const u = U[j];
    // Cross-section points: for each centre slice s, where u passes s.
    let i = 0;
    for (let sl = 0; sl < n; sl++) {
      while (i < n - 1 && !Number.isNaN(u[i + 1]) && u[i + 1] < sl) i++;
      const v = 3 * (K * sl + j);
      if (Number.isNaN(u[i]) || u[i] > sl + 1e-9) continue;
      let f: number;
      if (Math.abs(u[i] - sl) <= 1e-9) f = 0;
      else if (i < n - 1 && !Number.isNaN(u[i + 1]) && u[i + 1] >= sl) f = (sl - u[i]) / (u[i + 1] - u[i]);
      else continue;
      const o0 = 3 * (k * i + j), o1 = 3 * (k * Math.min(n - 1, i + 1) + j);
      for (let c = 0; c < 3; c++) points[v + c] = P[o0 + c] + (P[o1 + c] - P[o0 + c]) * f;
      has[m * sl + j] = 1;
    }
  }
  for (let v = 0; v < K * n; v++) t[v] = v % K === m ? 0 : 1;
  const index: number[] = [];
  const present = new Uint8Array(m * n);
  const D = (u: number, v: number) => Math.hypot(points[3 * u] - points[3 * v], points[3 * u + 1] - points[3 * v + 1], points[3 * u + 2] - points[3 * v + 2]);
  // Push a triangle unless one of its edges is far longer than its slice's local scale (never bridging).
  const push = (i: number, a: number, b: number, c: number) => {
    const scale = CONE_TRIANGLE_GUARD * (Math.max(reach[i], reach[Math.min(n - 1, i + 1)]) + step[i]);
    if (Math.max(D(a, b), D(b, c), D(c, a)) > scale) return;
    index.push(a, b, c);
  };
  // The fill runs up to the first divergence (coherent), then stops: past it the corners no longer bound the spread
  // honestly, so the lines alone show it.
  for (let i = 0; i < coherent; i++) {
    const c0 = K * i + m;
    for (let j = 0; j < m; j++) present[m * i + j] = has[m * i + j] | across[m * i + j];
    // The tube (cross-section points) and, where they run across the track, the same-time chords (offset m + 1).
    for (const [off, ok] of [[0, has], [m + 1, across]] as const) {
      if (i < coherent - 1) {
        for (let j = 0; j < m; j++) {
          if (!ok[m * i + j] || !ok[m * (i + 1) + j]) continue;
          const s0 = K * i + off + j, s1 = s0 + K;
          push(i, c0, s0, s1);
          push(i, c0, s1, c0 + K);
        }
      }
      for (const [a, b] of edges) if (ok[m * i + a] && ok[m * i + b]) push(i, c0, K * i + off + a, K * i + off + b);
    }
  }
  return { points, t, index: Uint32Array.from(index), perRing: K, rings: n, times, samples: m, present, coherent, diverged };
}

/** The cone fill (coneFillGeometry) in pieces of at most `ringsPerPiece` slices, anchored at their first centre. */
export function coneFill(paths: readonly FramePath[], unit: number, opts: { center?: FramePath | null; rings?: number; ringsPerPiece?: number; box?: boolean } = {}): ConeMesh[] {
  const g = coneFillGeometry(paths, opts);
  if (!g) return [];
  const { points, perRing: k, rings: n } = g;
  const per = Math.max(2, opts.ringsPerPiece ?? 128);
  const m = g.samples;
  const out: ConeMesh[] = [];
  // Triangles by slice: each joins slices i and i + 1 at most; a piece takes those of its slices but the last's cross-sections.
  const bySlice: number[][] = Array.from({ length: n }, () => []);
  for (let f = 0; f < g.index.length; f += 3) bySlice[Math.floor(Math.min(g.index[f], g.index[f + 1], g.index[f + 2]) / k)].push(f);
  for (let start = 0; start < n - 1; start += per - 1) {
    const end = Math.min(n, start + per);
    const v0 = k * start, nv = k * (end - start);
    const anchor = Float64Array.from(points.subarray(3 * (v0 + m), 3 * (v0 + m) + 3));
    const verts = new Float32Array(3 * nv);
    for (let q = 0; q < verts.length; q++) verts[q] = (points[3 * v0 + q] - anchor[q % 3]) / unit;
    const index: number[] = [];
    for (let i = start; i < end; i++) {
      for (const f of bySlice[i]) {
        const tri = [g.index[f], g.index[f + 1], g.index[f + 2]];
        if (i === end - 1 && end < n) continue; // the next piece draws its first slice
        if (tri.some((v) => v >= k * end)) continue;
        index.push(...tri.map((v) => v - v0));
      }
    }
    out.push({ anchor, verts, index: Uint32Array.from(index), t: g.t.slice(v0, v0 + nv) });
  }
  return out;
}

/**
 * How far `p` lies outside the fill as drawn (coneFillGeometry's triangles; only those of slices `near` = [first,
 * last] if given) seen along `view`, as a share of `width` (0: inside). For tests.
 */
export function coneFillExcess(g: ConeFillGeometry, p: ArrayLike<number>, view: readonly number[], width: number, near?: [number, number]): number {
  const { pr } = viewAxes(view);
  const q = pr(p);
  let best = Infinity;
  const V = (v: number) => pr(g.points, 3 * v);
  for (let f = 0; f < g.index.length; f += 3) {
    if (near) {
      const sl = Math.floor(Math.min(g.index[f], g.index[f + 1], g.index[f + 2]) / g.perRing);
      if (sl < near[0] || sl > near[1]) continue;
    }
    const a = V(g.index[f]), b = V(g.index[f + 1]), c = V(g.index[f + 2]);
    const r = best * width;
    if (q[0] < Math.min(a[0], b[0], c[0]) - r || q[0] > Math.max(a[0], b[0], c[0]) + r) continue;
    if (q[1] < Math.min(a[1], b[1], c[1]) - r || q[1] > Math.max(a[1], b[1], c[1]) + r) continue;
    const d = triDist(q, a, b, c);
    if (d === 0) return 0;
    best = Math.min(best, width > 0 ? d / width : Infinity);
  }
  return best;
}

function triDist(q: [number, number], a: [number, number], b: [number, number], c: [number, number]): number {
  const cr = (u: [number, number], v: [number, number]) => (v[0] - u[0]) * (q[1] - u[1]) - (v[1] - u[1]) * (q[0] - u[0]);
  const d1 = cr(a, b), d2 = cr(b, c), d3 = cr(c, a);
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (area !== 0 && ((d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0))) return 0;
  return Math.min(segDist(q, a, b), segDist(q, b, c), segDist(q, c, a));
}

/** Orthonormal axes of the plane seen along `view` (a unit vector), and the projection onto them. */
function viewAxes(view: readonly number[]) {
  const e = Math.abs(view[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d0 = e[0] * view[0] + e[1] * view[1] + e[2] * view[2];
  const u0 = [e[0] - d0 * view[0], e[1] - d0 * view[1], e[2] - d0 * view[2]];
  const un = Math.hypot(u0[0], u0[1], u0[2]);
  const u = u0.map((x) => x / un);
  const v = [view[1] * u[2] - view[2] * u[1], view[2] * u[0] - view[0] * u[2], view[0] * u[1] - view[1] * u[0]];
  const pr = (x: ArrayLike<number>, o = 0): [number, number] => [x[o] * u[0] + x[o + 1] * u[1] + x[o + 2] * u[2], x[o] * v[0] + x[o + 1] * v[1] + x[o + 2] * v[2]];
  return { pr };
}

/**
 * How far `p` lies outside the cone at ring time `t` seen along `view` (a unit vector): its distance outside
 * the convex hull of the ring's projected points (the nearest ring to t), as a share of that hull's diameter
 * (0: inside). For tests (issue #179's containment).
 */
export function coneExcess(rings: NonNullable<ReturnType<typeof coneRings>>, t: number, p: ArrayLike<number>, view: readonly number[]): number | null {
  const n = rings.times.length, k = rings.perRing;
  if (t < rings.times[0] || t > rings.times[n - 1]) return null;
  let i = 0, best = Infinity;
  for (let j = 0; j < n; j++) { const d = Math.abs(rings.times[j] - t); if (d < best) { best = d; i = j; } }
  // Axes of the view plane.
  const e = Math.abs(view[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d0 = e[0] * view[0] + e[1] * view[1] + e[2] * view[2];
  const u0 = [e[0] - d0 * view[0], e[1] - d0 * view[1], e[2] - d0 * view[2]];
  const un = Math.hypot(u0[0], u0[1], u0[2]);
  const u = u0.map((x) => x / un);
  const v = [view[1] * u[2] - view[2] * u[1], view[2] * u[0] - view[0] * u[2], view[0] * u[1] - view[1] * u[0]];
  const pr = (x: ArrayLike<number>, o = 0): [number, number] => [x[o] * u[0] + x[o + 1] * u[1] + x[o + 2] * u[2], x[o] * v[0] + x[o + 1] * v[1] + x[o + 2] * v[2]];
  const pts: [number, number][] = [];
  for (let j = 0; j < k; j++) pts.push(pr(rings.points, 3 * (k * i + j)));
  const hull = hull2(pts);
  let diam = 0;
  for (const a of pts) for (const b of pts) diam = Math.max(diam, Math.hypot(a[0] - b[0], a[1] - b[1]));
  const q = pr(p);
  let out = 0;
  if (hull.length >= 3) {
    let inside = true;
    for (let j = 0; j < hull.length; j++) {
      const a = hull[j], b = hull[(j + 1) % hull.length];
      if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) < 0) { inside = false; break; }
    }
    if (inside) return 0;
  }
  out = Infinity;
  for (let j = 0; j < hull.length; j++) out = Math.min(out, segDist(q, hull[j], hull[(j + 1) % hull.length]));
  return diam > 0 ? out / diam : out > 0 ? Infinity : 0;
}

function segDist(q: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const f = l > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(q[0] - a[0] - f * dx, q[1] - a[1] - f * dy);
}

/** Convex hull, counter-clockwise (monotone chain). */
function hull2(p: [number, number][]): [number, number][] {
  const s = [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (s.length < 3) return s;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [], hi: [number, number][] = [];
  for (const x of s) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], x) <= 0) lo.pop(); lo.push(x); }
  for (const x of s.reverse()) { while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], x) <= 0) hi.pop(); hi.push(x); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}
