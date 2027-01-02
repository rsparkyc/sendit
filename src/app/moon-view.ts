/**
 * A tour of a planet's moons as the planner shows it (moon-editor.ts), without the page: which bodies have moons that are
 * of use, where a flight in the plan arrives, the goals there are and what they begin as, and the map's axes, points and passes.
 * Everything follows from the body data, for any body with moons. Units: SI; altitudes above the reference radius.
 */
import { captureFault, defaultCapture, type CaptureOrbit } from './capture-orbit';
import type { MoonGoalAsked, MoonStop, MoonTour } from './moon-types';
import { RTOL } from './moon-flight';
import { removeNode } from './nodes';
import { bodyIndex, BODIES, BODY_DATA } from './physics';
import { circular, curve, memberOf, minFlybyAltitude, orbitPeriod, rootOf, systemOf, systemsOf, type ChainResult, type Orbit, type System } from './planning-layer';
import { passFrom, type Pass } from './pass-map-view';
import type { MissionPlan, ReplayResult } from './mission-layer';
import { systemView, type MapLook, type SystemView } from './system-view';
import { DAY } from './time';

export const nameOf = (id: string): string => BODIES.find((b) => b.id === id)?.name ?? id;
const radiusOf = (id: string): number => BODY_DATA[bodyIndex(id)].referenceRadius;

// -- Where there are tours -----------------------------------------------------------

/** Bodies, other than the one everything goes around, with a moon worth a flyby. */
export const tourCenters = (): string[] => systemsOf(BODY_DATA).filter((s) => !s.root).map((s) => s.center.id);
export const hasTour = (id: string): boolean => tourCenters().includes(id);
/** Bodies whose moons are all too small, for whoever asks why there is none. */
export const moonsTooSmall = (): string[] => BODY_DATA.map((b) => b.id).filter((id) => id !== rootOf(BODY_DATA) && !hasTour(id) && systemOf(BODY_DATA, id).members.length > 0);

/** The moons a tour can use, nearest first. */
export const usefulMoons = (s: System) => s.members.filter((m) => m.useful);

/**
 * The largest orbit a tour begins on: 0.4 of the way to where what the planet goes around takes over (Hill), m from the
 * center, as the search has it (planning/moon-capture.ts).
 */
export function farthest(center: string): number {
  const b = BODY_DATA.find((q) => q.id === center)!;
  const root = rootOf(BODY_DATA);
  const s = systemOf(BODY_DATA, center);
  const own = center === root ? undefined : memberOf(systemOf(BODY_DATA, b.parent ?? root), center);
  const above = own && BODY_DATA.find((q) => q.id === (b.parent ?? root))!.gm;
  return own && above ? 0.4 * own.a * Math.cbrt(b.gm / (3 * above)) : 40 * Math.max(b.referenceRadius, ...s.members.map((m) => m.a));
}

/** The capture a tour begins with, for what a chain that ends in one costs: the lowest safe closest approach, into the largest orbit. */
export function looseCapture(center: string): CaptureOrbit {
  const b = BODY_DATA.find((q) => q.id === center)!;
  return { periapsis: minFlybyAltitude(b), apoapsis: farthest(center) - b.referenceRadius };
}

// -- What arrives there --------------------------------------------------------------

export interface FoundArrival {
  body: string;
  /** Closest approach, s TDB. */
  t: number;
  /** Speed far out, m/s. */
  vInf: number;
}

/**
 * Where a flight comes to one of `bodies` from far out for the last time: from how it enters the body's sphere of influence (what
 * is burned at the closest approach comes after that). `end`: only if it does not go on to another planet from there. Null: nowhere.
 */
export function arrivalIn(r: Pick<ReplayResult, 'events'>, bodies: readonly string[], end = false): FoundArrival | null {
  const planets = end ? systemOf(BODY_DATA, rootOf(BODY_DATA)).members.map((m) => m.id) : [];
  const { events } = r;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind !== 'enter') continue;
    if (!bodies.includes(e.body)) {
      if (planets.includes(e.body)) return null;
      continue;
    }
    const w2 = e.speed * e.speed - (2 * BODY_DATA[bodyIndex(e.body)].gm) / e.distance;
    if (!(w2 > 0)) continue;
    const at = events.slice(i + 1).find((q) => q.body === e.body && (q.kind === 'periapsis' || q.kind === 'impact' || q.kind === 'atmosphere-entry'));
    if (at) return { body: e.body, t: at.t, vInf: Math.sqrt(w2) };
  }
  return null;
}

/** Burns this long before the closest approach, s, are a capture there and not a correction on the way. */
const AT_IT = DAY;
/** The plan up to its arrival at t (s TDB), and how many burns there and after it were taken out. */
export function upTo(plan: MissionPlan, t: number): { plan: MissionPlan; removed: number } {
  let p = plan;
  while (p.burns.length && p.epoch + p.burns[p.burns.length - 1].start > t - AT_IT) p = removeNode(p, p.burns.length - 1);
  return { plan: p, removed: plan.burns.length - p.burns.length };
}

/** The plan flown as finely as passes of moons need, from the launch on: what is off after one pass grows with every one after it (moon-flight.ts). */
export const finer = (plan: MissionPlan): MissionPlan => (plan.rtol > RTOL ? { ...plan, rtol: RTOL } : plan);

/** The velocity a chain arrives with at its last stop, relative to it, m/s; null: no solution. */
export function chainArrival(r: ChainResult): { t: number; vInf: [number, number, number] } | null {
  const leg = r.legs[r.legs.length - 1];
  const s = r.states[r.states.length - 1];
  if (!leg || !Number.isFinite(leg.v2[0])) return null;
  return { t: r.times[r.times.length - 1], vInf: [leg.v2[0] - s[3], leg.v2[1] - s[4], leg.v2[2] - s[5]] };
}

// -- Goals --------------------------------------------------------------------------

/** What a goal begins as: about the planet, up to the heaviest moon's distance in round figures; about a moon, the ellipse a chain's capture there would be. */
export function firstGoal(center: string, about: string | null): MoonGoalAsked {
  if (about === null) return { kind: 'capture' };
  const s = systemOf(BODY_DATA, center);
  if (about !== center) return { kind: 'moon', moon: about, ...defaultCapture(about, 'ellipse', memberOf(s, about)!.soi) };
  const heaviest = usefulMoons(s).reduce((a, b) => (b.gm > a.gm ? b : a));
  const alt = heaviest.a - radiusOf(center);
  const p = 10 ** Math.floor(Math.log10(alt) - 1);
  return { kind: 'planet', periapsis: null, apoapsis: Math.floor(alt / p) * p };
}

/** Why a goal cannot be this, with the limit it passes, m above the surface; null: it can. */
export function goalFault(center: string, g: MoonGoalAsked): ReturnType<typeof captureFault> {
  if (g.kind === 'capture') return null;
  const about = g.kind === 'moon' ? g.moon : center;
  const s = systemOf(BODY_DATA, center);
  return captureFault(about, { periapsis: g.periapsis ?? minFlybyAltitude(BODY_DATA.find((b) => b.id === about)!), apoapsis: g.apoapsis }, g.kind === 'moon' ? memberOf(s, about)!.soi : farthest(center));
}

/** Days a tour may take to begin with: some turns of the largest orbit, in round figures. */
export function firstLongest(center: string): number {
  const far = farthest(center);
  const days = (4 * orbitPeriod({ rp: radiusOf(center), ra: far }, systemView(center).mu)) / DAY;
  return days > 100 ? Math.round(days / 50) * 50 : Math.max(5, Math.round(days / 5) * 5);
}

// -- Numbers ------------------------------------------------------------------------

export const burnsOf = (z: MoonStop): number => z.burns.reduce((s, b) => s + b.dv, 0);
/** Every burn of a tour under a name that says which stop it is for, by its index in the plan; '' for the others. */
export function burnNames(stops: readonly MoonStop[], names: readonly string[], count: number): string[] {
  const out = Array.from({ length: count }, (_, i) => names[i] ?? '');
  stops.forEach((z, k) => {
    for (const b of z.burns) {
      if (b.index === null || b.index >= count) continue;
      out[b.index] = b.kind === 'aim' ? `Aim for ${nameOf(z.body)}` : b.kind === 'capture' ? `Capture at ${nameOf(z.body)}` : b.kind === 'goal' ? `Into orbit about ${nameOf(z.body)}` : `To ${k}. ${nameOf(z.body)}`;
    }
  });
  return out;
}

/** What a tour takes as searched for, with its corrections and what its capture burn loses, m/s. (Flown it takes more: `likely`.) */
export const searchedFor = (t: Pick<MoonTour, 'dv' | 'corrections' | 'losses'>): number => t.dv + t.corrections + (t.losses ?? 0);
/** What flying it should take, from least to most, m/s. (One saved by an earlier version does not say.) */
export const likelyOf = (t: Pick<MoonTour, 'dv' | 'corrections' | 'losses' | 'likely'>): [number, number] => (Array.isArray(t.likely) ? t.likely : [searchedFor(t), 2 * searchedFor(t)]);

// -- The map ------------------------------------------------------------------------

/** The orbit about the planet a stop leads to, by its distances from the center; null: none. */
export const orbitAfter = (center: string, z: MoonStop | undefined): Orbit | null => (z?.after ? { rp: z.after.periapsis + radiusOf(center), ra: z.after.apoapsis + radiusOf(center) } : null);

const FINE = [0.01, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.3, 0.5, 0.7, 1, 1.5, 2, 3, 5, 10, 20, 50, 100];
const round125 = (x: number): number => {
  const p = 10 ** Math.floor(Math.log10(x));
  return (x > 5 * p ? 10 : x > 2 * p ? 5 : x > p ? 2 : 1) * p;
};

const looks = new Map<string, MapLook>();
/**
 * The axes of a tour's map: from the planet's surface to beyond the outermost moon across, and up to the largest orbit a
 * capture begins on. Lines of v∞ up to the fastest that such an orbit meets a moon.
 */
export function tourLook(center: string): MapLook {
  const known = looks.get(center);
  if (known) return known;
  const { look, system, mu } = systemView(center);
  const R = radiusOf(center);
  const all = usefulMoons(system);
  const [first, last] = [all[0].a, all[all.length - 1].a];
  const top = Math.max(1.57 * last, 1.1 * farthest(center));
  const million = R >= 5e7;
  const fastest = (a: number) => {
    const o = { rp: R, ra: top };
    const h = Math.sqrt((2 * mu * o.rp * o.ra) / (o.rp + o.ra)) / a;
    const v = Math.sqrt(mu / a);
    return Math.sqrt(Math.max(0, mu * (2 / a - 2 / (o.rp + o.ra)) + v * v - 2 * v * h));
  };
  const l: MapLook = {
    ...look, axes: { x: [R, 1.31 * last], y: [Math.max(R, 0.93 * first), top] },
    ...(million ? { unit: { unit: 'million km', size: 1e9, digits: 2 }, ticks: FINE } : { unit: { unit: 'thousand km', size: 1e6, digits: top < 1e8 ? 1 : 0 } }),
    levels: (a, large) => {
      const w = fastest(a) / 1e3;
      const step = round125(w / (large ? 8 : 4.5));
      return Array.from({ length: Math.floor(w / step) }, (_, i) => Number(((i + 1) * step).toPrecision(6)));
    },
  };
  looks.set(center, l);
  return l;
}

/**
 * What the pass at stop `z` can do, from the orbit the ship comes on: the moon on a circle, the v∞ the real one, and the orbit's
 * tilt taken up by the crank angle, so that the line goes through the orbit as it is. (Only the line: which returns and which other moons are on it, the list of options says.) Null: not a pass, or the two do not fit.
 */
export function tourPass(view: SystemView, z: MoonStop, before: Orbit | null): Pass | null {
  const body = view.bodies.find((b) => b.id === z.body);
  const m = memberOf(view.system, z.body);
  if (!body || !m || !z.vInf || !before) return null;
  const { mu } = view;
  const at = circular(m.a, mu);
  const vP = Math.sqrt(mu / m.a);
  const w = z.vInf;
  const cos = (mu * (2 / m.a - 2 / (before.rp + before.ra)) - vP * vP - w * w) / (2 * w * vP);
  if (!(Math.abs(cos) < 1.02)) return null;
  const pump = Math.acos(Math.max(-1, Math.min(1, cos)));
  const across = Math.sqrt((2 * mu * before.rp * before.ra) / (before.rp + before.ra)) / m.a;
  const along = vP + w * Math.cos(pump);
  const side = Math.sqrt(Math.max(0, across * across - along * along)) / Math.max(1e-9, w * Math.sin(pump));
  return passFrom(at, { w, pump, crank: Math.asin(Math.min(1, side)) }, { launch: false, body, minRadius: m.minRadius, mu, ratios: [], bodies: [] });
}

/** How far the ends of a pass's curve may be from the orbits before and after it, as part of the speeds there: beyond that burns have made the change, and the curve says nothing of it. */
const OFF_CURVE = 0.05;
/** The orbits a pass goes through from `before` to `after`, on its curve of equal v∞; empty: none that leads there. */
export function tourTurn(view: SystemView, z: MoonStop, before: Orbit, after: Orbit): Orbit[] {
  const p = tourPass(view, z, before);
  const m = memberOf(view.system, z.body);
  if (!p || !m || !(after.rp <= m.a && after.ra >= m.a)) return [];
  const { mu } = view, vP = Math.sqrt(mu / m.a);
  const to = Math.acos(Math.max(-1, Math.min(1, (mu * (2 / m.a - 2 / (after.rp + after.ra)) - vP * vP - p.w * p.w) / (2 * p.w * vP))));
  const all = curve(p.at, p.w, p.crank, mu, Math.min(p.pump, to), Math.max(p.pump, to), 64);
  if (to < p.pump) all.reverse();
  const near = (o: Orbit | undefined, q: Orbit) => !!o && Math.abs(Math.sqrt(q.rp / o.rp) - 1) + Math.abs(Math.sqrt(q.ra / o.ra) - 1) <= OFF_CURVE;
  return near(all[0], before) && near(all.at(-1), after) ? all : [];
}

