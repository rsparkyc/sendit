/**
 * The map of orbits, without the page (pass-map.ts has that): its picture, what lies on it, and what a place on it is. The Tisserand Graph
 * of the Flyby chain tab and the tour of moons (moon-map.ts) are both this one. Every orbit about
 * the central body (the Sun, or another: system-view.ts) is a point, its periapsis across and its apoapsis up. Each planet has lines, in its color, of the orbits that meet it at
 * one v∞ (a Tisserand graph; the math is planning/tisserand.ts): where two planets' lines cross, an orbit goes between them. A flyby
 * keeps its v∞, so what it can do is one such line. The chain's legs are the orbits really flown, from their
 * Lambert or resonant solutions; the planets' lines are for circles in one plane.
 */
import { esc } from './dom';
import { systemView, type MapAxes, type MapBody, type MapLook, type SystemView } from './system-view';
import type { PlotLimits, PlotPoint, PlotView } from './plot-zoom';
import { bodyColor, CHAR, labeler, LINE, type Box } from './flyby-view';
import { arrivalLeast, ballisticPeriapsis, circular, curve, legPaths, meetingAt, onePass, orbitAt, orbitMeeting, orbitPeriod, passesNeeded, progradePumps, pumpAt, resonancePumps, turning, vInfAt, type ChainResult, type CurvePoint, type Meeting, type Orbit, type Ratio } from './planning-layer';

const DEG = 180 / Math.PI;

export type { MapBody };

export interface PassMapData {
  /** The stops, in order. */
  stops: readonly MapBody[];
  result: ChainResult;
  /** GM of the central body. */
  muSun: number;
  /** The flyby looked at (0-based stop; 0: the launch). */
  stop: number;
  /** Returns the editor can fly. */
  ratios: readonly Ratio[];
  /** Every planet there is to go to. */
  bodies: readonly MapBody[];
}

/** A return to the planet, on its line; how many passes it takes from the orbit the spacecraft arrives on. */
export interface Mark extends Ratio, CurvePoint { passes: number }

/**
 * Another planet that the line reaches, at the orbit that meets it slowest (of those in reach of one pass, if there are
 * any). `fastest`: the least v∞ there of the orbit that meets it fastest, of the same ones; `w` is the slowest's, m/s.
 */
export interface Target extends CurvePoint { id: string; name: string; w: number; fastest: number; passes: number;
  /** Of several orbits to one planet, which. */
  nth?: number }

export interface Pass {
  /** The first stop: no flyby, and the launch can leave in any direction. */
  launch: boolean;
  at: Meeting;
  w: number;
  crank: number;
  gm: number;
  minRadius: number;
  /** Pump angle on arrival, and those one pass can leave at. */
  pump: number;
  reach: [number, number];
  /** Every closed orbit with this v∞, and the ones in reach of one pass. */
  all: CurvePoint[];
  near: CurvePoint[];
  marks: Mark[];
  targets: Target[];
}

export interface PassScene {
  /** Null: no flyby at that stop, or a leg next to it has no solution. */
  pass: Pass | null;
  /** (`ra` is Infinity for a leg that escapes the central body; null: no solution.) */
  legs: (Orbit | null)[];
  /** What the pass between each leg and the next goes through; empty: not known. */
  turns?: Orbit[][];
}

const size = (v: readonly number[]) => Math.hypot(v[0], v[1], v[2]);

export function passScene(d: PassMapData): PassScene {
  const { result: r, muSun: mu, stops, stop } = d;
  const legs = legPaths(r, mu);
  const launch = stop === 0;
  const f = r.flybys[stop - 1];
  const [vInf, speed] = launch ? [r.departureVInf, size(r.departureVInf)] : [f?.vInfIn, f?.vInfInMag];
  let pass: Pass | null = null;
  if (vInf && Number.isFinite(speed) && speed > 0) {
    const at = { r: r.states[stop].slice(0, 3), v: r.states[stop].slice(3, 6) };
    pass = passFrom(at, meetingAt(at, vInf), { launch, body: stops[stop], minRadius: launch ? 0 : f.minRadius, mu, ratios: d.ratios, bodies: d.bodies });
  }
  const turns = r.flybys.map((y, i) => (y.vInfIn && y.vInfOut ? turning({ r: r.states[i + 1].slice(0, 3), v: r.states[i + 1].slice(3, 6) }, y.vInfIn, y.vInfOut, mu) : []));
  return { pass, legs, turns };
}

/** What a pass of `body` can do that comes with this v∞, pump and crank angle, where and as fast as the body then is. */
export function passFrom(at: Meeting, { w, pump, crank }: { w: number; pump: number; crank: number }, d: { launch: boolean; body: MapBody; minRadius: number; mu: number; ratios: readonly Ratio[]; bodies: readonly MapBody[] }): Pass {
  const { launch, minRadius, mu } = d;
  const { gm } = d.body;
  const reach: [number, number] = launch ? [0, Math.PI] : onePass(w, pump, gm, minRadius);
  const passes = (to: number) => (launch ? 1 : passesNeeded(w, pump, to, gm, minRadius));
  const all = curve(at, w, crank, mu, 0, Math.PI, 180);
  const near = launch ? all : curve(at, w, crank, mu, ...reach, 60);
  return {
    launch, at, w, crank, gm, minRadius, pump, reach, all, near,
    // (A return needs an orbit to arrive on: from the launch there is none.)
    marks: launch ? [] : resonancePumps(at, w, mu, d.ratios).flatMap((q) => {
      const o = orbitAt(at, w, q.pump, crank, mu);
      return o ? [{ ...q, ...o, passes: passes(q.pump) }] : [];
    }),
    targets: d.bodies.flatMap((b) => {
      if (b.id === d.body.id || b.lines === false) return [];
      const [one, more] = [target(near, b.orbit, mu), target(all, b.orbit, mu)];
      const t = one ?? more;
      // (Within reach of one pass or not is about the orbits that get there at all, not about the slowest.)
      const from = one || !more ? 1 : Math.min(...all.filter((o) => arrivalLeast(o, b.orbit, mu, 2)).map((o) => passes(o.pump)));
      return t ? [{ ...t, id: b.id, name: b.name, passes: from }] : [];
    }),
  };
}

/** Of a line's orbits the one that meets a planet slowest, and how fast others may; null when none comes that far. */
function target(line: readonly CurvePoint[], planet: Orbit, mu: number): (CurvePoint & { w: number; fastest: number }) | null {
  let best: (CurvePoint & { w: number }) | null = null;
  let fastest = 0;
  for (const o of line) {
    // (Few places on the planet's ellipse: this is done on every frame of a drag, for every planet.)
    const least = arrivalLeast(o, planet, mu, 6)?.least;
    if (least === undefined) continue;
    if (!best || least < best.w) best = { ...o, w: least };
    fastest = Math.max(fastest, least);
  }
  return best && { ...best, fastest };
}

/** What leaving a pass at a pump angle means. */
export interface PassInfo {
  pump: number;
  orbit: Orbit;
  period: number;
  /** The return it is, when it is one (a mark was pointed at). */
  mark: Mark | null;
  /** The planet it goes to, when that was pointed at. */
  target: Target | null;
  passes: number;
  /** Periapsis radius of the pass, m, when one is enough. */
  rp: number;
}

export function passInfo(p: Pass, pump: number, mu: number): PassInfo | null {
  const orbit = orbitAt(p.at, p.w, pump, p.crank, mu);
  if (!orbit) return null;
  return {
    pump, orbit, period: orbitPeriod(orbit, mu), mark: p.marks.find((m) => Math.abs(m.pump - pump) < 1e-9) ?? null,
    target: p.targets.find((t) => Math.abs(t.pump - pump) < 1e-9) ?? null,
    passes: p.launch ? 1 : passesNeeded(p.w, p.pump, pump, p.gm, p.minRadius), rp: ballisticPeriapsis(p.w, p.gm, Math.abs(pump - p.pump)),
  };
}

/** A planet an orbit meets: its v∞ there, m/s, with the planet on a circle in the same plane. (None for a path that escapes: how fast it goes is not in its two distances.) */
export interface Meet { id: string; name: string; a: number; w: number }

/** From the central body, taking a planet's orbit for a circle, m. */
export const distance = (b: MapBody): number => (b.orbit.rp + b.orbit.ra) / 2;

export const meets = (o: Orbit, bodies: readonly MapBody[], mu: number): Meet[] => bodies.flatMap((b) => {
  if (b.lines === false || !Number.isFinite(o.ra)) return [];
  const a = distance(b);
  const w = vInfAt(o, a, mu);
  return w === null ? [] : [{ id: b.id, name: b.name, a, w }];
});

/** How a pass (or the launch) stands to an orbit that meets its planet at `m`: the v∞ it would need, and with the one it has how many passes it takes (null: it has another v∞, by more than `NEAR`, times the system's `speed`). */
const NEAR = 250;
export function reachOf(p: Pass, m: Meet, o: Orbit, mu: number, speed = 1): { need: number; passes: number | null } {
  return { need: m.w, passes: Math.abs(m.w - p.w) > NEAR * speed ? null : p.launch ? 1 : passesNeeded(p.w, p.pump, pumpAt(o, m.a, mu), p.gm, p.minRadius) };
}

// -- The picture --------------------------------------------------------------------

type Span = readonly [number, number];
/** The map's size, px, the rectangle of its axes, the whole of what they can show, and what they show now (`speedOf` the distances). */
export interface MapFrame { w: number; h: number; l: number; t: number; r: number; b: number; look: MapLook; view: PlotView }
/**
 * Where a distance is on an axis. Even steps are even steps of the speed at that distance (1/√r): the planets from Mercury to
 * Mars have two thirds of the map, where a logarithm gives them a third, and lines of even v∞ steps are about evenly apart.
 */
const speedOf = (v: number) => -1 / Math.sqrt(v);
const distanceAt = (s: number) => 1 / s ** 2;
/** An orbit's place on the axes. */
export const placeOf = (o: Orbit): PlotPoint => ({ x: speedOf(o.rp), y: speedOf(o.ra) });
const wholes = new WeakMap<MapAxes, PlotView>();
/** The whole map. */
export function wholeView({ axes }: { axes: MapAxes }): PlotView {
  const known = wholes.get(axes);
  if (known) return known;
  const span = ([lo, hi]: Span): Span => [speedOf(lo), speedOf(hi)];
  const v = { x: span(axes.x), y: span(axes.y) };
  wholes.set(axes, v);
  return v;
}
/** How many times closer than the whole map it can be zoomed: the numbers on the axes have three figures then. */
const CLOSEST = 40;
export function mapLimits(look: { axes: MapAxes }): PlotLimits {
  const axis = ([lo, hi]: Span) => ({ lo, hi, min: (hi - lo) / CLOSEST, max: hi - lo });
  const { x, y } = wholeView(look);
  return { x: axis(x), y: axis(y) };
}
/** From this on it counts as zoomed. */
export const ZOOMED = 1.01;
/** How many times closer than the whole map it is. */
export function zoomOf({ look, view }: Pick<MapFrame, 'look' | 'view'>): number {
  const all = wholeView(look);
  const k = (a: Span, b: Span) => (a[1] - a[0]) / (b[1] - b[0]);
  return Math.sqrt(k(all.x, view.x) * k(all.y, view.y));
}
/** `look`: the system's (system-view.ts; default: the one about the body everything goes around). */
export const mapFrame = (w: number, h: number, look = systemView().look, view = wholeView(look)): MapFrame => ({ w, h, l: labelRoom(look), t: 6, r: w - 8, b: h - 34, look, view });
const tickText = (v: number): string => (v < 1e4 ? String(v) : v.toLocaleString('en-US'));
/** What the title and the longest number take at the left: four figures (zoomed in there is 0.75), more for thousands of km. */
const labelRoom = ({ ticks, unit, axes }: MapLook): number => Math.round(20 + CHAR * Math.max(4, ...ticks.filter((v) => v * unit.size >= axes.y[0] && v * unit.size <= axes.y[1]).map((v) => tickText(v).length)));

/** A distance from the center in the look's unit, without it. */
function far({ unit }: MapLook, r: number): string {
  const v = r / unit.size;
  return unit.digits === 2 ? (v < 9.95 ? v.toFixed(2) : v.toFixed(1)) : v < 99.5 && unit.digits ? v.toFixed(1) : Math.round(v).toLocaleString('en-US');
}
/** An orbit by its distances from the center: "0.79 × 9.2 million km"; `bare`: without the unit. */
export const orbitSize = (look: MapLook, o: Orbit, bare = false): string => `${far(look, o.rp)} × ${far(look, o.ra)}${bare ? '' : ` ${look.unit.unit}`}`;
/** A path that escapes, in numbers. */
export const escapeSize = (look: MapLook, { rp }: Pick<Orbit, 'rp'>): string => `Closest to ${look.about} ${far(look, rp)} ${look.unit.unit}, no farthest point`;

/** The v∞ at the bodies an orbit meets: of four at the most, those in `first` before others, in its order. */
export function speedsText(met: readonly Meet[], first: readonly string[], noun: string): string {
  if (!met.length) return `Meets no ${noun}`;
  const rank = (m: Meet) => (first.includes(m.id) ? first.indexOf(m.id) : first.length);
  const said = [...met].sort((a, b) => rank(a) - rank(b)).slice(0, 4);
  return `v∞ ${met.filter((m) => said.includes(m)).map((m) => `${m.name} ${(m.w / 1e3).toFixed(1)}`).join(', ')} km/s${met.length > 4 ? `, and ${met.length - 4} more` : ''}`;
}

/** Whether an orbit is on the map; `onMap`: on the one about the body everything goes around. */
export const onLook = (o: Orbit, { axes: AXES }: { axes: MapAxes }): boolean => o.rp >= AXES.x[0] && o.rp <= AXES.x[1] && o.ra >= AXES.y[0] && o.ra <= AXES.y[1];
export const onMap = (o: Orbit): boolean => onLook(o, systemView().look);

/** Which way an orbit is off the whole map, on the picture: -1 left or up, 1 right or down, 0 neither. */
export type Way = readonly [-1 | 0 | 1, -1 | 0 | 1];
export const offWay = ({ rp, ra }: Orbit, { axes: { x, y } }: { axes: MapAxes }): Way => [rp < x[0] ? -1 : rp > x[1] ? 1 : 0, ra > y[1] ? -1 : ra < y[0] ? 1 : 0];
/** The place on the whole map that is nearest to an orbit: its own, or one at the edge. */
export const nearestOn = ({ rp, ra }: Orbit, { axes: { x, y } }: { axes: MapAxes }): Orbit => ({ rp: Math.max(x[0], Math.min(x[1], rp)), ra: Math.max(y[0], Math.min(y[1], ra)) });
/** Why an orbit is off the whole map, in words; '': it is on it. */
export function offText(o: Orbit, look: MapLook): string {
  const [across, up] = offWay(o, look);
  if (!across && !up) return '';
  const closer = across < 0 || up > 0;
  if (!Number.isFinite(o.ra)) return `Off the map: ${closer ? 'closer in, and ' : ''}it leaves ${look.about}’s pull`;
  return `Off the map: ${closer && (across > 0 || up < 0) ? 'closer in and farther out' : `${closer ? 'closer to' : 'farther from'} ${look.about}`} than it goes`;
}

/** Whether an orbit is in what the map shows now. */
export function inFrame(o: Orbit, { view: { x, y } }: Pick<MapFrame, 'view'>): boolean {
  const p = placeOf(o);
  return p.x >= x[0] && p.x <= x[1] && p.y >= y[0] && p.y <= y[1];
}

/** Between a value and its place, px. */
export function mapScale(f: MapFrame): { x: (v: number) => number; y: (v: number) => number; orbit: (px: number, py: number) => Orbit | null } {
  const { x: X, y: Y } = f.view;
  const part = (v: number, [lo, hi]: Span) => (speedOf(v) - lo) / (hi - lo);
  const back = (q: number, [lo, hi]: Span) => distanceAt(lo + q * (hi - lo));
  return {
    x: (v) => f.l + part(v, X) * (f.r - f.l),
    y: (v) => f.b - part(v, Y) * (f.b - f.t),
    orbit: (px, py) => {
      if (px < f.l || px > f.r || py < f.t || py > f.b) return null;
      const o = { rp: back((px - f.l) / (f.r - f.l), X), ra: back((f.b - py) / (f.b - f.t), Y) };
      return o.rp <= o.ra ? o : null;
    },
  };
}

const FIGURES = [5, 2, 1];
/** The longest of 1, 2, 5 times a power of ten that is no longer than `m`. */
function roundStep(m: number): number {
  const p = 10 ** Math.floor(Math.log10(m) + 1e-9);
  return FIGURES.find((k) => k * p <= m * (1 + 1e-9))! * p;
}
const clean = (v: number) => Number(v.toPrecision(10));

/** Where an axis has its marks, in the look's unit: the look's own; zoomed in to fewer than `TICKS` of them, even steps. */
const TICKS = 5;
export function ticksFor(f: Pick<MapFrame, 'look' | 'view'>, axis: 'x' | 'y'): readonly number[] {
  const { ticks, unit } = f.look;
  if (zoomOf(f) < ZOOMED) return ticks;
  const [lo, hi] = f.view[axis].map((s) => distanceAt(s) / unit.size);
  const own = ticks.filter((v) => v >= lo && v <= hi);
  if (own.length >= TICKS) return own;
  const step = roundStep((hi - lo) / (TICKS - 1));
  const first = Math.ceil(lo / step - 1e-9);
  return Array.from({ length: Math.floor(hi / step + 1e-9) - first + 1 }, (_, i) => clean((first + i) * step));
}

/** From this width and height on there is room for more lines, px: the map enlarged, in any font. */
const LARGE = [400, 260] as const;
export const isLarge = (f: MapFrame) => f.w >= LARGE[0] && f.h >= LARGE[1];
/** The v∞ a planet has lines for, km/s: fewer on a small map, and where a planet's lines are close together. */
function levelsOf(a: number, mu: number, speed: number, large: boolean): number[] {
  // (The faster it goes around, the more: up to Mars, Jupiter and Saturn, about the Sun.)
  const v = Math.sqrt(mu / a) / speed;
  const [step, n] = large ? [2, v > 17.2e3 ? 7 : v > 11.25e3 ? 5 : v > 7.7e3 ? 3 : 2] : [3, v > 17.2e3 ? 4 : v > 11.25e3 ? 3 : v > 7.7e3 ? 2 : 1];
  return Array.from({ length: n }, (_, i) => Number(((i + 1) * step * speed).toPrecision(6)));
}

/** Zoomed in this much there are more lines, but of one body no more than one for so many px of the map's height, and never more than `MOST`. */
const FINER = 1.5, APART = 32, MOST = 16;
/**
 * The v∞ a body has lines for where the map is zoomed to, km/s: in finer steps, into which the usual ones go, so that those stay. Only
 * those that can be in view, as far as they are asked for anywhere on the map or beyond.
 */
function levelsIn(a: number, mu: number, f: MapFrame, usual: number[]): number[] {
  const zoom = zoomOf(f), room = Math.max(5, Math.min(MOST, Math.round((f.b - f.t) / APART)));
  if (zoom < FINER || !usual.length) return usual;
  let [least, most] = [Infinity, 0];
  const N = 8;
  // The orbits in view that come to the body at all: no closer than it at their farthest, no farther at their closest.
  const { x, y } = f.view, own = speedOf(a);
  const [x0, x1, y0, y1] = [x[0], Math.min(x[1], own), Math.max(y[0], own), y[1]];
  if (x0 >= x1 || y0 >= y1) return [];
  for (let i = 0; i <= N; i++) for (let k = 0; k <= N; k++) {
    const o = { rp: distanceAt(x0 + ((x1 - x0) * i) / N), ra: distanceAt(y0 + ((y1 - y0) * k) / N) };
    const w = vInfAt(o, a, mu);
    if (w === null) continue;
    least = Math.min(least, w / 1e3);
    most = Math.max(most, w / 1e3);
  }
  if (most <= 0) return [];
  const coarsest = usual[0];
  /** The usual steps are so many of these. */
  const whole = (step: number) => Math.abs(coarsest / step - Math.round(coarsest / step)) < 1e-6;
  let step = coarsest;
  for (let to = roundStep(coarsest); to > (coarsest / zoom) * 0.7; to = roundStep(to * 0.99)) if (whole(to)) step = to;
  // (What is between two of the places looked at can be a little more.)
  const many = (s: number) => Math.ceil(most / s) - Math.floor(least / s) + 1;
  while (many(step) > room && step < coarsest) {
    let to = step;
    do to = to * 1.01 >= coarsest ? coarsest : roundStep(to * 2.51); while (to < coarsest && !whole(to));
    // (Half of it where no round step is between: 2.5 of 5.)
    step = to >= coarsest && step < coarsest / 2 ? coarsest / 2 : Math.min(coarsest, to);
  }
  const first = Math.max(1, Math.floor(least / step));
  return Array.from({ length: Math.min(room + 2, Math.ceil(most / step) - first + 1) }, (_, i) => Number(((first + i) * step).toPrecision(6)));
}

interface PlanetLines { id: string; name: string; a: number; lines: { level: number; pts: CurvePoint[] }[] }
/** Two planets' lines, and the orbit where they cross. */
export interface Cross { ids: [string, string]; levels: [number, number]; orbit: Orbit }

/** Every planet's lines, and where they cross, for a map of a size and what it is zoomed to. */
export interface Graph { large: boolean; mu: number; planets: PlanetLines[]; crosses: Cross[] }

/**
 * The pump angles of the line of a body on a circle of radius `a` at v∞ `w`, m/s. Only orbits that go around as the body does: the
 * map cannot tell others from them, and all it says of a place is of those. (Its ends are a parabola and, where it goes that far, a
 * fall into the center: just short of them.)
 */
function lineRange(a: number, w: number, mu: number): [number, number] | null {
  const range = progradePumps(Math.sqrt(mu / a), w);
  return range && [range[0] && range[0] + 1e-6, range[1] < Math.PI ? range[1] - 1e-3 : Math.PI];
}

export function graph(bodies: readonly MapBody[], mu: number, f: MapFrame): Graph {
  const large = isLarge(f), zoomed = zoomOf(f) >= ZOOMED;
  const planets = bodies.filter((b) => b.lines !== false).map((b): PlanetLines => {
    const a = distance(b);
    return { id: b.id, name: b.name, a, lines: levelsIn(a, mu, f, f.look.levels?.(a, large) ?? levelsOf(a, mu, f.look.speed, large)).map((level) => {
      if (zoomed) return { level, pts: bodyLine(a, level * 1e3, mu, f) };
      const range = lineRange(a, level * 1e3, mu);
      return { level, pts: range ? curve(circular(a, mu), level * 1e3, 0, mu, ...range, 72) : [] };
    }) };
  });
  const crosses: Cross[] = [];
  planets.forEach((p, i) => planets.slice(i + 1).forEach((q) => {
    for (const { level: v } of p.lines) for (const { level: w } of q.lines) {
      const orbit = orbitMeeting(p.a, v * 1e3, q.a, w * 1e3, mu);
      if (orbit && onLook(orbit, f.look)) crosses.push({ ids: [p.id, q.id], levels: [v, w], orbit });
    }
  }));
  return { large, mu, planets, crosses };
}

/** A line is split until it is this near its curve, and no piece in view is longer, px. */
const BEND = 0.15, PIECE = 24;
/**
 * The orbits that meet a body on a circle of radius `a` at v∞ `w`, m/s (`lineRange`): a line for this map, smooth at its
 * size. (Even steps of the pump angle are far apart where the line comes close to the center.) Drawn anew as the pointer moves, so it
 * has more points only where it bends and is in view.
 */
export function bodyLine(a: number, w: number, mu: number, f: MapFrame): CurvePoint[] {
  const range = lineRange(a, w, mu);
  return range ? smoothLine(circular(a, mu), w, 0, range, mu, f, 16) : [];
}

/** What a pass can do, as smooth: its line, and the part of it one pass gets to. The map as a whole has them as they were made. */
export function passLines(p: Pass, mu: number, f: MapFrame, piece = PIECE): Pick<Pass, 'all' | 'near'> {
  if (zoomOf(f) < ZOOMED) return p;
  const fine = (pts: readonly CurvePoint[]) => (pts.length ? smoothLine(p.at, p.w, p.crank, [pts[0].pump, pts[pts.length - 1].pump], mu, f, 64, piece) : []);
  return { all: fine(p.all), near: fine(p.near) };
}

/** `n`: into how many parts it is taken to begin with. */
function smoothLine(at: Meeting, w: number, crank: number, [lo, hi]: readonly [number, number], mu: number, f: MapFrame, n: number, piece = PIECE): CurvePoint[] {
  const { x, y } = mapScale(f);
  type At = { o: CurvePoint; x: number; y: number };
  const point = (pump: number): At | null => {
    const o = orbitAt(at, w, pump, crank, mu);
    return o && o.rp > 0 ? { o: { pump, ...o }, x: x(o.rp), y: y(o.ra) } : null;
  };
  const out: CurvePoint[] = [];
  const to = (p: At, q: At, splits: number): void => {
    // (Both ends off the map on one side: nothing between them shows, as the line only rises.)
    const hidden = Math.max(p.x, q.x) < f.l || Math.min(p.x, q.x) > f.r || Math.max(p.y, q.y) < f.t || Math.min(p.y, q.y) > f.b;
    const m = hidden || !splits ? null : point((p.o.pump + q.o.pump) / 2);
    if (m) {
      const [dx, dy] = [q.x - p.x, q.y - p.y], long = Math.hypot(dx, dy);
      if (long > piece || Math.abs(dx * (m.y - p.y) - dy * (m.x - p.x)) > BEND * long) {
        to(p, m, splits - 1);
        to(m, q, splits - 1);
        return;
      }
    }
    out.push(q.o);
  };
  let last: At | null = null;
  for (let i = 0; i <= n; i++) {
    const p = point(lo + ((hi - lo) * i) / n);
    if (p && last) to(last, p, 12);
    else if (p) out.push(p.o);
    last = p ?? last;
  }
  return out;
}

const fx = (v: number) => v.toFixed(1);
const DARK = '#0b0f18';
const open = (cls: string, f: MapFrame, more: string) => `<svg class="${cls}" viewBox="0 0 ${f.w} ${f.h}" width="${f.w}" height="${f.h}" ${more} xmlns="http://www.w3.org/2000/svg">`;
const label = (px: number, py: number, t: string, cls = '', more = '') => `<text x="${fx(px)}" y="${fx(py)}" class="lbl ${cls}" ${more}>${t}</text>`;
const overlaps = (b: Box, all: readonly Box[]): boolean => all.some((t) => b.x < t.x + t.w && t.x < b.x + b.w && b.y < t.y + t.h && t.y < b.y + b.h);
const clipFor = (f: MapFrame) => `<rect x="${f.l}" y="${f.t}" width="${fx(f.r - f.l)}" height="${fx(f.b - f.t)}"/>`;

/**
 * What does not move while a dot is dragged: the axes and the planets' lines, those of `strong` clear and with their v∞ written
 * on them, the others faint. `taken`: where its texts are, for the labels over it. `keep`: where none may be. `id`: this map's own
 * on the page.
 */
export function graphSvg(g: Graph, f: MapFrame, strong: ReadonlySet<string>, id = 'pl-map', keep: readonly Box[] = []): { svg: string; taken: Box[] } {
  const { x, y } = mapScale(f);
  const { unit, about } = f.look;
  const out = [open('pl-graph', f, 'aria-hidden="true"')];
  out.push(`<clipPath id="${id}-lines">${clipFor(f)}</clipPath>`);
  // (No orbit is closer to the center at its farthest than at its closest.)
  const edge = Array.from({ length: 97 }, (_, i) => f.l + (i * (f.r - f.l)) / 96).map((px) => `${fx(px)},${fx(Math.max(f.t, Math.min(f.b, y(distanceAt(f.view.x[0] + ((px - f.l) / (f.r - f.l)) * (f.view.x[1] - f.view.x[0]))))))}`);
  out.push(`<path d="M${f.l},${f.b}L${edge.join('L')}L${f.r},${f.b}Z" fill="#8b93a5" fill-opacity="0.1"/>`);
  out.push(clipFor(f).replace('/>', ' fill="none" stroke="#3a4256"/>'));
  let last = -Infinity;
  for (const v of ticksFor(f, 'x')) {
    const px = x(v * unit.size);
    if (px < f.l - 1 || px > f.r) continue;
    out.push(`<path d="M${fx(px)},${f.b}v4" stroke="#889"/>`);
    const tw = tickText(v).length * CHAR;
    if (px - tw / 2 < last + 6 || px + tw / 2 > f.w) continue;
    out.push(label(px, f.b + 15, tickText(v), 'dim', 'text-anchor="middle"'));
    last = px + tw / 2;
  }
  last = Infinity;
  for (const v of ticksFor(f, 'y')) {
    const py = y(v * unit.size);
    if (py < f.t || py > f.b) continue;
    out.push(`<path d="M${f.l},${fx(py)}h-4" stroke="#889"/>`);
    // (No longer than there is room for: closest in, some have more figures.)
    if (py > last - LINE || tickText(v).length * CHAR > f.l - 19) continue;
    out.push(label(f.l - 6, py + 4, tickText(v), 'dim', 'text-anchor="end"'));
    last = py;
  }
  out.push(label((f.l + f.r) / 2, f.h - 5, `Closest to ${about}, ${unit.unit}`, '', 'text-anchor="middle"'));
  const up = `Farthest from ${about}, ${unit.unit}`;
  if (f.b - f.t > up.length * CHAR) out.push(label(0, 0, up, '', `text-anchor="middle" transform="translate(11,${fx((f.t + f.b) / 2)}) rotate(-90)"`));

  const path = (pts: readonly Orbit[]) => pts.map((o, i) => `${i ? 'L' : 'M'}${fx(x(o.rp))},${fx(y(o.ra))}`).join('');
  out.push(`<g clip-path="url(#${id}-lines)">`);
  for (const clear of [false, true]) for (const p of g.planets) {
    if (strong.has(p.id) !== clear) continue;
    for (const { level, pts } of p.lines) out.push(`<path class="pl-planet-line" data-body="${p.id}" data-level="${level}" data-strong="${clear}" d="${path(pts)}" fill="none" stroke="${bodyColor(p.id)}" stroke-opacity="${clear ? 0.8 : 0.32}"/>`);
  }
  out.push('</g>');
  const spots: Box[] = [];
  const free = (b: Box): boolean => {
    if (b.x < f.l + 1 || b.x + b.w > f.r - 1 || b.y < f.t + 1 || b.y + b.h > f.b - 1) return false;
    if (overlaps(b, spots) || overlaps(b, keep)) return false;
    spots.push(b);
    return true;
  };
  const write = (t: string, px: number, py: number, color: string, cls: string): boolean => {
    const w = t.length * CHAR;
    if (!free({ x: px - w / 2, y: py - LINE / 2, w, h: LINE })) return false;
    out.push(label(px - w / 2, py + 4, t, cls, `style="fill:${color}"`));
    return true;
  };
  // Each planet's name by where all its lines begin: the circle it is on itself. It is below that, where there are no orbits, and as
  // far down as it takes for the outer ones (they begin close together, so from the farthest in).
  const downward = [...Array.from({ length: 48 }, (_, i) => 7 + 3 * i), 4, 1, -2, -5];
  for (const p of [...g.planets].sort((a, b) => b.a - a.a)) {
    const [px, py] = [x(p.a), y(p.a)];
    const w = (p.name.length * CHAR) / 2;
    if (!inFrame({ rp: p.a, ra: p.a }, f)) {
      // Zoomed in elsewhere: on one of its lines, from the fastest one, which a pass is on least often.
      const lines = p.lines.map(({ pts }) => pts.filter((o) => inFrame(o, f))).filter((pts) => pts.length > 1);
      lines.reverse().some((pts) => [0.5, 0.65, 0.35, 0.8, 0.2].some((q) => { const o = pts[Math.round(q * (pts.length - 1))]; return write(p.name, x(o.rp), y(o.ra), bodyColor(p.id), 'pl-planet-name'); }));
      continue;
    }
    for (const dy of downward) if (write(p.name, Math.min(px + w + 5, f.r - 2 - w), py + dy, bodyColor(p.id), 'pl-planet-name')) break;
  }
  // Their v∞, on the lines: at the lower left end, at the upper one, or on the way. (Clear lines first, so that they get the room.)
  for (const p of [...g.planets].sort((a, b) => Number(strong.has(b.id)) - Number(strong.has(a.id)))) {
    if (!strong.has(p.id) && !g.large) continue;
    for (const { level, pts } of p.lines) {
      const seen = pts.filter((o) => inFrame(o, f));
      for (const q of [0.97, 0.85, 0.03, 0.72, 0.15, 0.6, 0.45, 0.3]) {
        const o = seen[Math.round(q * (seen.length - 1))];
        if (o && write(String(level), x(o.rp), y(o.ra), bodyColor(p.id), `pl-level${strong.has(p.id) ? '' : ' faint'}`)) break;
      }
    }
  }
  out.push('</svg>');
  return { svg: out.join(''), taken: spots };
}

/** What the map is of: a system, with the axes and units it is shown in (the tour of moons has its own). */
export type MapSystem = Pick<SystemView, 'about' | 'noun' | 'mu' | 'bodies' | 'look'>;

/** Something on the map to point at. */
export interface MapPoint {
  /** What it is, the same whenever the map is drawn anew: 'return:3:4', 'body:venus', 'leg:2'. */
  key: string;
  orbit: Orbit;
  shape: 'dot' | 'diamond' | 'badge';
  color: string;
  /** From its middle to its edge, px. */
  size: number;
  /** Not to be had: out of reach of one pass, or a dead end. */
  hollow?: boolean;
  /** Its edge is dark: a white dot, or an orbit that was flown. */
  dark?: boolean;
  /** Beside it where there is room; in it, in a badge. */
  label?: string;
  /** A click does something. */
  takes?: boolean;
  /** Its place on `main`'s line: the pump angle, rad. */
  pump?: number;
  /** The body it leads to and the least v∞ there, m/s: pointed at, it has that line, and the part of `main`'s that gets there. */
  to?: { id: string; w: number };
  /** It lies under all others, and is only pointed at where there is none: where the player is, which another point may be at too. */
  under?: boolean;
  /** Drawn faintly: it is there to compare with. */
  faint?: boolean;
  /** Where its orbit is off the whole map, it lies at the edge, with an arrow that way (`laid`). Else such a point is not there. */
  edge?: boolean;
  /** Its class in the drawing, and what is said of it there. */
  cls: string;
  data?: Readonly<Record<string, string | number>>;
}

/** A pass, from the orbit it is met on to the one it is left on, in the color of its body. `by`: the orbits between, the first and last as good as its ends; else it is straight. `planned`: not flown, or only a comparison: dashed, without a direction. */
export interface MapWay { from: Orbit; to: Orbit; color: string; planned?: boolean; by?: readonly Orbit[] }

/** What lies over the bodies' lines. */
export interface MapLayers {
  /** The picture in a sentence. */
  alt: string;
  /** Bodies whose lines are clear, and the one whose crossings come first. */
  strong: ReadonlySet<string>;
  home?: string;
  /** The likeliest first: of two at one place that one is meant, and it is drawn over the others (`fromTop`). */
  points: readonly MapPoint[];
  /** What passes can do; `whole`: with the orbits beyond one pass. */
  passes: readonly { pass: Pass; color: string; whole: boolean }[];
  /** The one of them the arrow keys follow. */
  main?: Pass | null;
  /** From orbit to orbit, in order. */
  ways?: readonly MapWay[];
  /** An apoapsis, or an orbit. */
  goal?: { ra: number } | { at: Orbit } | null;
  /** Key of the point that is picked out elsewhere on the page. */
  aimed?: string | null;
  chosen?: Orbit | null;
  /** A click takes any orbit, not only a point; or those of which this holds. */
  any?: boolean | ((at: Spot) => boolean);
  /** False: where two bodies' lines cross is no place of its own to point at. */
  crosses?: boolean;
}

/** A place on the map: a point (`key`), a place on `main`'s line (`pump`), where two bodies' lines cross (`ids`), or just an orbit. */
export interface Spot { orbit: Orbit; key?: string; pump?: number; ids?: [string, string] }
export const spotOf = ({ key, orbit: { rp, ra }, pump }: MapPoint): Spot => ({ key, orbit: { rp, ra }, ...(pump === undefined ? {} : { pump }) });

/** A point where it is on the picture, px. `out`: its orbit is off the whole map, that way. */
export interface Laid { p: MapPoint; x: number; y: number; out: Way | null }
/** From the map's edge to the middle of a point there, px: its arrow is between. */
const INSET = 14;
/** At the edge: clear px between two points; how far one moves along it before it goes farther in, by so much, and how often. */
const CLEAR = 3, ALONG = 60, INWARD = 23, ROWS = 3;
/**
 * The points in view, in their order. One with `edge` whose orbit is off the whole map is at the edge, as near to its orbit as that goes:
 * at its true distance along the edge it is beyond, or in the corner. Where another point is already it moves along the edge, so that each can be
 * read and pointed at, and none lies on a point that is on the map. Zoomed in, the edge of the whole map has to be in view, as with any other place on it.
 */
export function laid(points: readonly MapPoint[], f: MapFrame): Laid[] {
  const { x, y } = mapScale(f);
  const all = points.map((p): Laid | null => (inFrame(p.orbit, f) ? { p, x: x(p.orbit.rp), y: y(p.orbit.ra), out: null } : null));
  points.forEach((p, i) => {
    if (all[i] || !p.edge) return;
    const out = offWay(p.orbit, f.look), at = nearestOn(p.orbit, f.look);
    const [px, py] = [x(at.rp), y(at.ra)];
    if ((!out[0] && !out[1]) || px < f.l - 0.5 || px > f.r + 0.5 || py < f.t - 0.5 || py > f.b + 0.5) return;
    const inside = (qx: number, qy: number) => qx >= f.l + INSET && qx <= f.r - INSET && qy >= f.t + INSET && qy <= f.b - INSET;
    const own = { p, out, x: Math.max(f.l + INSET, Math.min(f.r - INSET, px)), y: Math.max(f.t + INSET, Math.min(f.b - INSET, py)) };
    const free = (qx: number, qy: number) => inside(qx, qy) && all.every((q) => !q || Math.hypot(q.x - qx, q.y - qy) >= q.p.size + p.size + CLEAR);
    // (From a corner along both edges.)
    const ways = [...(out[1] ? [[1, 0], [-1, 0]] : []), ...(out[0] ? [[0, 1], [0, -1]] : [])];
    const place = (): Laid => {
      for (const most of [ALONG, Math.max(f.w, f.h)]) for (let row = 0; row < ROWS; row++) for (let d = 0; d <= most; d++) for (const [dx, dy] of ways) {
        const [qx, qy] = [own.x - out[0] * row * INWARD + dx * d, own.y - out[1] * row * INWARD + dy * d];
        if (free(qx, qy)) return { ...own, x: qx, y: qy };
      }
      return own;
    };
    all[i] = place();
  });
  return all.filter((q) => q !== null);
}
/** Where a place on the map is on the picture, px: of a point at the edge, there. */
export function seenAt(all: readonly Laid[], { key, orbit: o }: Pick<Spot, 'key' | 'orbit'>, f: MapFrame): [number, number] {
  const q = all.find(({ p, out }) => out && (key === undefined ? p.orbit.rp === o.rp && p.orbit.ra === o.ra : p.key === key));
  if (q) return [q.x, q.y];
  const { x, y } = mapScale(f);
  return [x(o.rp), y(o.ra)];
}

type Px = [number, number];
const sameOrbit = (a: Orbit, b: Orbit) => a.rp === b.rp && a.ra === b.ra;
/** A line that ends beyond the edge where `q` lies for its end: up to where it is as near the edge as that, and on to it. */
function leadTo(pts: readonly Px[], { x, y, out }: Laid, f: MapFrame): Px[] {
  /** How far inside of that it is. */
  const spare = ([px, py]: Px) => Math.min(out![0] < 0 ? px - f.l - INSET : out![0] > 0 ? f.r - INSET - px : Infinity, out![1] < 0 ? py - f.t - INSET : out![1] > 0 ? f.b - INSET - py : Infinity);
  let last = pts.length - 1;
  while (last >= 0 && spare(pts[last]) < 0) last--;
  if (last < 0) return [pts[0], [x, y]];
  const a = pts[last], b = pts[last + 1];
  if (!b) return [...pts, [x, y]];
  const [u, v] = [spare(a), spare(b)], k = u / (u - v);
  return [...pts.slice(0, last + 1), [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], [x, y]];
}
/** A way as a line on the picture, px: from point to point, also where one is at the edge. It may leave the map between. */
export function wayLine({ from, to, by = [] }: MapWay, points: readonly MapPoint[], marks: readonly Laid[], f: MapFrame): Px[] {
  const { x, y } = mapScale(f);
  // (A way through the center itself is endlessly far off.)
  const at = (o: Orbit): Px => [Math.max(-1e6, x(o.rp)), Math.min(1e6, y(o.ra))];
  const mark = (o: Orbit) => marks.find(({ p, out }) => out && sameOrbit(p.orbit, o));
  const [a, b] = [mark(from), mark(to)];
  if (!by.length) return [[from, a] as const, [to, b] as const].map(([o, q]): Px => (q ? [q.x, q.y] : at(points.some((p) => p.edge && sameOrbit(p.orbit, o)) ? nearestOn(o, f.look) : o)));
  // What is between meets both ends: what little it is off there it is off less and less toward the other.
  const mid = by.map(at), [p, q] = [at(from), at(to)], n = mid.length - 1;
  const [dp, dq] = [[p[0] - mid[0][0], p[1] - mid[0][1]], [q[0] - mid[n][0], q[1] - mid[n][1]]];
  let line: Px[] = n ? mid.map(([px, py], i) => [px + (dp[0] * (n - i) + dq[0] * i) / n, py + (dp[1] * (n - i) + dq[1] * i) / n]) : [p, mid[0], q];
  if (b) line = leadTo(line, b, f);
  if (a) line = leadTo(line.reverse(), a, f).reverse();
  return line;
}
/** The ways flown with their lines; where one is near a place, px, the nearest. */
export const flownWays = (l: Pick<MapLayers, 'ways' | 'points'>, f: MapFrame): { way: MapWay; line: Px[] }[] => {
  const marks = laid(l.points, f);
  return (l.ways ?? []).filter((w) => !w.planned).map((way) => ({ way, line: wayLine(way, l.points, marks, f) }));
};
const ON_WAY = 4;
export function wayAt(all: readonly { way: MapWay; line: Px[] }[], px: number, py: number): MapWay | null {
  let best: MapWay | null = null, least = ON_WAY;
  for (const { way, line } of all) for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]], [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(a[0] + t * dx - px, a[1] + t * dy - py);
    if (d < least) [best, least] = [way, d];
  }
  return best;
}
/** Where along a way its arrowhead may be, the best first; px it keeps from points and other arrowheads. */
const HEADS = [0.5, 0.42, 0.58, 0.34, 0.66, 0.25, 0.75, 0.16, 0.84], HEAD_ROOM = 6;
/** An arrowhead on a line, near its middle, where it is seen: its place and direction; null: no room. */
function headOn(line: readonly Px[], f: MapFrame, marks: readonly Laid[], heads: readonly Px[]): { at: Px; to: Px } | null {
  const far = [0];
  for (let i = 1; i < line.length; i++) far.push(far[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const long = far[far.length - 1];
  for (const q of HEADS) {
    const i = Math.max(1, far.findIndex((d) => d >= q * long)), [a, b] = [line[i - 1], line[i]], piece = far[i] - far[i - 1];
    if (!(piece > 0)) continue;
    const t = (q * long - far[i - 1]) / piece, at: Px = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (at[0] < f.l + 4 || at[0] > f.r - 4 || at[1] < f.t + 4 || at[1] > f.b - 4) continue;
    if (marks.some((m) => Math.hypot(m.x - at[0], m.y - at[1]) < m.p.size + HEAD_ROOM) || heads.some((h) => Math.hypot(h[0] - at[0], h[1] - at[1]) < 2 * HEAD_ROOM)) continue;
    return { at, to: [(b[0] - a[0]) / piece, (b[1] - a[1]) / piece] };
  }
  return null;
}
/** What runs along ways, one after the other (pass-map.ts animates it): each as long as 1. */
export const runSvg = (lines: readonly Px[][], f: MapFrame, id: string): string => `${open('pl-run', f, 'aria-hidden="true"')}<clipPath id="${id}-run">${clipFor(f)}</clipPath><g clip-path="url(#${id}-run)">${lines.map((line) => `<path d="M${line.map((q) => q.map(fx).join()).join('L')}" pathLength="1" fill="none" stroke="#fff" stroke-width="2.5" stroke-dasharray="${RUN} 3" stroke-dashoffset="${RUN}"/>`).join('')}</g></svg>`;
/** How long what runs is, as part of a way. */
export const RUN = 0.35;

/** As they lie on the picture, the top one first: badges, diamonds, dots; of each those to be had, then the hollow ones. Drawn and pointed at in this order, so that what is seen is what is meant. */
function fromTop(all: readonly Laid[]): Laid[] {
  const seen = all.filter(({ p }) => !p.under);
  return [...(['badge', 'diamond', 'dot'] as const).flatMap((shape) => [false, true].flatMap((hollow) => seen.filter(({ p }) => p.shape === shape && !!p.hollow === hollow))), ...all.filter(({ p }) => p.under)];
}

/** The clear room around a badge that the texts of the bodies' lines keep out of, px. */
const BADGE_ROOM = 4.5;
/** The room of the badges, if one of them lies over a text of the graph; else none. (In whole pixels: while a dot is dragged the graph is drawn again only for these.) */
export function badgesOver(points: readonly MapPoint[], f: MapFrame, taken: readonly Box[]): Box[] {
  const all = laid(points, f).filter(({ p }) => p.shape === 'badge').map(({ p, x, y }): Box => {
    const r = p.size + BADGE_ROOM;
    return { x: Math.round(x) - r, y: Math.round(y) - r, w: 2 * r, h: 2 * r };
  });
  return all.some((b) => overlaps(b, taken)) ? all : [];
}

/** What moves: what passes can do, the points, the ways between them, and the orbit pointed at and the one chosen. */
export function overlaySvg(l: MapLayers, v: MapSystem, f: MapFrame, at: Spot | null, taken: readonly Box[] = [], id = 'pl-map'): string {
  const { x, y } = mapScale(f);
  const { mu, bodies } = v;
  const marks = laid(l.points, f);
  const path = (pts: readonly Orbit[]) => pts.map((o, i) => `${i ? 'L' : 'M'}${fx(x(o.rp))},${fx(y(o.ra))}`).join('');
  const line = (cls: string, d: string, color: string, width: number, more = '') => `<path${cls && ` class="${cls}"`} d="${d}" fill="none" stroke="${color}" stroke-width="${width}"${more}/>`;
  const out = [open('pl-overlay', f, `role="img" aria-label="${esc(l.alt)}"`)];
  out.push(`<clipPath id="${id}-over">${clipFor(f)}</clipPath><g clip-path="url(#${id}-over)">`);
  const { goal, main } = l;
  const dashes = 'fill="none" stroke="#fff" stroke-width="1.5" stroke-dasharray="2 4"';
  if (goal && 'at' in goal) out.push(`<circle class="pl-goal" cx="${fx(x(goal.at.rp))}" cy="${fx(y(goal.at.ra))}" r="9" ${dashes}/>`);
  else if (goal && speedOf(goal.ra) > f.view.y[0] && speedOf(goal.ra) < f.view.y[1] && x(goal.ra) > f.l) out.push(`<path class="pl-goal" d="M${f.l},${fx(y(goal.ra))}H${fx(Math.min(f.r, x(goal.ra)))}" ${dashes}/>`);
  for (const { pass, color, whole } of l.passes) {
    // (Each path once for its dark edge and itself: this is done on every frame of a drag.)
    const fine = passLines(pass, mu, f);
    const all = whole ? path(fine.all) : '', reach = path(fine.near);
    if (whole) out.push(line('', all, DARK, 4), line('pl-line', all, color, 1.5, ' stroke-dasharray="6 3"'));
    out.push(line('', reach, DARK, 8), line('pl-reach', reach, color, 5));
  }
  // The passes: thin lines with an arrowhead each, over a dark edge that parts them from the bodies' lines in the same color.
  // (The arrowheads over all of them.)
  const heads: Px[] = [], arrows: string[] = [];
  for (const w of l.ways ?? []) {
    const pts = wayLine(w, l.points, marks, f), d = `M${pts.map((q) => q.map(fx).join()).join('L')}`;
    if (w.planned) {
      out.push(line('', d, w.color, 2, ' stroke-dasharray="3 3"'));
      continue;
    }
    out.push(line('pl-tour-way', d, DARK, 4), line('pl-way', d, w.color, 1.5));
    const head = headOn(pts, f, marks, heads);
    if (!head) continue;
    const { at: [px, py], to: [ux, uy] } = head;
    heads.push(head.at);
    const at = (along: number, side: number) => `${fx(px + ux * along - uy * side)},${fx(py + uy * along + ux * side)}`;
    arrows.push(`<path class="pl-way-head" d="M${at(5, 0)}L${at(-4, 4)}L${at(-4, -4)}z" fill="${w.color}" stroke="${DARK}"/>`);
  }
  out.push(...arrows);
  const on = at?.key === undefined ? undefined : l.points.find((p) => p.key === at.key);
  // The body pointed at: the orbits that meet it that slowly, and the part of the line that comes to it at all.
  const to = on?.to && bodies.find((b) => b.id === on.to!.id);
  if (on && to && main) {
    out.push(line('pl-to-line', path(bodyLine(distance(to), on.to!.w, mu, f)), bodyColor(to.id), 1.5));
    out.push(line('pl-to-part', path(passLines(main, mu, f)[on.hollow ? 'all' : 'near'].filter((o) => arrivalLeast(o, to.orbit, mu, 2))), '#fff', 2));
  }
  // The orbits that meet a body just as fast as this one does.
  const like = l.chosen ?? (at && at.pump === undefined ? at.orbit : null);
  if (like) for (const m of meets(like, bodies, mu)) out.push(line('pl-like', path(bodyLine(m.a, m.w, mu, f)), bodyColor(m.id), 2, ` data-body="${m.id}"`));
  out.push('</g>');

  const seen = marks.map(({ p, x, y, out }) => ({ p, at: [x, y] as [number, number], out }));
  const spots: Box[] = [...taken, { x: 0, y: 0, w: f.l, h: f.h }, { x: 0, y: f.b, w: f.w, h: f.h - f.b }];
  for (const { p, at: [px, py] } of seen) {
    const r = p.shape === 'badge' ? 8 : 5;
    spots.push({ x: px - r, y: py - r, w: 2 * r, h: 2 * r });
  }
  const near = labeler(f.w, f.h, spots);
  const up = fromTop(marks).reverse().map(({ p, x, y, out }) => ({ p, at: [x, y] as [number, number], out }));
  const of = (shape: MapPoint['shape']) => up.filter((q) => q.p.shape === shape);
  const named = (p: MapPoint) => `class="${p.cls}"${Object.entries(p.data ?? {}).map(([k, t]) => ` data-${k}="${esc(String(t))}"`).join('')}`;
  const look = (p: MapPoint) => `fill="${p.hollow ? DARK : p.color}" stroke="${p.hollow ? p.color : p.dark ? DARK : '#fff'}" stroke-width="1.5"`;
  // The arrow of one at the edge: from its circle out to there.
  const arrow = ({ size }: MapPoint, [px, py]: [number, number], [dx, dy]: Way) => {
    const k = Math.hypot(dx, dy), [ux, uy] = [dx / k, dy / k], [near, tip, half] = [size - 1, size + 6, 5.5];
    const at = (out: number, side: number) => `${fx(px + ux * out - uy * side)},${fx(py + uy * out + ux * side)}`;
    return `<path class="pl-off" d="M${at(near, half)}L${at(tip, 0)}L${at(near, -half)}z" fill="#fff" stroke="${DARK}"/>`;
  };
  const badge = ({ p, at: [px, py], out }: (typeof up)[number]) => `<g ${named(p)}${out ? ` data-off="${[['up', '', 'down'][out[1] + 1], ['left', '', 'right'][out[0] + 1]].filter(Boolean).join(' ')}"` : ''}${p.faint ? ' opacity="0.5"' : ''}>${out ? arrow(p, [px, py], out) : ''}<circle cx="${fx(px)}" cy="${fx(py)}" r="${p.size}" fill="#1b2233" stroke="#fff" stroke-width="1.5"/>${label(px, py + 4, esc(p.label ?? ''), 'leg', 'text-anchor="middle"')}</g>`;
  for (const q of of('badge')) if (q.p.under) out.push(badge(q));
  for (const { p, at: [px, py] } of of('dot')) out.push(`<circle ${named(p)} cx="${fx(px)}" cy="${fx(py)}" r="${fx(p.size)}" ${look(p)}/>`);
  for (const { p, at: [px, py] } of of('diamond')) {
    const k = p.size;
    out.push(`<path ${named(p)} d="M${fx(px)},${fx(py - k)}l${k},${k}l${-k},${k}l${-k},${-k}z" ${look(p)}/>`);
  }
  for (const { p, at: [px, py] } of seen) {
    const spot = p.label && p.shape !== 'badge' ? near(p.label, px, py, 1, 1) : null;
    if (spot) out.push(label(...spot, esc(p.label!), p.hollow ? 'dim' : 'leg'));
  }
  for (const q of of('badge')) if (!q.p.under) out.push(badge(q));
  const ring = (cls: string, s: Pick<Spot, 'key' | 'orbit'>, r: number, color = '#ff7ac8', more = '') => {
    const [px, py] = seenAt(marks, s, f);
    if (px >= f.l && px <= f.r && py >= f.t && py <= f.b) out.push(`<circle class="${cls}"${more} cx="${fx(px)}" cy="${fx(py)}" r="${r}" fill="none" stroke="${color}" stroke-width="2.5"/>`);
  };
  const aimed = l.aimed && l.aimed !== at?.key ? l.points.find((p) => p.key === l.aimed) : null;
  if (aimed) ring('pl-aimed', aimed, 11, '#fff');
  if (l.chosen) ring('pl-chosen', { orbit: l.chosen }, 11);
  if (at) ring('pl-here', at, Math.max(9, (on?.size ?? 0) + 2), undefined, at.pump === undefined ? '' : ` data-pump="${(at.pump * DEG).toFixed(2)}"`);
  out.push('</svg>');
  return out.join('');
}

/** How near is near enough, px: to a point, to where two lines cross, to the line. */
const NEAR_POINT = 11, NEAR_CROSS = 7, NEAR_LINE = 6;
/** A hollow point beside one to be had has to be this much nearer, px. */
const HOLLOW = 3;
/**
 * What a place on the picture, px, is about: a point when one is near, where two bodies' lines cross, `main`'s line, or just the
 * orbit there; null: no orbit (outside, or farthest below closest).
 */
export function pointed(l: Pick<MapLayers, 'points' | 'main' | 'crosses'>, g: Graph, f: MapFrame, px: number, py: number): Spot | null {
  const { x, y, orbit } = mapScale(f);
  const near = <T>(all: readonly T[], of: (t: T) => Orbit, within: number): { t: T; d: number } | null => {
    let best: { t: T; d: number } | null = null;
    for (const t of all) {
      const o = of(t);
      if (!inFrame(o, f)) continue;
      const d = Math.hypot(x(o.rp) - px, y(o.ra) - py);
      if (d <= within && (!best || d < best.d)) best = { t, d };
    }
    return best;
  };
  const nearest = (all: readonly Laid[], within: number): { t: MapPoint; d: number } | null => {
    let best: { t: MapPoint; d: number } | null = null;
    for (const q of all) {
      const d = Math.hypot(q.x - px, q.y - py);
      if (d <= within && (!best || d < best.d)) best = { t: q.p, d };
    }
    return best;
  };
  /** From the middle of a point as its shape has it: up to its size is on it. */
  const from = ({ p: { shape }, ...m }: Laid, qx: number, qy: number) => (shape === 'diamond' ? Math.abs(m.x - qx) + Math.abs(m.y - qy) : Math.hypot(m.x - qx, m.y - qy));
  /** The pointer is on it, its edge included, or on its arrow. */
  const on = (q: Laid) => from(q, px, py) <= q.p.size + 0.75 || (!!q.out && Math.hypot(q.x + (q.out[0] * 9) / Math.hypot(...q.out) - px, q.y + (q.out[1] * 9) / Math.hypot(...q.out) - py) <= 5);
  /** Nothing of `p` shows from under `q`. */
  const hides = (q: Laid, p: Laid) => from(q, p.x, p.y) + p.p.size * (q.p.shape === 'diamond' ? Math.SQRT2 : 1) <= q.p.size;
  const all = fromTop(laid(l.points, f));
  // On points: the one on top, not one hidden under it whose middle is nearer (a tour has dozens at one place, and WebKit's pointer is in whole pixels).
  // Only of two kinds, a diamond over a dot, the nearer, as each says something else: but not a hollow one of which nothing shows.
  const touching = all.filter(on);
  const under = touching.some(({ p }) => !p.under) ? touching.filter(({ p }) => !p.under) : touching;
  const top = under.filter((t, i) => !i || (under.findIndex((q) => q.p.shape === t.p.shape) === i && !(t.p.hollow && under.slice(0, i).some((q) => hides(q, t)))));
  const touched = nearest(top, Infinity);
  // Beside them: the nearest, but a hollow one only when it is clearly nearer.
  const [full, hollow] = [false, true].map((h) => nearest(all.filter(({ p }) => !p.under && !!p.hollow === h), NEAR_POINT));
  const point = touched ?? (full && !(hollow && hollow.d < full.d - HOLLOW) ? full : hollow);
  const cross = near(l.crosses === false ? [] : g.crosses, (c) => c.orbit, NEAR_CROSS);
  // (A point has crossings beside it: off the point itself, the nearer is meant.)
  if (point && !(cross && !touched && cross.d < point.d - 1)) return spotOf(point.t);
  if (cross) return { orbit: cross.t.orbit, ids: cross.t.ids };
  const fine = l.main && passLines(l.main, g.mu, f, NEAR_LINE / 2);
  const line = fine && near<CurvePoint>([...fine.near, ...fine.all], (o) => o, NEAR_LINE);
  if (line) return { orbit: { rp: line.t.rp, ra: line.t.ra }, pump: line.t.pump };
  const o = orbit(px, py);
  return o && { orbit: o };
}
