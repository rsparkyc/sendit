/**
 * A planet and its moons as the planner of moon passes sees them (#310): each moon's orbit, how low it may be passed and what
 * one pass can do. Everything comes from the body data and the ephemeris, for any body that others orbit: nothing here
 * knows a planet or a moon by name.
 *
 * Frame: relative to the planet, ICRF axes; longitudes are in the orbit plane of the heaviest moon, counted the way that
 * moon goes round. A moon that goes the other way has `sense` -1.
 *
 * Planning aid only (docs/rust-and-typescript.md section 4): nothing here is scored. Units: SI, rad.
 */
import type { BodyData } from '../physics/solar-system';
import type { Ephemeris } from '../physics/types';
import { findBody, minFlybyAltitude } from './bodies';
import { maxTurn } from './flyby';
import { cross, dot, norm, unit, type ReadVec3, type Vec3 } from './kepler';
import { rootOf, systemOf } from './system';

const TWO_PI = 2 * Math.PI;

/** Room kept over the planet's lowest safe radius: flown, some passes come out hundreds of km lower at Jupiter. */
const ROOM = 1.01;
/** Lowest radius to pass a body at, m. */
export const safeRadius = (b: BodyData): number => b.referenceRadius + minFlybyAltitude(b);

export interface Moon {
  /** Index in the body list. */
  index: number;
  id: string;
  mu: number;
  radius: number;
  /** Lowest radius of a pass, m. */
  rMin: number;
  /** Semi-major axis, m; period, s; mean speed, m/s. */
  a: number;
  period: number;
  speed: number;
  /** 1: goes round as the heaviest moon does; -1: the other way. */
  sense: 1 | -1;
  /** Where its own pull ends (Laplace), m. */
  soi: number;
}

/** How far from a moon's orbit another one has to keep for the moon to leave it alone, in its spheres of influence. */
export const CLEARANCE = 3;

export interface MoonSystem {
  /** Index of the planet. */
  central: number;
  id: string;
  mu: number;
  radius: number;
  /** Lowest radius to pass the planet at, m. */
  safe: number;
  /** The lowest a tour is planned to pass it, radius, m: a little over the lowest safe one, as real gravity takes some off on the way there. */
  rMin: number;
  /** J2 times its reference radius squared, m^2 (0: a round planet). */
  j2: number;
  /** Axes: x and y in the plane of the heaviest moon, z its orbit normal. */
  x: Vec3;
  y: Vec3;
  z: Vec3;
  /** By mass, heaviest first. */
  moons: Moon[];
  /** Distances an orbit about the planet had better keep out of: around every moon's, small ones too, by CLEARANCE spheres of influence. Lowest first. */
  bands: { id: string; lo: number; hi: number }[];
  /** What the planet goes round, whose tide pulls at large orbits: its GM and where it is from the planet. Null: nothing. */
  sun: { mu: number; at(t: number): Vec3 } | null;
  /** Orbits up to here, m, do without that tide. */
  calm: number;
}

/** Where the tide at the highest point is this much of the planet's pull, an orbit is taken with it. */
const TIDE = 1e-4;

/** A direction that hardly changes in a day, looked up by the day and between. */
function daily(f: (t: number) => Vec3): (t: number) => Vec3 {
  const seen = new Map<number, Vec3>();
  const day = (k: number) => {
    let v = seen.get(k);
    if (!v) seen.set(k, (v = f(k * 86400)));
    return v;
  };
  return (t) => {
    const k = Math.floor(t / 86400);
    const u = t / 86400 - k;
    const [a, b] = [day(k), day(k + 1)];
    return [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]), a[2] + u * (b[2] - a[2])];
  };
}

/** State of body b relative to the planet at t. */
export function relativeState(ephem: Ephemeris, central: number, b: number, t: number): { r: Vec3; v: Vec3 } {
  const s = new Float64Array(6);
  const c = new Float64Array(6);
  ephem.bodyState(b, t, s);
  ephem.bodyState(central, t, c);
  return { r: [s[0] - c[0], s[1] - c[1], s[2] - c[2]], v: [s[3] - c[3], s[4] - c[4], s[5] - c[5]] };
}

/**
 * The planet `central` with its moons as they are at t: those worth a flyby (system.ts `useful`), and `goal` whether it is or not.
 * Without any, `moons` is empty.
 */
export function moonSystem(ephem: Ephemeris, bodies: readonly BodyData[], central: string, t: number, goal?: string): MoonSystem {
  const c = findBody(bodies, central);
  const planet = bodies[c];
  const mu = ephem.gm[c];
  const members = systemOf(bodies, central).members;
  const found = bodies.flatMap((b, index) => {
    const known = members.find((m) => m.id === b.id);
    if (!known || !(known.useful || (b.id === goal && known.gm > 0))) return [];
    const { r, v } = relativeState(ephem, c, index, t);
    const a = 1 / (2 / norm(r) - dot(v, v) / (mu + ephem.gm[index]));
    return a > 0 ? [{ b, index, r, a, n: unit(cross(r, v)) }] : [];
  }).sort((p, q) => ephem.gm[q.index] - ephem.gm[p.index]);
  const bands = members.filter((m) => m.gm > 0).map((m) => ({ id: m.id, lo: m.a * (1 - m.e) - CLEARANCE * m.soi, hi: m.a * (1 + m.e) + CLEARANCE * m.soi })).sort((p, q) => p.lo - q.lo);
  const above = planet.parent ?? rootOf(bodies);
  const up = above === planet.id ? -1 : findBody(bodies, above);
  const sun = up < 0 ? null : { mu: ephem.gm[up], at: daily((q) => relativeState(ephem, c, up, q).r) };
  const z: Vec3 = found.length ? found[0].n : planet.pole ? [planet.pole[0], planet.pole[1], planet.pole[2]] : [0, 0, 1];
  const x = found.length ? unit(found[0].r) : unit(cross(z, Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return {
    central: c, id: planet.id, mu, radius: planet.referenceRadius, safe: safeRadius(planet), rMin: ROOM * safeRadius(planet), j2: (planet.j2 ?? 0) * (planet.j2Radius ?? 0) ** 2,
    x, y: cross(z, x), z, bands, sun, calm: sun ? norm(sun.at(t)) * Math.cbrt((TIDE * mu) / (2 * sun.mu)) : Infinity,
    moons: found.map(({ b, index, a, n }): Moon => {
      const m = ephem.gm[index];
      return { index, id: b.id, mu: m, radius: b.referenceRadius, rMin: safeRadius(b), a, period: TWO_PI * Math.sqrt(a ** 3 / (mu + m)), speed: Math.sqrt((mu + m) / a), sense: dot(n, z) >= 0 ? 1 : -1, soi: a * Math.pow(m / mu, 0.4) };
    }),
  };
}

/** Longitude of a direction in the system's plane. */
export const longitude = (s: Pick<MoonSystem, 'x' | 'y'>, r: ReadVec3): number => Math.atan2(dot(r, s.y), dot(r, s.x));

/** Longitudes of a moon over a span of time, without jumps, looked up between points of its real path. */
export class MoonPath {
  private readonly lon: Float64Array;
  private readonly step: number;
  constructor(ephem: Ephemeris, s: MoonSystem, readonly moon: Moon, readonly from: number, readonly to: number) {
    const n = Math.max(2, Math.ceil(((to - from) / moon.period) * 48) + 1);
    this.step = (to - from) / (n - 1);
    this.lon = new Float64Array(n);
    const each = (TWO_PI * moon.sense * this.step) / moon.period;
    for (let i = 0; i < n; i++) {
      const l = longitude(s, relativeState(ephem, s.central, moon.index, from + i * this.step).r);
      if (i === 0) this.lon[0] = l;
      else {
        const want = this.lon[i - 1] + each;
        this.lon[i] = l + TWO_PI * Math.round((want - l) / TWO_PI);
      }
    }
  }

  at(t: number): number {
    const u = (t - this.from) / this.step;
    const i = Math.max(0, Math.min(this.lon.length - 2, Math.floor(u)));
    return this.lon[i] + (u - i) * (this.lon[i + 1] - this.lon[i]);
  }
}

// -- What one pass can do ----------------------------------------------------------

/** Speed over that of a parabola that a burn at rp takes to capture from v-infinity, m/s: what a free capture would have to save. */
export const overEscape = (mu: number, vInf: number, rp: number): number => Math.sqrt(vInf * vInf + (2 * mu) / rp) - Math.sqrt((2 * mu) / rp);

export interface ApproachPass {
  moon: string;
  /** What the pass takes off the burn at the planet's closest approach, at the most, m/s. */
  saves: number;
  /** Speed relative to the moon, m/s. */
  speed: number;
}

/**
 * The most that one pass of a moon on the way in takes off the burn at closest approach rp (the same on the way out), at
 * v-infinity vInf: the moon on a circle, the approach in its plane and going round with it, the pass at the lowest safe
 * radius, on the best place of the moon's orbit. An upper limit for real passes, and close to what is flown.
 */
export function approachPass(s: MoonSystem, m: Moon, vInf: number, rp = s.rMin): ApproachPass {
  const e0 = (vInf * vInf) / 2;
  const burn = (energy: number) => Math.sqrt(2 * (energy + s.mu / rp));
  /** For the energy after the pass, the energy before it at the most. */
  const before = (energy: number): { energy: number; speed: number } | null => {
    const vt = (rp * burn(energy)) / m.a;
    const vr2 = 2 * (energy + s.mu / m.a) - vt * vt;
    if (!(vr2 > 0) || !(rp < m.a)) return null;
    const u = [-Math.sqrt(vr2), vt - m.speed];
    const w = Math.hypot(u[0], u[1]);
    const d = maxTurn(w, m.mu, m.rMin);
    const t = Math.max(...[d, -d].map((k) => u[0] * Math.sin(k) + u[1] * Math.cos(k)));
    return { energy: (w * w + m.speed * m.speed) / 2 + t * m.speed - s.mu / m.a, speed: w };
  };
  // What a pass changes hardly depends on the energy: a few rounds settle it.
  let after = e0;
  let speed = NaN;
  for (let k = 0; k < 40; k++) {
    const b = before(after);
    if (!b) return { moon: m.id, saves: 0, speed: NaN };
    speed = b.speed;
    after += e0 - b.energy;
  }
  return { moon: m.id, saves: Math.max(0, burn(e0) - burn(after)), speed };
}

/** Speed relative to a moon (sense as the ship's own) of the planetary orbit rp x ra where it crosses the moon's circle; NaN when it does not. */
export function crossingSpeed(mu: number, a: number, rp: number, ra: number, sense: 1 | -1 = 1): number {
  if (!(rp <= a && ra >= a)) return NaN;
  const p = (2 * rp * ra) / (rp + ra);
  return Math.sqrt(Math.max(0, (mu / a) * (3 - (2 * a) / (rp + ra) - 2 * sense * Math.sqrt(p / a))));
}

/** Speed after a burn at closest approach r to capture from speed w far away into an orbit up to ra: what the burn takes, m/s. */
export const insertionDv = (w: number, mu: number, r: number, ra: number): number => Math.sqrt(w * w + (2 * mu) / r) - Math.sqrt((2 * mu * ra) / (r * (r + ra)));


/** The moons whose orbits one between these distances crosses, or comes too near. */
export const crossed = (s: Pick<MoonSystem, 'bands'>, rp: number, ra: number): string[] => s.bands.filter((b) => ra > b.lo && rp < b.hi).map((b) => b.id);
