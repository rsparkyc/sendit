/**
 * Burns relative to a body's turning surface (issue #214). Pure: no DOM; the propagations run in the Rust core
 * through the engine a caller hands in.
 *
 * WHAT A GROUND NODE IS. The plan format knows two burn frames: ICRF axes, and the orbital frame of a body that does not
 * turn. A node "over the ground" is an ordinary ICRF burn plus the player's choice of a body, kept beside the plan as
 * burn names are (AppState.nodeGround, `ground` in storage, `&g=` in a link). The choice only decides how the burn is
 * shown and edited; without it the plan opens as an inertial node and flies the same, bit for bit.
 *
 * ITS AXES (groundAxes): prograde along the velocity over the ground, v - v_body - omega x r; normal = r x prograde;
 * radial out = prograde x normal: gizmo.ts burnAxes with the ground velocity. They are taken where the craft would be
 * AT THE NODE'S TIME IF THIS BURN WERE NOT MADE (coastTo): the flight up to the burn, coasted on. So they depend on the
 * node's time and on what comes before it, and not on the burn itself: they hold still while its delta-v is edited,
 * and exist also when the burn brings the ground speed to zero.
 *
 * WHAT IS HELD. The ICRF vector, always: it is what flies. The prograde / normal / radial numbers are read off it with
 * the current axes. When the node's time or an earlier burn changes, the burn keeps its direction in space and its
 * numbers change, so what is shown is what flies.
 */
import type { CoreBurn, CoreEngine } from './core-engine';
import type { FrameSpec, Orientation } from './frames';
import { earliestIgnition } from './flight';
import { REPLAY_SAMPLE_STRIDE, simulationStartOffset, vehicleStages, type MissionPlan, type PlanFrame } from './mission-layer';
import { newton3, norm3 } from './newton';
import { remapNames } from './node-names';
import { G0, dvMagnitude, nodesOf, stageCutoffMass, updateNode, type Vec3 } from './nodes';
import { osculating, planeBasis, type OrbitState } from './orbit-elements';
import { BODIES, bodyIndex } from './physics';
import { hasSurfaceFrame } from './orientation';
import { toAbsBurn } from './transfer';

const S = REPLAY_SAMPLE_STRIDE;

/** Rows: the unit directions (ICRF) the prograde, normal and radial-out components act along. */
export type Axes = readonly [Vec3, Vec3, Vec3];

/** A flight as far as it is known: the plan it was flown for and its samples (REPLAY_SAMPLE_STRIDE numbers each). */
export interface KnownFlight {
  plan: MissionPlan;
  samples: Float64Array;
}

/** What the propagations and the turning ground come from. */
export interface GroundWorld {
  engine: CoreEngine;
  /** Make the ephemeris over [t0, t1] available to the engine; false when it is not there yet. */
  cover(t0: number, t1: number): boolean;
  /** A body's state [x y z vx vy vz] (ICRF) at t, or false. */
  body(i: number, t: number, out: Float64Array): boolean;
  orient: Orientation;
}

const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: readonly number[]): Vec3 => { const n = norm3(a); return [a[0] / n, a[1] / n, a[2] / n]; };

/** Below this speed over the ground (m/s) it has no direction worth the name: the axes are then east, north and up. */
export const HOVER = 1e-3;

/** Whether a node can be given relative to body `id`'s ground. */
export const canStandOn = (id: string): boolean => { const i = bodyIndex(id); return i >= 0 && hasSurfaceFrame(i); };

/** The frame a node is given in, as the Frame select offers it: a plan frame, or over a body's turning ground. */
export type NodeFrame = PlanFrame | { kind: 'ground'; body: string };

/**
 * The frame a node added by hand starts in: the one the player is looking in. A view with no node frame of its own (the
 * barycenter's, a two-body line's) gives the orbit about `dominant`, the body whose sphere of influence holds the craft
 * then. So does a turning surface seen from outside the body's sphere (`inside` false; also where it has none, as the
 * Sun): the speed over the ground means nothing there.
 */
export function newNodeFrame(view: FrameSpec, dominant: string, inside: (body: string) => boolean): NodeFrame {
  if (view.kind === 'inertial' || view.kind === 'sunward') return { kind: 'orbital', body: BODIES[view.center].id };
  if (view.kind === 'surface') {
    const body = BODIES[view.center].id;
    if (canStandOn(body) && inside(body)) return { kind: 'ground', body };
  }
  return { kind: 'orbital', body: dominant };
}

/** Velocity over the ground of a body turning at `omega` (rad/s, ICRF), for a state relative to its center. */
export function groundVelocity(r: readonly number[], v: readonly number[], omega: readonly number[]): Vec3 {
  const w = cross(omega, r);
  return [v[0] - w[0], v[1] - w[1], v[2] - w[2]];
}

/**
 * The axes over the ground for a state relative to the body (see the header). Standing still over it they are east,
 * north and up; going straight up or down, normal is the horizontal direction nearest north.
 */
export function groundAxes(r: readonly number[], v: readonly number[], omega: readonly number[]): Axes | null {
  const vg = groundVelocity(r, v, omega);
  const speed = norm3(vg);
  if (!(norm3(r) > 0) || !Number.isFinite(speed)) return null;
  const spin = norm3(omega) > 0 ? unit(omega) : [0, 0, 1];
  // East; at a pole, any horizontal direction.
  let east = cross(spin, unit(r));
  if (norm3(east) < 1e-9) east = cross([1, 0, 0], unit(r));
  const p = speed < HOVER ? unit(east) : unit(vg);
  let n = cross(unit(r), p);
  if (norm3(n) < 1e-9) n = cross(unit(r), unit(east));
  n = unit(n);
  return [p, n, cross(p, n)];
}

/** Components along the axes to an ICRF vector, and back. */
export const toIcrf = (a: Axes, c: readonly number[]): Vec3 => [0, 1, 2].map((k) => c[0] * a[0][k] + c[1] * a[1][k] + c[2] * a[2][k]) as Vec3;
export const fromIcrf = (a: Axes, x: readonly number[]): Vec3 => [dot(a[0], x), dot(a[1], x), dot(a[2], x)];

/** The choices kept beside a plan, fitted to it: '' where the burn is not an ICRF one, or the body has no known rotation. */
export function fitGround(ground: readonly unknown[] | null | undefined, burns: MissionPlan['burns']): readonly string[] {
  const src = Array.isArray(ground) ? ground : [];
  const out = burns.map((b, i) => (b.frame?.kind === 'inertial' && typeof src[i] === 'string' && canStandOn(src[i]) ? src[i] as string : ''));
  while (out.length && !out[out.length - 1]) out.pop();
  return out.length === src.length && out.every((x, i) => x === src[i]) ? src as readonly string[] : out;
}

/** The choices of a plan replaced wholesale by a planning aid: they follow their burns as names do (node-names.ts remapNames). */
export const remapGround = (ground: readonly string[], oldBurns: MissionPlan['burns'], newBurns: MissionPlan['burns']): readonly string[] => fitGround(remapNames(ground, oldBurns, newBurns), newBurns);

/** `g=` in a link: a JSON array of body ids by burn index ('' for none), or null when no burn has one. */
export function encodeGround(ground: readonly unknown[], burns: MissionPlan['burns']): string | null {
  const g = fitGround(ground, burns);
  return g.length ? JSON.stringify(g) : null;
}

/** Decode `g=`; anything unusable is no choice (the burn is then an ordinary inertial node). */
export function decodeGround(text: string | null, burns: MissionPlan['burns']): readonly string[] {
  if (!text) return [];
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? fitGround(v, burns) : [];
  } catch {
    return [];
  }
}

/** Whether the flight before burn i is the same in both plans. */
function sameBefore(a: MissionPlan, b: MissionPlan, i: number): boolean {
  if (a === b) return true;
  const end = i > 0 ? (b.burns[i - 1]?.start ?? 0) + (b.burns[i - 1]?.duration ?? 0) : -Infinity;
  const key = (p: MissionPlan) => JSON.stringify([p.epoch, p.start, p.spacecraft, p.lowerStages ?? null, p.rtol, p.model, p.data, p.burns.slice(0, i), (p.separations ?? []).filter((s) => s.time < end)]);
  return key(a) === key(b);
}

/** The last sample at or before `t` and at or after `from` (absolute s), as [state and mass, its time]; null when there is none. */
function sampleBefore(x: Float64Array, from: number, t: number): { y: Float64Array; t: number } | null {
  let lo = 0, hi = x.length / S;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (x[m * S] <= t) lo = m + 1;
    else hi = m;
  }
  const o = (lo - 1) * S;
  return lo > 0 && x[o] >= from ? { y: x.slice(o + 1, o + 8), t: x[o] } : null;
}

/** Cutoff of the burn before burn i, or the flight's start: mission time. */
const freeFrom = (plan: MissionPlan, i: number): number => (i > 0 ? plan.burns[i - 1].start + plan.burns[i - 1].duration : simulationStartOffset(plan.start));

/**
 * Where the craft is at node i's time if burn i is not made: [x y z vx vy vz m], ICRF. `flight` is the flight as known
 * now, of this plan or of one that is the same up to burn i. Null while no such flight is there, or it ends before.
 */
export function coastTo(w: GroundWorld, flight: KnownFlight | null, plan: MissionPlan, i: number): Float64Array | null {
  const node = nodesOf(plan)[i]?.node;
  if (!node || !flight || !sameBefore(flight.plan, plan, i)) return null;
  const t = plan.epoch + node.t;
  // The flight is a coast from the burn before to its own burn i (which may be another edit's, at another time).
  const own = flight.plan.burns[i]?.start ?? Infinity;
  const s = sampleBefore(flight.samples, plan.epoch + freeFrom(plan, i) - 1e-6, Math.min(t, plan.epoch + own));
  if (!s || !w.cover(s.t, t)) return null;
  if (s.t === t) return s.y;
  const r = w.engine.propagate(s.y, s.t, t, [], plan.rtol, 0, null);
  return r.error === null ? r.y : null;
}

/** State relative to body b, the ground's turning there (rad/s, ICRF) and the body's pole; null when unknown. */
function over(w: GroundWorld, b: number, y: ArrayLike<number>, t: number): { r: Vec3; v: Vec3; omega: Vec3; pole: Vec3 } | null {
  const s = new Float64Array(6), m = new Float64Array(9);
  const rate = w.orient(b, t, m);
  if (!Number.isFinite(rate) || !w.body(b, t, s)) return null;
  const pole: Vec3 = [m[2], m[5], m[8]];
  return { r: [y[0] - s[0], y[1] - s[1], y[2] - s[2]], v: [y[3] - s[3], y[4] - s[4], y[5] - s[5]], omega: [rate * pole[0], rate * pole[1], rate * pole[2]], pole };
}

/** Node i's axes over `body`'s ground (see the header); null while the flight to it is not known. */
export function nodeGroundAxes(w: GroundWorld, flight: KnownFlight | null, plan: MissionPlan, i: number, body: string): Axes | null {
  const y = coastTo(w, flight, plan, i);
  const o = y && over(w, bodyIndex(body), y, plan.epoch + nodesOf(plan)[i].node.t);
  return o && groundAxes(o.r, o.v, o.omega);
}

/** How the craft moves over a body's ground, and the orbit it is in. */
export interface OverGround {
  /** Speed over the ground, m/s. */
  speed: number;
  /** Distance from the body's center, m. */
  r: number;
  /** Osculating orbit about it, its inclination to the equator. */
  orbit: OrbitState;
  /** Where an equatorial circular orbit turns with the ground, m from the center. */
  synchronous: number;
}

export function overGround(w: GroundWorld, body: string, y: ArrayLike<number>, t: number): OverGround | null {
  const b = bodyIndex(body);
  const o = b >= 0 ? over(w, b, y, t) : null;
  if (!o) return null;
  return { speed: norm3(groundVelocity(o.r, o.v, o.omega)), r: norm3(o.r), orbit: osculating(BODIES[b].gm, [...o.r, ...o.v], planeBasis(o.pole)), synchronous: Math.cbrt(BODIES[b].gm / dot(o.omega, o.omega)) };
}

export type Stop =
  | { ok: true; /** The burn, ICRF, m/s. */ dv: Vec3; /** At its cutoff. */ after: OverGround }
  | { ok: false; reason: 'unknown' | 'stopped' | 'failed' }
  /** The stage that fires it can give `available` of the `needed` m/s. */
  | { ok: false; reason: 'propellant'; needed: number; available: number }
  /** A burn of `duration` s does not fit: `from` is the earliest it may ignite, `to` the latest it may cut off (mission time). */
  | { ok: false; reason: 'early' | 'late'; duration: number; from: number; to: number };

/** Speed over the ground left at cutoff that counts as stopped, m/s. */
export const STOPPED = 1e-3;

/**
 * The burn centered on node i that leaves the craft standing still over `body`'s ground at its cutoff. One fixed
 * direction in space and a duration (3 unknowns) for the 3 components of the ground velocity, by Newton's method on the
 * finite burn flown in the core. It starts from the flight as it is known (`flight`, the best estimate) and the burn as
 * commanded: neither the true flight nor any error to come is used. Another burn's worth of delta-v is not invented:
 * a burn that the stage cannot complete, or that does not fit between its neighbors, is refused with the reason.
 */
export function stopOverGround(w: GroundWorld, flight: KnownFlight | null, clock: { plan: MissionPlan; now: number | null }, i: number, body: string): Stop {
  const { plan } = clock;
  const y = coastTo(w, flight, plan, i);
  const t = nodesOf(plan)[i]?.node.t;
  const b = bodyIndex(body);
  const o = y && over(w, b, y, plan.epoch + t);
  if (!o) return { ok: false, reason: 'unknown' };
  const vg = groundVelocity(o.r, o.v, o.omega);
  if (norm3(vg) < STOPPED) return { ok: false, reason: 'stopped' };
  // (A change of delta-v alone does not move the node among the others.)
  const withDv = (x: Vec3) => updateNode(plan, i, { dv: x, frame: { kind: 'inertial' } }).plan;
  const first: Vec3 = [-vg[0], -vg[1], -vg[2]];
  // From when it is free to burn, and a state from which every trial can fly: well before ignition, or where the coast begins.
  const seps = (plan.separations ?? []).filter((s) => s.time <= t);
  const free = Math.max(freeFrom(plan, i), earliestIgnition(clock), seps.length ? seps[seps.length - 1].time : -Infinity);
  const long = withDv([1.3 * first[0], 1.3 * first[1], 1.3 * first[2]]).burns[i].duration;
  const x = flight!.samples;
  const from = plan.epoch + freeFrom(plan, i) - 1e-6;
  const last = Math.min(plan.epoch + t, plan.epoch + (flight!.plan.burns[i]?.start ?? Infinity));
  const near = sampleBefore(x, from, last);
  let s0 = sampleBefore(x, from, Math.min(last, plan.epoch + t - long));
  for (let k = 0; !s0 && k < x.length; k += S) if (x[k] >= from) s0 = { y: x.slice(k + 1, k + 8), t: x[k] };
  if (!s0 || !near || !w.cover(s0.t, plan.epoch + t + long)) return { ok: false, reason: 'unknown' };
  // A coast does not depend on the mass, the burn does: as it is just before it, past any separation.
  s0.y[6] = near.y[6];
  const { y: y0, t: t0 } = s0;
  const cutoff = (x: Vec3): { y: Float64Array; t: number } => {
    const burn = toAbsBurn(withDv(x), i, bodyIndex) as CoreBurn;
    // (A trial that would ignite before the state it starts from starts there: only a refusal can come of it.)
    const shift = Math.max(0, t0 - burn.tStart);
    const at = { ...burn, tStart: burn.tStart + shift };
    const r = w.engine.propagate(y0, t0, at.tStart + at.duration, [at], Math.min(plan.rtol, 1e-11), 0, null);
    if (r.error !== null) throw new Error(r.error);
    return { y: r.y, t: r.t };
  };
  const speedLeft = (x: Vec3): number[] => {
    const c = cutoff(x);
    const q = over(w, b, c.y, c.t);
    return q ? groundVelocity(q.r, q.v, q.omega) : [NaN, NaN, NaN];
  };
  const sol = newton3(speedLeft, first, STOPPED / 10, 20, 0.01, 2 * norm3(first));
  if (!sol || !(sol.miss < 10 * STOPPED)) return { ok: false, reason: 'failed' };
  const next = withDv(sol.x);
  const info = nodesOf(next)[i];
  if (info.short) {
    const e = vehicleStages(next)[info.stage].engines[info.burn.engine];
    return { ok: false, reason: 'propellant', needed: dvMagnitude(sol.x), available: e.isp * G0 * Math.log(info.m0 / stageCutoffMass(next, i)) };
  }
  const { start, duration } = info.burn;
  const upTo = Math.min(plan.duration, plan.burns[i + 1]?.start ?? Infinity, (plan.separations ?? []).find((s) => s.time > t)?.time ?? Infinity);
  if (start < free) return { ok: false, reason: 'early', duration, from: free, to: upTo };
  if (start + duration > upTo) return { ok: false, reason: 'late', duration, from: free, to: upTo };
  const c = cutoff(sol.x);
  return { ok: true, dv: sol.x, after: overGround(w, body, c.y, c.t)! };
}
