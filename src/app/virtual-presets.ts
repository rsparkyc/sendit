/**
 * Well-known orbits to load as the virtual orbit (#265). Pure: each is worked out from its body (GM, bulge, rotation, the
 * Sun's way across its sky), with the drift the virtual orbit has (virtual-orbit.ts driftOf), and is offered only where
 * there is such an orbit. What a preset leaves free is put where the launch reaches it without turning the plane.
 */
import type { V3 } from './orbit-elements';
import { driftOf, eccentric, orbitThrough, wrap360, type Pull, type VirtualOrbit } from './virtual-orbit';

const DEG = Math.PI / 180;
/** The inclination the bulge does not turn the periapsis at: sin² i = 4/5. */
export const CRITICAL_DEG = Math.asin(Math.sqrt(0.8)) / DEG;

/** A moon: how far out, and its sphere of influence, m. */
export interface Moon { a: number; soi: number }
/** An orbit between these distances is not one its body's moons soon spoil. */
export const clearOfMoons = (moons: readonly Moon[], rp: number, ra: number): boolean => moons.every((m) => m.a < rp - 3 * m.soi || m.a > ra + 3 * m.soi);

/** What the presets go by: a body, and what is around it at time t. Angles in its equator are as an ascending node's (planeBasis(pole)), degrees. */
export interface PresetPlace extends Pull {
  body: string;
  /** Reference radius and the top of the atmosphere above it, m; the farthest an orbit goes from the center (0: nowhere). */
  radius: number;
  air: number;
  reach: number;
  pole: V3;
  t: number;
  /** Its turning, rad/s about the pole (negative: the other way), and where its prime meridian is. */
  spin: number;
  meridianDeg: number;
  /** The mean Sun: where it is over the equator, how fast it goes round, rad/s, and the tilt of its path; null: not known. */
  sun: { angleDeg: number; rate: number; tiltDeg: number } | null;
  /** Its moons: how far out, and their spheres of influence, m. */
  moons: readonly Moon[];
  /** The plane to be in when nothing says otherwise: the launch's, or the craft's. */
  plane: { incDeg: number; raanDeg: number } | null;
  /** The node of a plane with that inclination the launch reaches from its site at its time, with another azimuth; null: none. */
  node(incDeg: number): number | null;
  /** The launch site's east longitude, degrees, and the altitude the launch goes to, m; null: no launch from here. */
  site: { lonDeg: number; altitude: number } | null;
}

/** A free choice of a preset, a number in its unit: km, degrees east, degrees or hours. */
export interface Choice { key: 'lon' | 'alt' | 'hour' | 'inc'; label: string; title: string; value: number }
export interface Preset {
  id: string;
  name: string;
  /** What it is, in a line. */
  about: string;
  choices: readonly Choice[];
}
type Values = Partial<Record<Choice['key'], number>>;

const rate = (p: PresetPlace, o: { rp: number; ra: number; incDeg: number }) => {
  const d = driftOf(o, p);
  return { round: Math.sqrt(p.gm / ((o.rp + o.ra) / 2) ** 3) + d.mean + d.peri, node: d.node };
};

/** The apoapsis with which an orbit goes round `times` for every turn of the body under its plane; `rp` null: one with the eccentricity `e`. */
function inStep(p: PresetPlace, times: number, incDeg: number, rp: number | null, e = 0): number {
  let a = Math.cbrt(p.gm / (times * p.spin) ** 2);
  const ra = () => (rp === null ? a * (1 + e) : 2 * a - rp);
  for (let k = 0; k < 30; k++) {
    if (!(ra() > 0)) return NaN;
    const r = rate(p, { rp: rp ?? a * (1 - e), ra: ra(), incDeg });
    a *= Math.cbrt((r.round / (times * (Math.abs(p.spin) - Math.sign(p.spin) * r.node))) ** 2);
  }
  return ra();
}

/** Radius of the orbit that stays over one place; null: there is none inside its sphere of influence, or a moon is in the way. */
export function stationaryRadius(p: PresetPlace): number | null {
  if (!p.spin) return null;
  const r = inStep(p, 1, p.spin > 0 ? 0 : 180, null);
  return r > p.radius + p.air && r < p.reach && clearOfMoons(p.moons, r, r) ? r : null;
}

/** The graveyard: so far above the stationary orbit, m. (The rule for retired satellites is 235 km and more for those the Sun's light pushes easily.) */
const GRAVEYARD = 300e3;
const TUNDRA_E = 0.25;

/** The Sun's path stands steeply on the equator, and its light comes from everywhere in turn: there is no angle to it to hold. */
export const steepSun = (tiltDeg: number): boolean => Math.abs(Math.cos(tiltDeg * DEG)) < 0.5;

/** The inclination at which the bulge turns the node of a circle of radius r with the Sun, degrees; null: at none. */
export function sunSyncInclination(p: PresetPlace, r: number): number | null {
  if (!p.sun || !p.j2 || steepSun(p.sun.tiltDeg) || r < (p.j2Radius ?? 0)) return null;
  const c = p.sun.rate / driftOf({ rp: r, ra: r, incDeg: 0 }, p).node;
  return Math.abs(c) <= 1 ? Math.acos(c) / DEG : null;
}

/** A round low altitude, m: clear of the air. */
function low(p: PresetPlace): number {
  const h = Math.max(0.06 * p.radius, 1.2 * p.air), step = h >= 175e3 ? 50e3 : h >= 50e3 ? 10e3 : 1e3;
  return Math.max(step, Math.round(h / step) * step);
}

const ALT = (m: number): Choice => ({ key: 'alt', label: 'Altitude, km', title: 'Above the surface', value: Math.round(m / 1000) });

/** The preset with these choices; null: there is no such orbit here. */
export function presetOrbit(p: PresetPlace, id: string, v: Values): VirtualOrbit | null {
  const orbit = (rp: number, ra: number, incDeg: number, raanDeg: number, argPeDeg = 0, nuDeg = 0): VirtualOrbit | null =>
    (rp > p.radius && ra >= rp && ra < p.reach && [incDeg, raanDeg, nuDeg].every(Number.isFinite)
      ? { body: p.body, pole: p.pole, rp, ra, incDeg, raanDeg: wrap360(raanDeg), argPeDeg, nuDeg: wrap360(nuDeg), epoch: p.t } : null);
  const node = (incDeg: number) => p.node(incDeg) ?? p.plane?.raanDeg ?? 0;
  // With nothing to go by: over the equator, the way the body turns.
  const plane = p.plane ?? { incDeg: p.spin < 0 ? 180 : 0, raanDeg: 0 };
  const r = p.radius + 1000 * (v.alt ?? NaN);
  /** Once round for each turn of the body, looping over a longitude: the craft is as far along as puts the loop there. */
  const loop = (incDeg: number, e: number, argPeDeg: number) => {
    const ra = p.spin > 0 && incDeg > 0 && incDeg <= 90 ? inStep(p, 1, incDeg, null, e) : NaN, rp = (ra * (1 - e)) / (1 + e), raan = node(incDeg);
    const o = rp > p.radius + p.air && clearOfMoons(p.moons, rp, ra) ? orbit(rp, ra, incDeg, raan, argPeDeg) : null;
    const M = wrap360(p.meridianDeg + (v.lon ?? NaN) - raan - argPeDeg);
    return o && Number.isFinite(M) ? { ...o, nuDeg: wrap360(trueOf(M, e)) } : null;
  };
  switch (id) {
    case 'stationary': {
      const s = stationaryRadius(p), at = p.meridianDeg + (v.lon ?? NaN);
      return s === null ? null : (p.spin > 0 ? orbit(s, s, 0, 0, 0, at) : orbit(s, s, 180, 0, 0, -at));
    }
    case 'inclined-sync': return loop(v.inc ?? NaN, 0, 0);
    case 'tundra': return loop(CRITICAL_DEG, TUNDRA_E, 270);
    case 'graveyard': {
      const s = stationaryRadius(p), g = s && s + GRAVEYARD;
      return g ? orbit(g, g, p.spin > 0 ? 0 : 180, 0) : null;
    }
    case 'sun-sync': {
      const i = sunSyncInclination(p, r);
      return i === null || !p.sun ? null : orbit(r, r, i, p.sun.angleDeg + 15 * ((v.hour ?? NaN) - 12));
    }
    case 'molniya': {
      const rp = p.radius + 600e3;
      return orbit(rp, inStep(p, 2, CRITICAL_DEG, rp), CRITICAL_DEG, node(CRITICAL_DEG), 270);
    }
    case 'semi-sync': {
      const a = inStep(p, 2, 55, null);
      return orbit(a, a, 55, node(55));
    }
    case 'transfer': {
      // Its apoapsis over the equator, where the plane is turned the cheapest.
      const s = stationaryRadius(p), at = p.radius + (p.site?.altitude ?? low(p));
      return s === null ? null : orbit(at, s, plane.incDeg, plane.raanDeg, 180);
    }
    case 'polar': return orbit(r, r, 90, node(90));
    case 'low': return orbit(r, r, plane.incDeg, plane.raanDeg);
  }
  return null;
}

/** The presets there are around a body, with what each starts from. */
export function presetsFor(p: PresetPlace): Preset[] {
  if (p.body === 'sun') return [];
  const earth = p.body === 'earth', h = low(p);
  const LON: Choice = { key: 'lon', label: 'Over longitude, °E', title: 'East longitude; west is negative', value: Math.round(p.site?.lonDeg ?? 0) };
  const all: Preset[] = [
    { id: 'stationary', name: earth ? 'Geostationary' : 'Stationary', about: 'stays over one place on the equator', choices: [LON] },
    { id: 'inclined-sync', name: earth ? 'Inclined geosynchronous' : 'Inclined synchronous', about: 'a figure eight over one longitude, once a day', choices: [LON, { key: 'inc', label: 'Inclination, °', title: 'How far north and south the figure eight goes', value: 55 }] },
    {
      id: 'sun-sync', name: 'Sun-synchronous', about: 'its plane keeps its angle to the Sun, so it passes at the same local time every day',
      choices: [ALT(earth ? 700e3 : h), { key: 'hour', label: 'Node at local time', title: 'Local solar time where it crosses the equator northward, as hours:minutes', value: 10.5 }],
    },
    { id: 'low', name: 'Low, circular', about: p.site ? "in the launch's own plane" : 'in your plane, if you are around this body', choices: [ALT(h)] },
    { id: 'polar', name: 'Low, polar', about: 'passes over both poles', choices: [ALT(h)] },
    { id: 'transfer', name: earth ? 'Geostationary transfer' : 'Stationary transfer', about: p.site ? "from the launch's altitude and plane up to the stationary orbit" : 'from a low orbit up to the stationary one', choices: [] },
    // These are what they are around Earth only.
    ...(earth ? [
      { id: 'tundra', name: 'Tundra', about: 'a day long, lingering over the north of one longitude: at 63.4° its periapsis does not turn', choices: [LON] },
      { id: 'semi-sync', name: 'Semi-synchronous (GPS)', about: 'twice round for every turn of Earth, at 55°', choices: [] },
      { id: 'molniya', name: 'Molniya', about: 'half a day long, lingering over the north: at 63.4° its periapsis does not turn', choices: [] },
      { id: 'graveyard', name: 'Graveyard', about: 'where geostationary satellites are retired to: 300 km above their orbit', choices: [] },
    ] : []),
  ];
  return all.filter((x) => presetOrbit(p, x.id, defaults(x)));
}
/** The true anomaly of a mean one, degrees. */
function trueOf(M: number, e: number): number {
  const E = eccentric(M * DEG, e);
  return (2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2))) / DEG;
}
export const defaults = (x: Preset): Values => Object.fromEntries(x.choices.map((c) => [c.key, c.value]));

/** A choice as text and back: hours as 10:30; NaN: not a number. */
export const choiceText = (k: Choice['key'], x: number): string => {
  if (k !== 'hour') return String(+x.toFixed(3));
  const m = Math.round(60 * x) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
export function choiceOf(k: Choice['key'], text: string): number {
  const s = text.replace(/,/g, '').replace('−', '-').trim(), c = k === 'hour' ? /^(\d{1,2}):(\d{2})$/.exec(s) : null;
  const x = c ? (Number(c[2]) < 60 ? Number(c[1]) + Number(c[2]) / 60 : NaN) : s ? Number(s) : NaN;
  return !Number.isFinite(x) || (k === 'lon' && Math.abs(x) > 360) || (k === 'inc' && !(x > 0 && x <= 90)) || (k === 'hour' && !(x >= 0 && x <= 24)) ? NaN : x;
}

/**
 * The mean Sun over a body's equator, from the Sun's state about its planet (`gm`: the two together): it goes round at a
 * steady rate where the Sun itself is up to a quarter of an hour early or late, as on a clock.
 */
export function meanSun(gm: number, rel: readonly number[], pole: readonly number[], t: number): PresetPlace['sun'] {
  const o = orbitThrough('', gm, pole, rel, t);
  if (!o) return null;
  const a = (o.rp + o.ra) / 2, e = (o.ra - o.rp) / (o.ra + o.rp), nu = o.nuDeg * DEG;
  const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
  const along = o.argPeDeg + (E - e * Math.sin(E)) / DEG, way = o.incDeg <= 90 ? 1 : -1;
  return { angleDeg: wrap360(o.raanDeg + way * along), rate: way * Math.sqrt(gm / a ** 3), tiltDeg: o.incDeg };
}
