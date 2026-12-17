/**
 * Body paths and spacecraft trajectories in a plotting frame, as float64
 * point lists, and their split into locally-anchored float32 segments for the
 * GPU. Pure: takes an evaluator callback rather than the ephemeris itself.
 */
import { computeFrame, newFrameState, toFrame, type FrameSpec, type FrameState, type Orientation } from './frames';
import { SAMPLE_STRIDE, type Trajectory } from './trajectory';

/** Positions and velocities of all bodies at t; false if not available. */
export type Evaluator = (t: number, pos: Float64Array, vel: Float64Array) => boolean;

export interface FrameContext {
  readonly count: number;
  readonly gm: ArrayLike<number>;
  readonly evaluate: Evaluator;
  /** Body orientation, for surface-fixed frames. */
  readonly orient?: Orientation;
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
}

function scratch(ctx: FrameContext) {
  return { pos: new Float64Array(3 * ctx.count), vel: new Float64Array(3 * ctx.count), fs: newFrameState() };
}

/** Frame state at t, or null if the ephemeris does not cover t. */
export function frameAt(ctx: FrameContext, spec: FrameSpec, t: number, s = scratch(ctx)): FrameState | null {
  if (!ctx.evaluate(t, s.pos, s.vel)) return null;
  return computeFrame(spec, { count: ctx.count, pos: s.pos, vel: s.vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole }, s.fs);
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
    computeFrame(spec, { count: ctx.count, pos: s.pos, vel: s.vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole }, s.fs);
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
export function anchorRuns(p: FramePath, unit: number): AnchoredSegment[] {
  const runs = p.runs ?? [0];
  const n = p.times.length;
  const out: AnchoredSegment[] = [];
  for (let k = 0; k < runs.length; k++) {
    const end = k + 1 < runs.length ? runs[k + 1] : n;
    out.push(...anchorSegments(p.points.subarray(3 * runs[k], 3 * end), unit));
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
      computeFrame(spec, { count: ctx.count, pos: s.pos, vel: s.vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole }, s.fs);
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

/** Every trajectory sample in the frame (samples outside ephemeris coverage are dropped). */
export function trajectoryPath(ctx: FrameContext, spec: FrameSpec, tr: Trajectory): FramePath {
  const s = scratch(ctx);
  const pts = new Float64Array(3 * tr.n);
  const ts = new Float64Array(tr.n);
  let m = 0;
  for (let i = 0; i < tr.n; i++) {
    const o = i * SAMPLE_STRIDE;
    const t = tr.data[o];
    if (!ctx.evaluate(t, s.pos, s.vel)) continue;
    computeFrame(spec, { count: ctx.count, pos: s.pos, vel: s.vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole }, s.fs);
    toFrame(s.fs, tr.data, o + 1, pts, 3 * m);
    ts[m] = t;
    m++;
  }
  return { points: pts.slice(0, 3 * m), times: ts.slice(0, m) };
}

export interface AnchoredSegment {
  /** Float64 anchor in frame coordinates, m. */
  readonly anchor: Float64Array;
  /** Vertices relative to the anchor, in render units (km), float32. */
  readonly verts: Float32Array;
}

/**
 * Split a polyline into segments of at most `maxVerts` vertices, each stored
 * relative to its own first point. Float32 error is then relative to the
 * segment's extent, not to the distance from the frame origin. Consecutive
 * segments share an endpoint so the line is unbroken.
 */
export function anchorSegments(points: Float64Array, unit: number, maxVerts = 256): AnchoredSegment[] {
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
    out.push({ anchor, verts });
  }
  return out;
}

/**
 * The envelope band of a set of sampled flights (the uncertainty cone, issue #174): a triangle strip between
 * the two samples whose end points lie farthest apart. The second rail is the other sample interpolated
 * (linearly in its dense output) at the first one's times, so the band follows both paths smoothly. Rail pairs
 * are interleaved (left, right, ...) relative to each piece's anchor, in render units; pieces of at most
 * `maxPairs` pairs share their end pair. Empty with fewer than two usable paths.
 */
export function coneBand(paths: readonly FramePath[], unit: number, maxPairs = 256): AnchoredSegment[] {
  const ps = paths.filter((p) => p.times.length >= 2);
  if (ps.length < 2) return [];
  let bi = 0, bj = 1, best = -1;
  for (let i = 0; i < ps.length; i++) {
    const a = ps[i].points, ia = a.length - 3;
    for (let j = i + 1; j < ps.length; j++) {
      const b = ps[j].points, ib = b.length - 3;
      const d = Math.hypot(a[ia] - b[ib], a[ia + 1] - b[ib + 1], a[ia + 2] - b[ib + 2]);
      if (d > best) { best = d; bi = i; bj = j; }
    }
  }
  const A = ps[bi], B = ps[bj];
  const rails: number[] = [];
  let k = 0;
  const tb = B.times;
  for (let i = 0; i < A.times.length; i++) {
    const t = A.times[i];
    if (t < tb[0] || t > tb[tb.length - 1]) continue;
    while (k < tb.length - 2 && tb[k + 1] < t) k++;
    const span = tb[k + 1] - tb[k];
    const f = span > 0 ? (t - tb[k]) / span : 0;
    rails.push(A.points[3 * i], A.points[3 * i + 1], A.points[3 * i + 2]);
    for (let c = 0; c < 3; c++) rails.push(B.points[3 * k + c] + (B.points[3 * (k + 1) + c] - B.points[3 * k + c]) * f);
  }
  const n = rails.length / 6;
  const out: AnchoredSegment[] = [];
  for (let start = 0; start < n - 1; start += maxPairs - 1) {
    const end = Math.min(n, start + maxPairs);
    const anchor = Float64Array.from(rails.slice(6 * start, 6 * start + 3));
    const verts = new Float32Array(6 * (end - start));
    for (let i = 6 * start; i < 6 * end; i++) verts[i - 6 * start] = (rails[i] - anchor[i % 3]) / unit;
    out.push({ anchor, verts });
  }
  return out;
}
