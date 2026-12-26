/**
 * The virtual orbit (#265) as it goes in the frame in view. Its craft's path is made by the rule every line on the map is
 * (frames.ts): each place at its own time, turned with the frame as it is then. So over a turning ground a geostationary
 * orbit is a point and a Molniya two loops, where the ellipse of this instant, turned as a whole, is neither. Pure.
 */
import { computeFrame, newFrameState, toFrame, type FrameSpec } from './frames';
import type { V3 } from './orbit-elements';
import { repeats } from './over-ground';
import type { FrameContext } from './paths';
import { sunBodies } from './sun-frame';
import type { Motion } from './virtual-orbit';

const TAU = 2 * Math.PI, DEG = Math.PI / 180;

export interface Tracer {
  /** Where a place `p` about the body (ICRF) is in the frame at time t; null: no ephemeris for then. */
  at(t: number, p: ArrayLike<number>): V3 | null;
  /** How fast the frame turns about `pole` at t, rad/s. */
  turning(t: number, pole: ArrayLike<number>): number;
}

/** States of some bodies at t, 3 each in the order asked for; false: not known. */
type Some = (t: number, which: readonly number[], pos: Float64Array, vel: Float64Array) => boolean;

/** Only the bodies a frame is made from, and the orbit's, are asked for: a path has hundreds of times. */
export function tracer(ctx: FrameContext, spec: FrameSpec, body: number, some: Some): Tracer {
  const n = ctx.count, all = Array.from({ length: n }, (_, i) => i);
  // (Turning about the body itself, with its ground or not at all, nothing else matters, not even where it is.)
  const which = spec.kind === 'barycentric' ? all
    : [...new Set([
      ...(spec.kind === 'rotating' ? [spec.center, spec.secondary] : spec.kind === 'sunward' ? sunBodies(spec.center) : spec.center === body ? [] : [spec.center]),
      ...(spec.center === body ? [] : [body]),
    ])];
  const pos = new Float64Array(3 * n), vel = new Float64Array(3 * n), p = new Float64Array(3 * which.length), v = new Float64Array(3 * which.length);
  const fs = newFrameState(), x = [0, 0, 0], q: V3 = [0, 0, 0];
  const frame = (t: number): boolean => {
    if (which.length) {
      if (!some(t, which, p, v)) return false;
      which.forEach((b, i) => { for (let k = 0; k < 3; k++) { pos[3 * b + k] = p[3 * i + k]; vel[3 * b + k] = v[3 * i + k]; } });
    }
    computeFrame(spec, { count: n, pos, vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole, sunward: ctx.sunward }, fs);
    return true;
  };
  return {
    at(t, r) {
      if (!frame(t)) return null;
      for (let k = 0; k < 3; k++) x[k] = pos[3 * body + k] + r[k];
      toFrame(fs, x, 0, q, 0);
      return [q[0], q[1], q[2]];
    },
    turning: (t, pole) => (frame(t) ? fs.omega[0] * pole[0] + fs.omega[1] * pole[1] + fs.omega[2] * pole[2] : 0),
  };
}

/** What the path is like next to the ellipse of this instant (the ring). */
export interface Shape {
  /**
   * ring: they are the same, to the eye. path: the frame turns about the body, the path is what holds true. trail: the
   * body itself moves in the frame, and the path leaves the ring behind.
   */
  kind: 'ring' | 'path' | 'trail';
  /** How much of it is shown, as an eccentric anomaly from the craft on. */
  span: number;
  /** It comes back to where it started, and all of it is as true as its start. */
  closed: boolean;
  /** Turns of the frame in a revolution. */
  turns: number;
}

/** Apart by less than this part of its size, over a revolution (2°), path and ring are drawn as one. */
const SAME = 0.035;
/** An orbit that does not repeat is shown for this many of its revolutions, or of the frame's turns if those are quicker; one whose body moves, for so many. */
const NEXT = 3, TRAIL = 2;

export function shapeOf(m: Motion, t: number, tr: Tracer): Shape {
  const from = m.E(t), none: Shape = { kind: 'ring', span: 0, closed: false, turns: 0 }, o0 = tr.at(t, [0, 0, 0]);
  if (!o0) return none;
  let off = 0, moved = 0;
  for (let k = 1; k <= 16; k++) {
    const E = from + (TAU * k) / 16, s = m.when(E), p = m.onward(E), a = tr.at(s, p), b = tr.at(t, p), o = tr.at(s, [0, 0, 0]);
    if (!a || !b || !o) break; // (as far as is known)
    off = Math.max(off, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    moved = Math.max(moved, Math.hypot(o[0] - o0[0], o[1] - o0[1], o[2] - o0[2]));
  }
  const w = tr.turning(t, m.pole), turns = (Math.abs(w) * m.period) / TAU;
  if (off < SAME * m.orbit.ra) return none;
  if (moved > SAME * m.orbit.ra) return { kind: 'trail', span: TRAIL * TAU, closed: false, turns };
  const r = repeats(m, w);
  return { kind: 'path', span: r ? r.revs * TAU : (NEXT * TAU) / Math.max(1, turns), closed: !!r, turns };
}

/** Longest straight piece, as an angle of the orbit's or of the frame's turning. */
const PIECE = 1.5 * DEG;
/** Of a dash and its gap, the dash. */
const DASH = 0.6;

/**
 * The path from the craft on in dashes, as pairs of points: `parts` lists of them, one after the other along it, for a
 * line that fades. The dashes are `count` to a revolution and counted from the periapsis, so they stay where they are
 * while the craft goes along them. What the ephemeris does not reach is left out.
 */
export function traceDashes(m: Motion, t: number, s: Shape, tr: Tracer, count: number, parts: number): V3[][] {
  const out: V3[][] = Array.from({ length: parts }, () => []), from = m.E(t), to = from + s.span, step = TAU / count, on = step * DASH;
  const pieces = Math.max(1, Math.ceil((on * Math.max(1, s.turns)) / PIECE)), at = (E: number) => tr.at(m.when(E), m.onward(E));
  for (let k = Math.floor(from / step); k * step < to; k++) {
    const a = Math.max(from, k * step), b = Math.min(to, k * step + on);
    if (b <= a) continue;
    const list = out[Math.min(parts - 1, Math.floor((parts * (a - from)) / s.span))];
    let p = at(a);
    for (let j = 1; j <= pieces; j++) {
      const q = at(a + ((b - a) * j) / pieces);
      if (p && q) list.push(p, q);
      p = q;
    }
  }
  return out;
}

/** Roughly how long the path is for each revolution, m, and its point nearest a place of the frame. */
export function measure(m: Motion, t: number, s: Shape, tr: Tracer, cam: ArrayLike<number>): { rev: number; near: V3; least: number } | null {
  const n = Math.ceil((s.span / TAU) * 32 * Math.max(1, Math.min(8, s.turns))), from = m.E(t);
  let length = 0, least = Infinity, near: V3 | null = null, last: V3 | null = null;
  for (let k = 0; k <= n; k++) {
    const E = from + (s.span * k) / n, q = tr.at(m.when(E), m.onward(E));
    if (q) {
      const d = Math.hypot(q[0] - cam[0], q[1] - cam[1], q[2] - cam[2]);
      if (d < least) { least = d; near = q; }
      if (last) length += Math.hypot(q[0] - last[0], q[1] - last[1], q[2] - last[2]);
    }
    last = q;
  }
  return near && { rev: (length * TAU) / s.span, near, least };
}
