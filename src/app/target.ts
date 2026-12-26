/**
 * The target (#256): one body, or the virtual craft (#265), the player compares the orbit with, as in KSP.
 * Pure, display only: it is no part of the plan, the replay or a score.
 *
 * A target is described by `Target` (what it is, what it orbits) and, over
 * time, by `TrackedTarget`, so that another vessel can be one later.
 *
 * Orbits are compared about the body the target orbits: the Moon's about
 * Earth, Mars's about the Sun. That says something only while the craft
 * orbits that same body. In low Earth orbit the craft's path about the Sun is
 * Earth's with a wobble, so its period or inclination there would be numbers
 * without a meaning: every value that has none is a `None` with the reason,
 * never NaN.
 */
import { osculating, planeBasis } from './orbit-elements';
import { planeNormal, type PlanStart, type TrajectoryEvent } from './mission-layer';

export interface Target {
  readonly id: string;
  readonly name: string;
  /** The body it orbits; null: it orbits nothing (the Sun). */
  readonly center: { readonly id: string; readonly name: string; readonly gm: number } | null;
  /** Its own GM, m³/s² (a craft's: 0). */
  readonly gm: number;
  /** One of several ships evenly apart on a virtual orbit, from slot 1 of `ships`; or (`phasing`) the carrier on the orbit they are dropped off from. `dv`: from there into a slot, m/s; null: no such orbit is shown. */
  readonly slots?: { readonly ships: number; readonly slot: number; readonly phasing: boolean; readonly dv: number | null };
}

/** Position and velocity of bodies (by index) at t: bodies[j] at 3j, ICRF barycentric; false: not covered yet. */
export type BodyStates = (t: number, which: readonly number[], pos: Float64Array, vel: Float64Array) => boolean;

/**
 * A target that is somewhere at every time: all the app needs of one, whatever it is. A body is where the ephemeris has
 * it, the virtual craft where its orbit takes it (target-now.ts); a real vessel would be where its own flight does.
 */
export interface TrackedTarget extends Target {
  /** Its index among the bodies; null: a craft. That has no surface and no sphere, and the replay's events know nothing of it. */
  readonly body: number | null;
  /** Another one whenever it goes another way: what has been worked out for a target holds for its key. */
  readonly key: string;
  /** How long it takes to go round once, s; Infinity: it does not. */
  readonly period: number;
  /** The period of a craft with the state `rel` about the target's center at t, as its own is reckoned; without it, the period of the ellipse through that state. */
  periodOf?(rel: number[], t: number): number;
  /** Its state and its center's at t, ICRF about one origin; null: not known yet. */
  states(t: number, bodies: BodyStates): { it: number[]; center: number[] | null } | null;
}

/** Why there is no value, in a few words. */
export interface None { readonly none: string }
export type Value = number | None;
export const none = (why: string): None => ({ none: why });
export const isNone = (v: unknown): v is None => typeof v === 'object' && v !== null && 'none' in v;
export const LOADING = none('loading');

/** The virtual craft's id as a target, and its name (virtual-orbit.ts). */
export const VIRTUAL = 'virtual';
export const VIRTUAL_NAME = 'virtual craft';

/** "the Moon", "Mars". */
export const withThe = (name: string): string => (name === 'Moon' || name === 'Sun' || name === VIRTUAL_NAME || name === 'phasing orbit' ? `the ${name}` : name);

/** The craft and the target at one instant. */
export interface Comparison {
  /** Between the centers, m. */
  distance: number;
  /** Relative speed, m/s; closing speed, positive while the distance shrinks. */
  speed: number;
  closing: number;
  /** The body the craft orbits there. */
  about: { readonly id: string; readonly name: string };
  /** Why the two orbits cannot be compared here; null: they can. */
  apart: None | null;
  /** Angle between the orbits' planes, 0..180° (above 90: opposite ways round). */
  incDeg: Value;
  /** The planes are the same (or exactly opposite): no line in which they cross, so no nodes. */
  coplanar: boolean;
  /** The craft's period less the target's, s. */
  periodDiff: Value;
  /** How far the target is ahead of the craft, the way the craft goes round, -180..180°, seen in the target's plane. */
  phaseDeg: Value;
}

type State = ArrayLike<number>;
const minus = (a: State, b: State): number[] => [0, 1, 2, 3, 4, 5].map((k) => a[k] - b[k]);
const dot = (a: State, b: State) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const finite = (n: State) => Number.isFinite(n[0]) && Number.isFinite(n[1]) && Number.isFinite(n[2]);

/** Unit normal of the orbit through a state relative to its center; null: it has no plane (straight up or down). */
export function orbitNormal(rel: State): number[] | null {
  const n = planeNormal([rel[0], rel[1], rel[2]], [rel[3], rel[4], rel[5]]);
  return finite(n) ? n : null;
}

/** Angle between two planes given by unit normals, 0..180°. */
export function planesApart(a: State, b: State): number {
  // (atan2: acos has no digits left near 0 and 180.)
  const x = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  return (Math.atan2(Math.hypot(x[0], x[1], x[2]), dot(a, b)) * 180) / Math.PI;
}

/** Why an orbit about body `about` cannot be compared with the target's; null: it can. */
export function whyApart(target: Target, about: { id: string; name: string }): None | null {
  if (!target.center) return none(`${withThe(target.name)} orbits nothing`);
  if (about.id === target.id) return none(`already at ${withThe(target.name)}`);
  if (about.id !== target.center.id) return none(`around ${withThe(about.name)}, not ${withThe(target.center.name)}`);
  return null;
}

/** All states [x y z vx vy vz], ICRF, about one origin; `center`: the target's center body (null when it has none); `about`: the body the craft orbits. */
export function compare(target: Target, craft: State, it: State, center: State | null, about: { id: string; name: string }): Comparison {
  const d = minus(it, craft);
  const distance = Math.hypot(d[0], d[1], d[2]);
  const speed = Math.hypot(d[3], d[4], d[5]);
  const closing = distance > 0 ? -(d[0] * d[3] + d[1] * d[4] + d[2] * d[5]) / distance : 0;
  const apart = whyApart(target, about);
  const out: Comparison = { distance, speed, closing, about, apart, incDeg: 0, coplanar: false, periodDiff: 0, phaseDeg: 0 };
  const no = (why: None): Comparison => ({ ...out, incDeg: why, periodDiff: why, phaseDeg: why });
  if (apart || !target.center || !center) return no(apart ?? LOADING);
  const c = minus(craft, center), b = minus(it, center);
  const nc = orbitNormal(c), nb = orbitNormal(b);
  if (!nc || !nb) return no(none('no orbital plane'));
  const mine = osculating(target.center.gm, c, planeBasis(nb));
  const its = osculating(target.center.gm + target.gm, b, planeBasis(nb));
  out.incDeg = planesApart(nc, nb);
  out.coplanar = mine.raanDeg === null;
  out.periodDiff = !mine.bound ? none('escaping, no period') : !its.bound ? none(`${withThe(target.name)} is escaping`) : mine.period - its.period;
  // Both seen from the center along the plane's normal. Straight above the center the craft is in no direction.
  const z = dot(c, nb);
  const p = [c[0] - z * nb[0], c[1] - z * nb[1], c[2] - z * nb[2]];
  if (Math.hypot(p[0], p[1], p[2]) < 1e-6 * mine.r) out.phaseDeg = none(`over the pole of ${withThe(target.name)}'s orbit`);
  else {
    const x = [p[1] * b[2] - p[2] * b[1], p[2] * b[0] - p[0] * b[2], p[0] * b[1] - p[1] * b[0]];
    const ahead = (Math.atan2(dot(x, nb), dot(p, b)) * 180) / Math.PI;
    out.phaseDeg = dot(nc, nb) < 0 ? -ahead : ahead;
  }
  return out;
}

/** The orbit a plan starts in: the body it is about, and its plane as soon as the plan is known. */
export interface StartOrbit {
  /** 'launch': at orbit insertion; 'state': where the flight starts. */
  kind: PlanStart['kind'];
  about: { id: string; name: string };
  /** Unit normal, ICRF; null: none (or not a valid start). */
  normal: State | null;
}

/**
 * Angle between the orbit the flight starts in and the target's orbit, 0..180°. The target's plane is the one at orbit
 * insertion, the first moment there is an orbit to compare (the Moon's turns by less than 0.001° during an ascent, so
 * liftoff would do as well; the time cursor would not: over a long flight it goes on turning).
 * `it`, `center`: the states then; null: not known yet.
 */
export function startOffset(target: Target, start: StartOrbit, it: State | null, center: State | null): Value {
  const apart = whyApart(target, start.about);
  if (apart) return apart;
  if (!start.normal || !finite(start.normal)) return none('no orbital plane');
  if (!it || !center) return LOADING;
  const n = orbitNormal(minus(it, center));
  return n ? planesApart(start.normal, n) : none('no orbital plane');
}

/** A pass of the target: when (absolute s) and how close, m from its center. */
export interface Approach { t: number; distance: number }

/** Every pass of the target on the flight, in time order: the replay has found them (the nearest point of each revolution, and an impact). */
export function approachesOf(events: readonly TrajectoryEvent[], id: string): Approach[] {
  return events.filter((e) => e.body === id && (e.kind === 'periapsis' || e.kind === 'impact')).map((e) => ({ t: e.t, distance: e.distance }));
}

/** First index of `xs` (by time) after t. */
export function firstAfter(xs: readonly { t: number }[], t: number): number {
  let lo = 0, hi = xs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (xs[m].t <= t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** From t on: the next pass, and the closest of all that are left; null: none is. */
export function approachesFrom(xs: readonly Approach[], t: number): { next: Approach; closest: Approach } | null {
  const i = firstAfter(xs, t);
  if (i >= xs.length) return null;
  let closest = xs[i];
  for (let k = i + 1; k < xs.length; k++) if (xs[k].distance < closest.distance) closest = xs[k];
  return { next: xs[i], closest };
}

/** Everything the readouts say about the target (readouts.ts, group Target). */
export interface TargetNow {
  target: Target;
  /** At the time cursor; None: there is no flight there, or it is not known yet. */
  now: Comparison | None;
  /** The orbit the flight starts in: its plane against the target's; `apart`: it is about another body than the target's orbit. */
  start: { kind: PlanStart['kind']; offset: Value; apart: boolean };
  /** Time to the next crossing of the target's plane on the flight's path, s. */
  toAN: Value;
  toDN: Value;
  /** The next pass of the target on the flight's path and the closest one left: time to it, s, and distance, m. */
  next: { in: number; distance: number } | None;
  closest: { in: number; distance: number } | None;
}
