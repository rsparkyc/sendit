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
  /** The glow's 3 numbers per vertex (orbit-glow.ts), when the line has one. */
  readonly glow?: Float32Array;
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
 * Most matched time slices in a cone's fill (CLAUDE.md, cap display data). Each slice pair's pyramids overlap the
 * next pair's on screen, so the fill's overdraw grows with the slice count: at 250 a close view of a long burn's
 * cone took seconds per frame in software GL (PR #185's CI timeout). The corner flight lines keep full detail.
 */
export const CONE_FILL_RINGS = 120;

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

/**
 * The filled envelope of a set of sampled flights (the uncertainty cone, issues #174 and #179), seen from any
 * direction, with a gradient coordinate per vertex. Between consecutive rings (coneRings), the faces of the convex
 * hull of the two rings' sample points (found by brute force: a triple is a face when every other point lies on
 * one side of its plane), each also joined to the ring pair's mid centre point M by its three side triangles: the
 * pyramids from M over the hull's faces tile the hull (M lies inside it), so in any view the fill covers every
 * sample flight and everything between them at matched times, through a flyby's fold too. The samples carry t = 1,
 * M carries t = 0; drawn max-blended (scene.ts), a pixel takes the smallest t over it, which runs continuously
 * from the centre flight out to the bound. Pieces of at most `ringsPerPiece` rings, each anchored at its first
 * centre, share their end ring.
 */
export function coneFill(paths: readonly FramePath[], unit: number, opts: { center?: FramePath | null; rings?: number; ringsPerPiece?: number } = {}): ConeMesh[] {
  const r = coneRings(paths, opts);
  if (!r) return [];
  const { points, perRing: k } = r, n = r.times.length;
  const per = Math.max(2, opts.ringsPerPiece ?? 128);
  const c = k - 1;
  const out: ConeMesh[] = [];
  const idx: number[] = [];
  for (let j = 0; j < 2 * k; j++) if (j !== c && j !== k + c) idx.push(j);
  const faces: number[] = [];
  for (let start = 0; start < n - 1; start += per - 1) {
    const end = Math.min(n, start + per);
    const rings = end - start, mids = rings - 1;
    const anchor = Float64Array.from(points.subarray(3 * (k * start + c), 3 * (k * start + c) + 3));
    const nv = k * rings + mids;
    const verts = new Float32Array(3 * nv);
    const t = new Float32Array(nv);
    for (let q = 0; q < 3 * k * rings; q++) verts[q] = (points[3 * k * start + q] - anchor[q % 3]) / unit;
    for (let v = 0; v < k * rings; v++) t[v] = v % k === c ? 0 : 1;
    const index: number[] = [];
    for (let i = start; i < end - 1; i++) {
      const m = k * rings + (i - start);
      const c0 = 3 * (k * i + c), c1 = 3 * (k * (i + 1) + c);
      for (let q = 0; q < 3; q++) verts[3 * m + q] = ((points[c0 + q] + points[c1 + q]) / 2 - anchor[q]) / unit;
      faces.length = 0;
      hullFaces(points, 3 * k * i, idx, k * (i - start), faces);
      for (let f = 0; f < faces.length; f += 3) {
        const a = faces[f], b = faces[f + 1], d = faces[f + 2];
        index.push(a, b, d, m, a, b, m, b, d, m, d, a);
      }
    }
    out.push({ anchor, verts, index: Uint32Array.from(index), t });
  }
  return out;
}

/** Faces of the convex hull of the points `idx` (indices of 3-number points from `o` in `pts`), offset by `base`. */
function hullFaces(pts: Float64Array, o: number, idx: readonly number[], base: number, out: number[]): void {
  const m = idx.length;
  const P = new Float64Array(3 * m);
  for (let i = 0; i < m; i++) for (let c = 0; c < 3; c++) P[3 * i + c] = pts[o + 3 * idx[i] + c];
  let size = 0;
  for (let i = 1; i < m; i++) size = Math.max(size, Math.hypot(P[3 * i] - P[0], P[3 * i + 1] - P[1], P[3 * i + 2] - P[2]));
  if (!(size > 0)) return;
  const before = out.length;
  for (let a = 0; a < m; a++) {
    const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2];
    for (let b = a + 1; b < m; b++) {
      const ux = P[3 * b] - ax, uy = P[3 * b + 1] - ay, uz = P[3 * b + 2] - az;
      for (let c = b + 1; c < m; c++) {
        const vx = P[3 * c] - ax, vy = P[3 * c + 1] - ay, vz = P[3 * c + 2] - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nn = Math.hypot(nx, ny, nz);
        if (nn <= 1e-12 * size * size) continue;
        const eps = 1e-9 * nn * size;
        let pos = false, neg = false;
        for (let d = 0; d < m && !(pos && neg); d++) {
          const s = nx * (P[3 * d] - ax) + ny * (P[3 * d + 1] - ay) + nz * (P[3 * d + 2] - az);
          if (s > eps) pos = true;
          else if (s < -eps) neg = true;
        }
        if (!(pos && neg)) out.push(base + idx[a], base + idx[b], base + idx[c]);
        // Flat (coplanar) point sets make every triple a face: the first ones (a fan from point 0) cover them.
        if (out.length - before > 3 * 200) return;
      }
    }
  }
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
