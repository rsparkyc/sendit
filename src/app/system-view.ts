/**
 * How the Flyby chain tab shows and counts in the system it plans in (planning/system.ts): its bodies as the tab's parts take
 * them, the words and units for them, and the axes of the map of orbits. Everything follows from the body data. About
 * the Sun it is planets, AU and days; about Jupiter moons, thousands of km and hours.
 */
import { BODY_DATA } from './physics';
import { memberOf, systemOf, type Orbit, type RoutePlanet, type Scale, type System } from './planning-layer';
import { DAY } from './time';
import { fmtDay, plannerDate } from './timefmt';

export interface PickBody {
  id: string;
  name: string;
  /** State about the center at J2000, m and m/s. */
  helio: readonly number[];
}

/** A body on the map of orbits. `lines`: false for one that has no lines there: it is not worth a flyby, or its orbit is far out of the others' plane. */
export interface MapBody { id: string; name: string; gm: number; orbit: Orbit; lines?: boolean }

type Span = readonly [number, number];
/** Periapsis and apoapsis covered, m: every member, always, so that nothing but what is flown ever moves. */
export interface MapAxes { x: Span; y: Span }
/**
 * What the map of orbits is drawn with. `ticks`: in `unit`; `speed`: the system's, for the steps of v∞. `levels`: the v∞ a body
 * at distance `a` has lines for, km/s, where the usual ones will not do (moon-view.ts).
 */
export interface MapLook { axes: MapAxes; unit: Scale; ticks: readonly number[]; about: string; speed: number; levels?(a: number, large: boolean): number[] }

export interface SystemView {
  system: System;
  /** The center's id, as jobs take it. */
  central: string;
  /** The center in a sentence: "the Sun", "Jupiter". */
  about: string;
  noun: System['noun'];
  mu: number;
  tick: number;
  speed: number;
  picks: PickBody[];
  bodies: MapBody[];
  routeBodies: (RoutePlanet & { name: string })[];
  look: MapLook;
  /** How far either way of the departure dates are searched: the unit it is set in, that many ticks (`size`) long; to begin with, the least and the most. */
  range: { unit: 'years' | 'days'; size: number; usual: number; least: number; most: number };
  /** A length of time: "123 days", "31 h"; short: "123 d". */
  long(s: number, grouped?: boolean): string;
  short(s: number): string;
  /** An encounter's date, with the time of day where a day is long. */
  date(t: number): string;
  /** From here on a pass says nothing by its distance, m from the body's center. `hardly`: from here on it hardly turns. */
  far(id: string): number;
  hardly(id: string): number;
}

/** Names that take an article in a sentence. */
export const withArticle = (name: string): string => (/^(sun|moon)$/i.test(name) ? `the ${name}` : name);

const two = (x: number): number => Number(x.toPrecision(2));
/** Tick marks in AU; and for other units the figures of each power of ten. */
const AU_TICKS = [0.01, 0.02, 0.03, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 1, 1.5, 2, 3, 5, 10, 20, 50, 100, 200, 500];
const FIGURES = [1, 1.5, 2, 3, 5, 7];

/** The axes hold every member's lines: from about half the innermost's distance to somewhat beyond the outermost's, in round figures. */
export function lookOf(s: System): MapLook {
  const { distance: unit, members, center, speed } = s;
  const [first, last] = [members[0]?.a ?? unit.size, members[members.length - 1]?.a ?? unit.size].map((a) => a / unit.size);
  const at = (a: number, k: number) => two(a * k) * unit.size;
  const axes: MapAxes = { x: [at(first, 0.52), at(last, 1.31)], y: [at(first, 0.93), at(last, 1.57)] };
  const ticks = unit.unit === 'AU' ? AU_TICKS : [0, 1, 2, 3, 4].flatMap((p) => FIGURES.map((f) => f * 10 ** p));
  return { axes, unit, ticks, about: withArticle(center.name), speed };
}

const YEAR = 365.25;
const views = new Map<string, SystemView>();

/** The view of the system about a body (default: the one everything goes around). */
export function systemView(center?: string): SystemView {
  const system = systemOf(BODY_DATA, center);
  const { center: c, members, tick, speed, time, root } = system;
  const known = views.get(c.id);
  if (known) return known;
  const c0 = BODY_DATA.find((b) => b.id === c.id)!.state;
  const years = tick === DAY;
  const days = (y: number) => { const d = (y * YEAR * tick) / DAY; return d < 10 ? Math.round(d * 10) / 10 : Math.round(d); };
  const figure = (s: number) => (time.digits ? (s / time.size).toFixed(time.digits) : String(Math.round(s / time.size)));
  const soi = (id: string) => memberOf(system, id)?.soi ?? Infinity;
  const v: SystemView = {
    system, central: c.id, about: withArticle(c.name), noun: system.noun, mu: c.gm, tick, speed,
    picks: members.map((m) => ({ id: m.id, name: m.name, helio: BODY_DATA.find((b) => b.id === m.id)!.state.map((x, k) => x - c0[k]) })),
    bodies: members.map(({ id, name, gm, orbit, useful, flat }) => ({ id, name, gm, orbit, lines: useful && flat })),
    routeBodies: members.filter((m) => m.flat).map(({ id, name, gm, orbit: { rp, ra }, e, minRadius, useful }) => ({ id, name, gm, a: (rp + ra) / 2, e, minRadius, via: useful })),
    look: lookOf(system),
    range: years ? { unit: 'years', size: YEAR, usual: 2, least: 0.1, most: 10 } : { unit: 'days', size: DAY / tick, usual: days(2), least: days(0.1), most: days(10) },
    long: (s, grouped = false) => `${grouped ? Number(figure(s)).toLocaleString('en-US') : figure(s)} ${time.unit === 'd' ? 'days' : time.unit}`,
    short: (s) => `${figure(s)} ${time.unit}`,
    date: (t) => (tick < DAY ? plannerDate(t, false) : fmtDay(t)),
    far: (id) => (root ? 1e11 : soi(id)),
    hardly: (id) => (root ? 1e9 : soi(id)),
  };
  views.set(c.id, v);
  return v;
}
