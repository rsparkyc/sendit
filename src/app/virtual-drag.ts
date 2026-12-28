/**
 * Dragging a virtual orbit's handles (virtual-map.ts), pure: where each is, and the orbit that puts it under the
 * pointer. A handle moves along one curve in space only (the line of apsides, the orbit, a circle); it goes to the point
 * of that curve drawn nearest the pointer. Seen end-on, a curve has next to no length on the screen to move along: the
 * handle is then pulled, as a burn's handle is, at a steady rate.
 *
 * Every drag starts from the orbit at the grab, never from the last step, so nothing adds up and going back undoes it.
 */
import type { V3 } from './orbit-elements';
import { atTime, equatorial, setEnd, tilt, turnNode, turnPeriapsis, wrap360, type Motion, type VirtualOrbit } from './virtual-orbit';

export interface Pt { x: number; y: number }

/** The camera, from the body's center in ICRF axes: its place, right, up and forward (unit), px per unit of slope, and the px its axis goes through. */
export interface View { cam: V3; right: V3; up: V3; fwd: V3; f: number; cx: number; cy: number }

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
const lin = (a: number, x: V3, b: number, y: V3): V3 => [a * x[0] + b * y[0], a * x[1] + b * y[1], a * x[2] + b * y[2]];
const DEG = Math.PI / 180;

/** `pos`, `target` (what the camera looks at) and `body` in the plotting frame, whose axes are the rows of `axes` (ICRF); frame z is up on the screen (scene.ts). */
export function viewOf(pos: ArrayLike<number>, target: ArrayLike<number>, body: ArrayLike<number>, axes: ArrayLike<number>, lens: { f: number; cx: number; cy: number }): View {
  const icrf = (q: V3): V3 => [0, 1, 2].map((k) => axes[k] * q[0] + axes[3 + k] * q[1] + axes[6 + k] * q[2]) as V3;
  const fwd = unit([target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]]);
  const right = unit(cross(fwd, [0, 0, 1]));
  return { cam: icrf([pos[0] - body[0], pos[1] - body[1], pos[2] - body[2]]), right: icrf(right), up: icrf(cross(right, fwd)), fwd: icrf(fwd), ...lens };
}

/** Where a point is drawn, px; null: behind the camera. */
export function project(v: View, p: V3): Pt | null {
  const r: V3 = [p[0] - v.cam[0], p[1] - v.cam[1], p[2] - v.cam[2]], d = dot(r, v.fwd);
  return d > 0 ? { x: v.cx + (v.f * dot(r, v.right)) / d, y: v.cy - (v.f * dot(r, v.up)) / d } : null;
}
const pxPerM = (v: View, p: V3) => v.f / Math.max(1, dot([p[0] - v.cam[0], p[1] - v.cam[1], p[2] - v.cam[2]], v.fwd));

export type Role = 'pe' | 'ap' | 'turn' | 'node' | 'tilt' | 'craft';
/** How far outside the periapsis the handle that turns it stands, px. */
const TURN_OUT = 34;

/** A handle's own place in space. */
export function anchor(role: Role, m: Motion, t: number, v: View): V3 {
  const { rp, ra, argPeDeg } = m.orbit;
  switch (role) {
    case 'pe': return lin(rp, m.peri, 0, m.side);
    case 'ap': return lin(-ra, m.peri, 0, m.side);
    case 'turn': return lin(rp + TURN_OUT / pxPerM(v, lin(rp, m.peri, 0, m.side)), m.peri, 0, m.side);
    case 'node': return m.point(-argPeDeg * DEG);
    case 'tilt': return m.point((90 - argPeDeg) * DEG);
    case 'craft': return m.at(t).slice(0, 3) as V3;
  }
}

/** Below this share of its full length on the screen, a stretch counts as seen end-on. */
const END_ON = 0.3;
/** The drag settles on a circle, on the equator and over the poles within this many px (not with fine control). */
const SNAP = 5;

/** A handle being dragged. */
export interface Grab {
  readonly role: Role;
  /** The orbit at the grab, its craft given at the time cursor. */
  readonly m: Motion;
  readonly limits: { min: number; max: number };
  /** Where the handle's curve is at 0..: distance (m) for an end, else an angle (rad); at the grab and now. */
  readonly s0: number;
  s: number;
  readonly curve: (s: number) => V3;
  readonly range: readonly [number, number];
  /** Seen end-on: how much `s` changes per px, along which way on the screen, from where. */
  readonly pull: { dir: Pt; per: number; at: Pt } | null;
  /** The last place it was dragged to. */
  last: Pt;
}

/** Start dragging. `m`: the orbit with its craft given at t (virtual-orbit.ts atTime); null: the handle is behind the camera. */
export function grab(role: Role, m: Motion, t: number, v: View, limits: { min: number; max: number }): Grab | null {
  const from = anchor(role, m, t, v), at = project(v, from);
  if (!at) return null;
  const r = Math.hypot(from[0], from[1], from[2]);
  let s0 = 0, curve: (s: number) => V3, range: [number, number] = [-Infinity, Infinity];
  if (role === 'pe' || role === 'ap') {
    const k = role === 'pe' ? 1 : -1;
    s0 = r;
    range = [limits.min, limits.max];
    curve = (s) => lin(k * s, m.peri, 0, m.side);
  } else if (role === 'turn') curve = (s) => lin(r * Math.cos(s), m.peri, r * Math.sin(s), m.side);
  else if (role === 'craft') { s0 = m.nu(t); curve = (s) => m.point(s); }
  else if (role === 'tilt') { s0 = m.orbit.incDeg * DEG; range = [0, Math.PI]; curve = (s) => lin(r * Math.cos(s), m.flat, r * Math.sin(s), m.pole); }
  // In the equator the line it will tilt about moves along the orbit, which stays.
  else if (equatorial(m.orbit)) { const k = m.orbit.incDeg < 90 ? 1 : -1; curve = (s) => m.point(k * s - m.orbit.argPeDeg * DEG); }
  else curve = (s) => lin(r * Math.cos(s), m.node, r * Math.sin(s), m.flat);
  const g: Grab = { role, m, limits, s0, s: s0, curve, range, pull: null, last: at };
  if (role !== 'pe' && role !== 'ap' && role !== 'tilt') return g;
  // How the handle moves on the screen, against how it would seen square on.
  const h = role === 'tilt' ? 1e-4 : 1e-4 * r, q = project(v, curve(s0 + h)), full = pxPerM(v, from) * (role === 'tilt' ? r : 1);
  const d = q ? { x: (q.x - at.x) / h, y: (q.y - at.y) / h } : { x: 0, y: 0 }, l = Math.hypot(d.x, d.y);
  if (l >= END_ON * full) return g;
  // With no direction left to speak of: a distance grows upward, and so does a tilt.
  const dir = l > 0.02 * full ? { x: d.x / l, y: d.y / l } : { x: 0, y: -1 };
  return { ...g, pull: { dir, per: 1 / (END_ON * full), at } };
}

/** The distance along the line of apsides that is drawn nearest a point on the screen. */
function along(g: Grab, v: View, to: Pt): number {
  const c = g.curve(1), o = v.cam; // (unit direction)
  const a = project(v, g.curve(g.s)), b = project(v, g.curve(g.s * 1.001));
  if (!a || !b) return g.s;
  const l = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(l > 0)) return g.s;
  const ux = (b.x - a.x) / l, uy = (b.y - a.y) / l;
  // Along that direction u the point s is drawn at (n0 + s n1) / (d0 + s d1).
  const n0 = v.f * (-ux * dot(o, v.right) + uy * dot(o, v.up)), n1 = v.f * (ux * dot(c, v.right) - uy * dot(c, v.up));
  const d0 = -dot(o, v.fwd), d1 = dot(c, v.fwd);
  const w = ux * (to.x - v.cx) + uy * (to.y - v.cy);
  const s = (w * d0 - n0) / (n1 - w * d1);
  if (s > 0 && d0 + s * d1 > 0) return s;
  // The pointer is short of the center, or past where the line vanishes in the distance: as far as it goes.
  return w > ux * (a.x - v.cx) + uy * (a.y - v.cy) ? Infinity : -Infinity;
}

/**
 * The place on the handle's curve drawn nearest a point, looked for along the curve from where the handle is, no
 * farther than `reach` px: where two stretches are drawn over each other (an orbit seen edge-on) it stays on its own,
 * and of two places as near it takes the one nearer the grab.
 */
function nearest(g: Grab, v: View, to: Pt, reach: number): number {
  const [lo, hi] = g.range;
  const cost = (s: number): number => { const p = project(v, g.curve(s)); return p ? Math.hypot(p.x - to.x, p.y - to.y) + 0.5 * Math.abs(s - g.s0) : Infinity; };
  const here = project(v, g.curve(g.s)), near = project(v, g.curve(g.s + 1e-5));
  const step = Math.min(DEG, here && near ? 4e-5 / Math.max(1e-12, Math.hypot(near.x - here.x, near.y - here.y)) : DEG);
  // Every dip along the way, then the deepest: samples alone can't tell two places as near apart.
  const walk = [{ s: g.s, c: cost(g.s) }];
  for (const k of [step, -step]) {
    let prev = here, arc = 0;
    for (let i = 1; i <= 720 && Math.abs(i * k) <= Math.PI && arc <= reach; i++) {
      const s = Math.max(lo, Math.min(hi, g.s + i * k)), p = project(v, g.curve(s));
      if (!p) break;
      if (prev) arc += Math.hypot(p.x - prev.x, p.y - prev.y);
      prev = p;
      walk[k > 0 ? 'push' : 'unshift']({ s, c: cost(s) });
      if (s === lo || s === hi) break;
    }
  }
  let best = g.s, least = Infinity;
  walk.forEach((w, i) => {
    if (w.c > (walk[i - 1]?.c ?? Infinity) || w.c > (walk[i + 1]?.c ?? Infinity)) return;
    let a = walk[i - 1]?.s ?? w.s, b = walk[i + 1]?.s ?? w.s;
    for (let n = 0; n < 40; n++) {
      const x = a + (b - a) / 3, y = b - (b - a) / 3;
      if (cost(x) <= cost(y)) b = y;
      else a = x;
    }
    const mid = (a + b) / 2, c = cost(mid), at = c <= w.c ? mid : w.s;
    if (Math.min(c, w.c) < least) { least = Math.min(c, w.c); best = at; }
  });
  return best;
}

export interface Dragged {
  orbit: VirtualOrbit;
  /** The end being held has passed the other: it is that one now. */
  flipped: boolean;
}

/** The orbit with the handle dragged to a point on the screen, at time t. `fine`: it settles on nothing. */
export function dragTo(g: Grab, v: View, to: Pt, t: number, fine = false): Dragged {
  const [lo, hi] = g.range;
  const line = g.role === 'pe' || g.role === 'ap';
  const reach = 48 + 2 * Math.hypot(to.x - g.last.x, to.y - g.last.y);
  g.last = to;
  let s = g.pull ? g.s0 + g.pull.per * ((to.x - g.pull.at.x) * g.pull.dir.x + (to.y - g.pull.at.y) * g.pull.dir.y) : line ? along(g, v, to) : nearest(g, v, to, reach);
  s = Math.max(lo, Math.min(hi, s));
  const o = g.m.orbit;
  const stops = fine ? [] : line ? [g.role === 'pe' ? o.ra : o.rp] : g.role === 'tilt' ? [0, Math.PI / 2, Math.PI] : [];
  for (const x of stops) {
    const p = g.curve(x), px = pxPerM(v, p) * (line ? 1 : Math.hypot(p[0], p[1], p[2]));
    if (Math.abs(s - x) * px * (g.pull ? END_ON : 1) < SNAP) s = x;
  }
  g.s = s;
  const d = (s - g.s0) / DEG;
  switch (g.role) {
    case 'pe': return setEnd(o, 1, s);
    case 'ap': return setEnd(o, -1, s);
    case 'turn': return { orbit: turnPeriapsis(o, d), flipped: false };
    case 'node': return { orbit: turnNode(o, d), flipped: false };
    case 'tilt': return { orbit: tilt(o, s === g.s0 ? o.incDeg : s / DEG), flipped: false };
    case 'craft': return { orbit: { ...atTime(g.m, t), nuDeg: wrap360(s / DEG) }, flipped: false };
  }
}

/** The weight of the handle that is held: nothing moves it. */
export const HELD = 1e9;

/** Something on the map handles keep off: a round spot, px. */
export interface Spot extends Pt { r: number }

/**
 * Handles pushed apart until all are `sep` px from each other and off the `spots`: of two, the one with more weight
 * moves less. Worked out from their own places every time, so the same view gives the same picture.
 */
export function spreadOut(at: readonly Pt[], weight: readonly number[], sep: number, spots: readonly Spot[] = []): Pt[] {
  const p = at.map((q) => ({ ...q }));
  const apart = (dx: number, dy: number, k: number): [number, number, number] => {
    const d = Math.hypot(dx, dy);
    // On the same spot: each its own way out.
    return d > 1e-3 ? [dx / d, dy / d, d] : [Math.cos(2.4 * k - 1), Math.sin(2.4 * k - 1), 0];
  };
  for (let it = 0; it < 80; it++) {
    let moved = false;
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) {
      const [ux, uy, d] = apart(p[j].x - p[i].x, p[j].y - p[i].y, j);
      if (d >= sep - 0.01) continue;
      const k = weight[i] / (weight[i] + weight[j]), by = sep - d;
      p[i].x -= ux * by * (1 - k); p[i].y -= uy * by * (1 - k);
      p[j].x += ux * by * k; p[j].y += uy * by * k;
      moved = true;
    }
    for (let i = 0; i < p.length; i++) for (const s of spots) {
      if (weight[i] >= HELD) break;
      const [ux, uy, d] = apart(p[i].x - s.x, p[i].y - s.y, i);
      if (d >= s.r - 0.01) continue;
      p[i].x += ux * (s.r - d); p[i].y += uy * (s.r - d);
      moved = true;
    }
    if (!moved) break;
  }
  return p;
}
