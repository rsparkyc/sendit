/**
 * A body and what goes around it, as the flyby planner sees them: the Sun and its planets, Jupiter and its moons, or a
 * made-up star's. All of it comes from the numbers in the body list; nothing here knows a body by its name.
 *
 * What the planner needs to be told about a system, apart from its bodies:
 *  - `tick`, its unit of time. The steps, margins and ranges of the date search and the plots were set about the Sun in
 *    days, where the innermost planet takes 88 of them to go around. About another center the same numbers are counted
 *    in ticks that are to its innermost useful member about what a day is to Mercury: half an hour at Jupiter.
 *  - `speed`, how fast things move there compared with the planets, for allowances in m/s.
 *  - `pole`, which way around is forward. The planets', the ecliptic pole; the moons of Uranus go around on their side.
 * About the Sun these are exactly 86,400 s, 1 and the ecliptic pole.
 *
 * Which members are worth a flyby follows from how far a pass can turn a ship (`useful`). Whether the picture of circles in
 * one plane (tisserand.ts, routes.ts) holds for a member is `flat`: one far out of the common plane, or going around the
 * other way, is met much faster than that picture says. On real dates (flyby.ts, chain-search.ts) all of them work.
 *
 * Planning aid only (docs/rust-and-typescript.md): nothing here is scored. Units: SI, rad.
 */
import type { BodyData } from '../physics/solar-system';
import { minFlybyAltitude, type PlanningBody } from './bodies';
import { cross, dot, ECLIPTIC_POLE_ICRF, norm, orbitThrough, unit, type Orbit, type Vec3 } from './kepler';

const DAY = 86400;
const AU = 149597870700;
const DEG = Math.PI / 180;

export interface SystemMember {
  id: string;
  name: string;
  gm: number;
  /** Radius of its surface (or of its 1-bar level), m, and the lowest a pass may go, from its center. */
  radius: number;
  minRadius: number;
  /** Its orbit at J2000: periapsis and apoapsis, m; mean distance, eccentricity, and period, s. */
  orbit: Orbit;
  a: number;
  e: number;
  period: number;
  /** Radius of its sphere of influence, m. */
  soi: number;
  /** Angle of its orbit to the system's plane, rad: over 90 degrees it goes around the other way. */
  tilt: number;
  retrograde: boolean;
  /** Close enough to the common plane for the picture of circles in one plane. */
  flat: boolean;
  /** So heavy that center and member go around each other: its period follows from both masses, and patched conics are rough there. */
  heavy: boolean;
  /** The most a pass turns a ship that comes at `PASS_SPEED` of the member's own speed, rad. */
  turn: number;
  /** Worth a flyby: `turn` is at least `LEAST_TURN`. */
  useful: boolean;
}

/** How a quantity is shown: divided by `size`, with so many decimals and this unit. */
export interface Scale { unit: string; size: number; digits: number }

export interface System {
  center: { id: string; name: string; gm: number; radius: number };
  /** The center goes around nothing itself. Its members are called planets, another center's moons. */
  root: boolean;
  noun: 'planet' | 'moon';
  /** Every body that goes around the center on a closed orbit, nearest first. */
  members: SystemMember[];
  tick: number;
  speed: number;
  pole: Vec3;
  /** Units to show distances from the center and flight times in. */
  distance: Scale;
  time: Scale;
  /** Distances from the center a map or a plot has to cover, m: a good margin inside the innermost and beyond the outermost. */
  reach: [number, number];
}

/** A pass is judged at this part of the member's own speed about the center: a usual v-infinity on a tour. */
export const PASS_SPEED = 0.2;
export const LEAST_TURN = 5 * DEG;
const FLAT = 30 * DEG;
/** A pole this near the ecliptic pole is taken to be that one. (The planets' own is 1.6 degrees from it.) */
const ECLIPTIC = 3 * DEG;
const HEAVY = 0.01;

const [MINUTE, HOUR] = [60, 3600];
/** Ticks: whole parts, or a whole number, of days. */
const TICKS = [1, 2, 5, 10, 30].map((x) => x * MINUTE).concat([1, 2, 3, 6, 12].map((x) => x * HOUR), [1, 2, 5, 10].map((x) => x * DAY));
/** Ticks in a turn of the innermost useful member, at least. (Mercury: 88 days.) */
const TICKS_A_TURN = 50;
/** Middle of the planets' speeds (geometric mean of the fastest and the slowest), m/s, rounded: `speed` 1. */
const PLANET_SPEED = 15e3;

/** GM that a member's own orbit goes by: the center's, and with one that is heavy beside it, both. */
export const pairMu = (mu: number, gm: number): number => (gm > HEAVY * mu ? mu + gm : mu);

/** The body everything goes around: the heaviest of those without a parent. */
export function rootOf(bodies: readonly BodyData[]): string {
  let best: BodyData | null = null;
  for (const b of bodies) if (!b.parent && b.gm > (best?.gm ?? -Infinity)) best = b;
  if (!best) throw new Error('no body that everything goes around');
  return best.id;
}

/** The nearest of 1, 2, 5 times a power of ten, by ratio. */
function round125(x: number): number {
  const p = Math.floor(Math.log10(x) + 1e-9);
  const at = [1, 2, 5, 10].reduce((a, b) => (Math.abs(Math.log(x / 10 ** p / b)) < Math.abs(Math.log(x / 10 ** p / a)) ? b : a));
  return Number((at * 10 ** p).toPrecision(1));
}

function describe(bodies: readonly PlanningBody[], id: string): System {
  const root = rootOf(bodies);
  const c = bodies.find((b) => b.id === id);
  if (!c) throw new Error(`unknown body "${id}"`);
  const found: { m: Omit<SystemMember, 'tilt' | 'retrograde' | 'flat'>; n: Vec3 }[] = [];
  const all: Vec3 = [0, 0, 0];
  for (const b of bodies) {
    if (b === c || (b.parent ?? root) !== c.id) continue;
    const s = b.state.map((x, k) => x - c.state[k]);
    const [r, v]: Vec3[] = [[s[0], s[1], s[2]], [s[3], s[4], s[5]]];
    const mu = pairMu(c.gm, b.gm);
    const orbit = orbitThrough(r, v, mu);
    if (!orbit) continue;
    const a = 1 / (2 / Math.hypot(...r) - dot(v, v) / mu);
    const h = cross(r, v);
    for (let k = 0; k < 3; k++) all[k] += b.gm * h[k];
    const minRadius = b.referenceRadius + minFlybyAltitude(b);
    const soi = a * (b.gm / c.gm) ** 0.4;
    const w = PASS_SPEED * Math.sqrt(mu / a);
    const turn = b.gm > 0 ? 2 * Math.asin(1 / (1 + (minRadius * w * w) / b.gm)) : 0;
    found.push({
      m: {
        id: b.id, name: b.displayName ?? b.name, gm: b.gm, radius: b.referenceRadius, minRadius, orbit, a, e: (orbit.ra - orbit.rp) / (orbit.ra + orbit.rp),
        period: 2 * Math.PI * Math.sqrt((a * a * a) / mu), soi, heavy: b.gm > HEAVY * c.gm, turn, useful: turn >= LEAST_TURN && minRadius < soi,
      },
      n: unit(h),
    });
  }
  const angle = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
  const own = norm(all) > 0 ? unit(all) : ECLIPTIC_POLE_ICRF;
  const pole = angle(own, ECLIPTIC_POLE_ICRF) < ECLIPTIC ? ECLIPTIC_POLE_ICRF : own;
  const members = found.map(({ m, n }): SystemMember => {
    const tilt = angle(n, pole);
    return { ...m, tilt, retrograde: tilt > Math.PI / 2, flat: tilt <= FLAT };
  }).sort((x, y) => x.a - y.a);

  // (With none worth a flyby, by all of them; with none at all, as about the Sun.)
  const ruling = members.some((m) => m.useful) ? members.filter((m) => m.useful) : members;
  const [first, last] = [ruling[0], ruling[ruling.length - 1]];
  const most = first ? first.period / TICKS_A_TURN : DAY;
  const tick = TICKS.reduce((a, b) => (b <= most ? b : a));
  const fast = (m: SystemMember) => Math.sqrt(c.gm / m.a);
  const speed = first ? round125(Math.sqrt(fast(first) * fast(last)) / PLANET_SPEED) : 1;
  const [inner, outer] = members.length ? [members[0], members[members.length - 1]].map((m) => m.a) : [AU, AU];
  return {
    center: { id: c.id, name: c.displayName ?? c.name, gm: c.gm, radius: c.referenceRadius },
    root: c.id === root, noun: c.id === root ? 'planet' : 'moon', members, tick, speed, pole,
    distance: outer >= 0.1 * AU ? { unit: 'AU', size: AU, digits: 2 } : { unit: 'thousand km', size: 1e6, digits: outer < 1e8 ? 1 : 0 },
    time: tick >= DAY ? { unit: 'd', size: DAY, digits: 0 } : tick >= HOUR ? { unit: 'd', size: DAY, digits: 1 } : { unit: 'h', size: HOUR, digits: 0 },
    reach: [inner / 2, outer * 1.3],
  };
}

const known = new WeakMap<readonly BodyData[], Map<string, System>>();

/** The system about a body (default: about the one everything goes around). Worked out once for each list. */
export function systemOf(bodies: readonly PlanningBody[], center?: string): System {
  let m = known.get(bodies);
  if (!m) known.set(bodies, (m = new Map()));
  const key = center ?? '';
  let s = m.get(key);
  if (!s) m.set(key, (s = describe(bodies, center ?? rootOf(bodies))));
  return s;
}

/** Every system with a member worth a flyby, the root's first. */
export function systemsOf(bodies: readonly PlanningBody[]): System[] {
  const root = rootOf(bodies);
  return [root, ...bodies.map((b) => b.id).filter((id) => id !== root)].map((id) => systemOf(bodies, id)).filter((s) => s.members.some((m) => m.useful));
}

export const memberOf = (s: System, id: string): SystemMember | undefined => s.members.find((m) => m.id === id);
