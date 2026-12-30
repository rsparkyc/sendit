/**
 * The flight as planned (issue #351): what the burns would have produced had each gone exactly as commanded, kept so that the
 * flight as it is now expected can be held against it. Pure.
 *
 * WHAT IS KEPT is a plan, the commanded one: no seeds, no clock, so nothing about how a burn went or will go is in it (#202).
 * It is flown again when it is needed (profile-client.ts). A flight saved under way as it stands is the exception that has
 * seeds: the burns flown are in it with what tracking had made out of them at that moment (`levels`), which is what the
 * player's plan ahead was worked out from. Never more: tracking the flight further does not change it.
 *
 * WHERE. Like the aims (aims.ts) it lives beside the plan, in storage (`profile`) and links (`&r=`), never inside it: the
 * plan's encoding, its replay, the server's checks and the leaderboard do not know of it. Editing the plan, firing burns and
 * adding corrections leave it alone; only saving it anew or taking it away changes it.
 *
 * THE AIMS are the targets of Correct course. The profile's passes are where the planned flight goes, worked out by flying it,
 * and they are offered as targets too where no aim is noted (course-ui.ts).
 */
import type { Aim } from './aims';
import { PlanError, decodePlan, encodePlan, type MissionPlan, type PlanBurn, type TrajectoryEvent } from './mission-layer';
import { aimPoint, type Vec3 } from './pass';
import { leavingCost, leavingLimit, leavingOf, type Leaving } from './pass-leaving';
import { comesBy, orbitSpeed, samePass } from './pass-scale';
import { BODIES } from './physics';
import { flownTolerance, onTarget, sideOf } from './transfer';

export interface PlannedFlight {
  plan: MissionPlan;
  /** Per burn already flown when it was saved, what tracking knew of its error (tracking.ts levels); [] when none had been. */
  levels: readonly number[];
}

/** 'none': the player took it away, so it is not worked out again. Null: there has never been one. */
export type Profile = PlannedFlight | 'none' | null;

const withoutSeed = (b: PlanBurn): PlanBurn => {
  const { seed: _seed, ...rest } = b;
  void _seed;
  return rest;
};

/** The plan with every burn exactly as commanded: nothing of what has been flown. */
export function commanded(plan: MissionPlan): PlannedFlight {
  const { now: _now, ...rest } = plan;
  void _now;
  return { plan: { ...rest, burns: plan.burns.map(withoutSeed) }, levels: [] };
}

/** The flight as it stands: the burns flown as far as tracking knows them (`levels`), the ones ahead as commanded. */
export function asItStands(plan: MissionPlan, levels: readonly number[]): PlannedFlight {
  if (!levels.length) return commanded(plan);
  return { plan: seeded(plan, plan.burns, levels.length), levels: [...levels] };
}

/** `plan` with `burns`, the first k of them flown. Its clock is at the last of those: all that a plan with seeds needs to be valid. */
function seeded(plan: MissionPlan, burns: readonly PlanBurn[], k: number): MissionPlan {
  const { now: _now, ...rest } = plan;
  void _now;
  const list = burns.map((b, i) => (i < k ? b : withoutSeed(b)));
  return k ? { ...rest, burns: list, now: list[k - 1].start } : { ...rest, burns: list };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Everything of a plan but its burns and its clock. */
const frameOf = (p: MissionPlan) => {
  const { burns: _b, now: _n, ...rest } = p;
  void _b; void _n;
  return rest;
};

export const sameProfile = (a: Profile, b: Profile): boolean => a === b || same(a, b);

// ---------------------------------------------------------------------------
// Storage and links

/** A saved profile, or null when unusable. It is flown in the plan's physics: `plan` is the one it lies beside. */
export function cleanProfile(x: unknown, plan: MissionPlan): Profile {
  if (x === 'none') return 'none';
  const p = x as Partial<PlannedFlight> | null;
  if (!p || typeof p !== 'object' || !p.plan || !Array.isArray(p.plan.burns) || !Array.isArray(p.levels)) return null;
  const k = p.levels.length;
  if (k > p.plan.burns.length || !p.levels.every((l) => Number.isInteger(l) && l >= -1 && l < 1000)) return null;
  const one: PlannedFlight = { plan: { ...seeded(p.plan, p.plan.burns, k), model: plan.model, data: plan.data }, levels: [...p.levels] };
  try {
    encodePlan(one.plan);
    return one;
  } catch {
    return null;
  }
}

/**
 * For a link: `<levels>.<burns>[.<plan>]`. A burn the plan still has is its number in it, so the profile of a flight under
 * way costs a few characters; one it has no longer (moved, taken out) is `o`, and those are written out in a plan of their
 * own at the end, exact to the bit. `x`: taken away. Null: nothing to write.
 */
export function encodeProfile(profile: Profile, plan: MissionPlan): string | null {
  if (!profile) return null;
  if (profile === 'none') return 'x';
  const p = profile.plan, k = profile.levels.length;
  const levels = profile.levels.map((l) => (l < 0 ? 'k' : String(l))).join('_');
  const mine = plan.burns.map((b) => [JSON.stringify(b), JSON.stringify(withoutSeed(b))]);
  const at = p.burns.map((b, i) => mine.findIndex((m) => m[i < k ? 0 : 1] === JSON.stringify(b)));
  const own = p.burns.filter((_, i) => at[i] < 0);
  try {
    if (at.slice(0, k).includes(-1)) return `${levels}.all.${encodePlan(p)}`;
    const list = at.map((i) => (i < 0 ? 'o' : i)).join('_');
    if (!own.length && same(frameOf(p), frameOf(plan))) return `${levels}.${list}`;
    return `${levels}.${list}.${encodePlan({ ...frameOf(p), burns: own })}`;
  } catch (e) {
    if (e instanceof PlanError) return null; // (saved here all the same)
    throw e;
  }
}

/** Decode `r=`; a link without it (any older one) has no profile. */
export function decodeProfile(text: string | null, plan: MissionPlan): Profile {
  if (!text) return null;
  if (text === 'x') return 'none';
  const [ls, list, rest] = text.split('.');
  if (list === undefined) return null;
  const levels = ls ? ls.split('_').map((l) => (l === 'k' ? -1 : Number(l))) : [];
  try {
    const own = rest ? decodePlan(rest) : null;
    if (list === 'all') return own && cleanProfile({ plan: own, levels }, plan);
    let o = 0;
    const burns = (list ? list.split('_') : []).map((x) => (x === 'o' ? own?.burns[o++] : /^\d+$/.test(x) ? plan.burns[Number(x)] : undefined));
    if (burns.includes(undefined)) return null;
    return cleanProfile({ plan: { ...(own ?? plan), burns }, levels }, plan);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Passes

/** A closest approach of a flight to a body, and how it goes by. */
export interface Pass {
  body: string;
  /** Absolute, s TDB. */
  t: number;
  altitude: number;
  speed: number;
  /** Which side, deg (transfer.ts PassSide), and the speed it comes in with from far away, m/s; null on a closed orbit. */
  theta: number | null;
  vinf: number | null;
  impact: boolean;
  /** Position relative to the body, m (ICRF). */
  at: Vec3;
  /** Where it goes from there (pass-leaving.ts). */
  leaves: Leaving;
}

const CLOSEST: readonly string[] = ['periapsis', 'impact', 'atmosphere-entry'];

/** The closest approach `events[i]`. */
export function passOf(events: readonly TrajectoryEvent[], i: number): Pass {
  const e = events[i];
  const at = e.rel.slice(0, 3) as Vec3;
  const p = aimPoint(at, e.rel.slice(3, 6) as Vec3, BODIES.find((b) => b.id === e.body)?.gm ?? NaN);
  const open = p.e > 0;
  return { body: e.body, t: e.t, altitude: e.altitude, speed: e.speed, theta: open ? sideOf(p.bt, p.br) : null, vinf: open ? p.w : null, impact: e.kind !== 'periapsis', at, leaves: leavingOf(events, i) };
}

/** No flight has more worth marking (a tour of moons has some fifty). */
const MAX_PASSES = 100;

/**
 * The passes of a flight: at each body whose sphere of influence it comes into, every flyby, and the first closest approach
 * of an orbit it stays in. The orbit it starts in has none, but coming back to it (from a moon) does.
 */
export function passesOf(events: readonly TrajectoryEvent[]): Pass[] {
  const out: Pass[] = [];
  /** Bodies whose sphere it has come into and is in; and those with their orbit's first closest approach already in the list. */
  const come = new Set<string>(), settled = new Set<string>();
  let last = '';
  for (const [i, e] of events.entries()) {
    if (e.kind === 'enter') { come.add(e.body); settled.delete(e.body); }
    // Out of a moon's sphere and back at the planet it started from.
    else if (e.kind === 'exit' && come.delete(e.body)) last = e.body;
    if (e.body === 'sun' || !CLOSEST.includes(e.kind)) continue;
    const back = !come.has(e.body) && last !== '' && BODIES.find((b) => b.id === last)?.parentId === e.body;
    if (!come.has(e.body) && !back) continue;
    const p = passOf(events, i);
    const prev = out[out.length - 1];
    // (An atmosphere entry, the lowest point and the impact are one pass: its lowest.)
    if (prev?.body === p.body && p.t - prev.t < 3600 && prev.impact) { out[out.length - 1] = p.altitude < prev.altitude ? p : prev; continue; }
    if (p.vinf === null && settled.has(p.body)) continue;
    if (p.vinf === null) settled.add(p.body);
    out.push(p);
    if (out.length >= MAX_PASSES) break;
  }
  return out;
}

const DAY = 86400;

/** Which of the passes an aim (or another flight's pass) of `body` at t stands for: the nearest in time; null: none. Without a time, the first after `from`. */
export function passFor(passes: readonly Pass[], a: { body: string; t: number }, from = -Infinity): number | null {
  let best = -1;
  passes.forEach((p, i) => {
    if (p.body !== a.body) return;
    if (!Number.isFinite(a.t) ? best < 0 && p.t > from : Math.abs(p.t - a.t) <= samePass(p.body) && (best < 0 || Math.abs(p.t - a.t) < Math.abs(passes[best].t - a.t))) best = i;
  });
  return best < 0 ? null : best;
}

/**
 * For each planned pass, the one the flight is now expected to make in its place: the closest approach to that body nearest
 * in time, and nearer to it than to the body's other planned passes. Null: it does not come by there any more.
 */
export function expectedPasses(planned: readonly Pass[], events: readonly TrajectoryEvent[]): (Pass | null)[] {
  const near = new Map<string, number[]>();
  events.forEach((e, i) => { if (CLOSEST.includes(e.kind) && e.distance < comesBy(e.body)) near.set(e.body, [...(near.get(e.body) ?? []), i]); });
  return planned.map((p, i) => {
    let best = -1;
    for (const j of near.get(p.body) ?? []) if (best < 0 || Math.abs(events[j].t - p.t) < Math.abs(events[best].t - p.t)) best = j;
    return best >= 0 && passFor(planned, events[best]) === i ? passOf(events, best) : null;
  });
}

/** How the expected pass differs from the planned one. */
export interface PassOff {
  /** Expected less planned: m, deg (−180 to 180; null without a side), s, m/s. */
  altitude: number;
  theta: number | null;
  t: number;
  vinf: number | null;
  /** Between the two closest points, each as seen from the body, m. */
  apart: number;
  /** As high as planned, and on the planned side. */
  asAimed: boolean;
  /** With that, what is wrong all the same: it goes elsewhere from there. `cost`: about what has to be made up after it, m/s; null when it stays where it should leave, or the reverse. */
  astray: { cost: number | null } | null;
  /** As good as planned: no correction would do more. */
  onPlan: boolean;
}

/** The planned pass after one, and whether the flight now makes it as aimed. */
export interface NextStop { body: string; t: number; asAimed: boolean }

/**
 * Whether the ship goes elsewhere after a pass as aimed. Not where the next stop is made all the same: a flight aimed through
 * this pass at the one after it may well come early. And after the last pass only staying or leaving counts: nothing planned
 * depends on when it was, or on where the ship goes from there.
 */
function astrayAfter(planned: Pass, now: Pass, next: NextStop | null): PassOff['astray'] {
  if (next?.asAimed || !planned.leaves || !now.leaves) return null;
  if ((planned.leaves === 'stays') !== (now.leaves === 'stays')) return { cost: null };
  if (!next) return null;
  if (planned.leaves === 'stays') {
    // In orbit it comes by the next stop that much early or late, and finds it as far off as it moves meanwhile.
    const speed = orbitSpeed(next.body) ?? 0, cost = (speed * Math.abs(now.t - planned.t)) / (next.t - planned.t);
    return cost > speed / 1000 ? { cost } : null;
  }
  const cost = leavingCost(planned, now, next.t);
  return cost !== null && cost > leavingLimit(planned, flownTolerance(planned.altitude)) ? { cost } : null;
}

/** Every planned pass against the one expected in its place. */
export function passesOff(planned: readonly Pass[], now: readonly (Pass | null)[]): (PassOff | null)[] {
  const alone = planned.map((p, i) => now[i] && passOff(p, now[i]!));
  return planned.map((p, i) => {
    if (!now[i]) return null;
    // (From an orbit, the next other body: coming round again is no stop.)
    const j = planned.findIndex((q, k) => k > i && (p.leaves !== 'stays' || q.body !== p.body));
    return passOff(p, now[i]!, j < 0 ? null : { body: planned[j].body, t: planned[j].t, asAimed: !!alone[j]?.asAimed });
  });
}

/** `next`: null for the last pass. */
export function passOff(planned: Pass, now: Pass, next: NextStop | null = null): PassOff {
  const turn = planned.theta === null || now.theta === null ? null : ((((now.theta - planned.theta) % 360) + 540) % 360) - 180;
  const apart = Math.hypot(...now.at.map((x, k) => x - planned.at[k]));
  // The same bar as for a correction's aim, and as far along the side.
  const radius = Math.hypot(...planned.at);
  const beside = turn === null ? 0 : Math.abs(turn) * (Math.PI / 180) * radius;
  const asAimed = onTarget(now, planned.altitude) && beside <= 2 * flownTolerance(planned.altitude);
  const astray = asAimed ? astrayAfter(planned, now, next) : null;
  return {
    altitude: now.altitude - planned.altitude, theta: turn, t: now.t - planned.t, vinf: planned.vinf === null || now.vinf === null ? null : now.vinf - planned.vinf, apart,
    asAimed, astray, onPlan: asAimed && !astray,
  };
}

// ---------------------------------------------------------------------------
// A flight under way without one

/**
 * Whether these passes are the ones the aims name: the plan's burns, as commanded, are then still the flight that was
 * planned. A plan corrected or edited since goes elsewhere when flown without its errors.
 */
export function meetsAims(passes: readonly Pass[], aims: readonly Aim[]): boolean {
  return aims.length > 0 && aims.every((a) => passes.some((p) => p.body === a.body && Math.abs(p.t - a.t) < Math.min(2 * DAY, samePass(a.body)) && onTarget(p, a.altitude)
    && (a.theta === null || p.theta === null || Math.abs(((((p.theta - a.theta) % 360) + 540) % 360) - 180) < 15)));
}
