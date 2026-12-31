/**
 * The Flyby chain tab's "Where next?" map, without the page (pass-map.ts has that): what is on it and its picture. Every orbit about
 * the central body (the Sun, or another: system-view.ts) is a point, its periapsis across and its apoapsis up. Each planet has lines, in its color, of the orbits that meet it at
 * one v∞ (a Tisserand graph; the math is planning/tisserand.ts): where two planets' lines cross, an orbit goes between them. A flyby
 * keeps its v∞, so what it can do is one such line. The chain's legs are the orbits really flown, from their
 * Lambert or resonant solutions; the planets' lines are for circles in one plane.
 */
import { systemView, type MapAxes, type MapBody, type MapLook } from './system-view';
import { bodyColor, CHAR, labeler, LINE, type Box } from './flyby-view';
import { arrivalLeast, ballisticPeriapsis, circular, curve, meetingAt, onePass, orbitAt, orbitMeeting, orbitPeriod, orbitThrough, passesNeeded, pumpAt, resonancePumps, vInfAt, type ChainResult, type CurvePoint, type Meeting, type Orbit, type Ratio } from './planning-layer';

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
export interface Target extends CurvePoint { id: string; name: string; w: number; fastest: number; passes: number }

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
  legs: (Orbit | null)[];
}

const size = (v: readonly number[]) => Math.hypot(v[0], v[1], v[2]);

export function passScene(d: PassMapData): PassScene {
  const { result: r, muSun: mu, stops, stop } = d;
  const legs = r.legs.map((l, i) => (Number.isFinite(l.v1[0]) ? orbitThrough(r.states[i].slice(0, 3), l.v1, mu) : null));
  const launch = stop === 0;
  const f = r.flybys[stop - 1];
  const [vInf, speed] = launch ? [r.departureVInf, size(r.departureVInf)] : [f?.vInfIn, f?.vInfInMag];
  let pass: Pass | null = null;
  if (vInf && Number.isFinite(speed) && speed > 0) {
    const at = { r: r.states[stop].slice(0, 3), v: r.states[stop].slice(3, 6) };
    pass = passFrom(at, meetingAt(at, vInf), { launch, body: stops[stop], minRadius: launch ? 0 : f.minRadius, mu, ratios: d.ratios, bodies: d.bodies });
  }
  return { pass, legs };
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

/** A planet an orbit meets: its v∞ there, m/s, with the planet on a circle in the same plane. */
export interface Meet { id: string; name: string; a: number; w: number }

/** From the central body, taking a planet's orbit for a circle, m. */
export const distance = (b: MapBody): number => (b.orbit.rp + b.orbit.ra) / 2;

export const meets = (o: Orbit, bodies: readonly MapBody[], mu: number): Meet[] => bodies.flatMap((b) => {
  if (b.lines === false) return [];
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
/** The map's size, px, the rectangle of its axes, and what they show. */
export interface MapFrame { w: number; h: number; l: number; t: number; r: number; b: number; look: MapLook }
/** `look`: the system's (system-view.ts; default: the one about the body everything goes around). */
export const mapFrame = (w: number, h: number, look = systemView().look): MapFrame => ({ w, h, l: labelRoom(look), t: 6, r: w - 8, b: h - 34, look });
const tickText = (v: number): string => (v < 1e4 ? String(v) : v.toLocaleString('en-US'));
/** What the title and the longest number take at the left: 40 px about the Sun, more for thousands of km. */
const labelRoom = ({ ticks, unit, axes }: MapLook): number => Math.max(40, Math.round(20 + CHAR * Math.max(0, ...ticks.filter((v) => v * unit.size >= axes.y[0] && v * unit.size <= axes.y[1]).map((v) => tickText(v).length))));

/** Whether an orbit is on the map; `onMap`: on the one about the body everything goes around. */
export const onLook = (o: Orbit, { axes: AXES }: { axes: MapAxes }): boolean => o.rp >= AXES.x[0] && o.rp <= AXES.x[1] && o.ra >= AXES.y[0] && o.ra <= AXES.y[1];
export const onMap = (o: Orbit): boolean => onLook(o, systemView().look);

/**
 * Between a value and its place, px. Even steps are even steps of the speed at that distance (1/√r): the planets from Mercury to
 * Mars have two thirds of the map, where a logarithm gives them a third, and lines of even v∞ steps are about evenly apart.
 */
const speedOf = (v: number) => -1 / Math.sqrt(v);
export function mapScale(f: MapFrame): { x: (v: number) => number; y: (v: number) => number; orbit: (px: number, py: number) => Orbit | null } {
  const { axes: AXES } = f.look;
  const part = (v: number, [lo, hi]: Span) => (speedOf(v) - speedOf(lo)) / (speedOf(hi) - speedOf(lo));
  const back = (q: number, [lo, hi]: Span) => 1 / (speedOf(lo) + q * (speedOf(hi) - speedOf(lo))) ** 2;
  return {
    x: (v) => f.l + part(v, AXES.x) * (f.r - f.l),
    y: (v) => f.b - part(v, AXES.y) * (f.b - f.t),
    orbit: (px, py) => {
      if (px < f.l || px > f.r || py < f.t || py > f.b) return null;
      const o = { rp: back((px - f.l) / (f.r - f.l), AXES.x), ra: back((f.b - py) / (f.b - f.t), AXES.y) };
      return o.rp <= o.ra ? o : null;
    },
  };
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

interface PlanetLines { id: string; name: string; a: number; lines: { level: number; pts: CurvePoint[] }[] }
/** Two planets' lines, and the orbit where they cross. */
export interface Cross { ids: [string, string]; levels: [number, number]; orbit: Orbit }

/** Every planet's lines, and where they cross, for a map of a size: made once. */
export interface Graph { large: boolean; planets: PlanetLines[]; crosses: Cross[] }

export function graph(bodies: readonly MapBody[], mu: number, f: MapFrame): Graph {
  const large = isLarge(f);
  const planets = bodies.filter((b) => b.lines !== false).map((b): PlanetLines => {
    const a = distance(b);
    return { id: b.id, name: b.name, a, lines: (f.look.levels?.(a, large) ?? levelsOf(a, mu, f.look.speed, large)).map((level) => ({ level, pts: curve(circular(a, mu), level * 1e3, 0, mu, 0, Math.PI, 72) })) };
  });
  const crosses: Cross[] = [];
  planets.forEach((p, i) => planets.slice(i + 1).forEach((q) => {
    for (const { level: v } of p.lines) for (const { level: w } of q.lines) {
      const orbit = orbitMeeting(p.a, v * 1e3, q.a, w * 1e3, mu);
      if (orbit && onLook(orbit, f.look)) crosses.push({ ids: [p.id, q.id], levels: [v, w], orbit });
    }
  }));
  return { large, planets, crosses };
}

const fx = (v: number) => v.toFixed(1);
const DARK = '#0b0f18';
const open = (cls: string, f: MapFrame, more: string) => `<svg class="${cls}" viewBox="0 0 ${f.w} ${f.h}" width="${f.w}" height="${f.h}" ${more} xmlns="http://www.w3.org/2000/svg">`;
const label = (px: number, py: number, t: string, cls = '', more = '') => `<text x="${fx(px)}" y="${fx(py)}" class="lbl ${cls}" ${more}>${t}</text>`;
const overlaps = (b: Box, all: readonly Box[]): boolean => all.some((t) => b.x < t.x + t.w && t.x < b.x + b.w && b.y < t.y + t.h && t.y < b.y + b.h);
/** Radius of a leg's circled number, and the room around its center that the planets' lines keep their numbers out of, px. */
const LEG_R = 7.5, LEG_ROOM = 12;
const clipFor = (f: MapFrame) => `<rect x="${f.l}" y="${f.t}" width="${fx(f.r - f.l)}" height="${fx(f.b - f.t)}"/>`;

/**
 * What does not move while a dot is dragged: the axes and the planets' lines, those of `strong` clear and with their v∞ written
 * on them, the others faint. `taken`: where its texts are, for the labels over it; `keep`: where none may be.
 */
export function graphSvg(g: Graph, f: MapFrame, strong: ReadonlySet<string>, keep: readonly Box[] = []): { svg: string; taken: Box[] } {
  const { x, y } = mapScale(f);
  const { axes: AXES, unit, ticks, about } = f.look;
  const out = [open('pl-graph', f, 'aria-hidden="true"')];
  out.push(`<clipPath id="pl-graph-clip">${clipFor(f)}</clipPath>`);
  // (No orbit is closer to the center at its farthest than at its closest.)
  const edge = Array.from({ length: 25 }, (_, i) => f.l + (i * (f.r - f.l)) / 24).map((px) => `${fx(px)},${fx(Math.max(f.t, Math.min(f.b, y(1 / ((speedOf(AXES.x[0]) + ((px - f.l) / (f.r - f.l)) * (speedOf(AXES.x[1]) - speedOf(AXES.x[0]))) ** 2)))))}`);
  out.push(`<path d="M${f.l},${f.b}L${edge.join('L')}L${f.r},${f.b}Z" fill="#8b93a5" fill-opacity="0.1"/>`);
  out.push(clipFor(f).replace('/>', ' fill="none" stroke="#3a4256"/>'));
  let last = -Infinity;
  for (const v of ticks) {
    const px = x(v * unit.size);
    if (px < f.l - 1 || px > f.r) continue;
    out.push(`<path d="M${fx(px)},${f.b}v4" stroke="#889"/>`);
    const tw = tickText(v).length * CHAR;
    if (px - tw / 2 < last + 6 || px + tw / 2 > f.w) continue;
    out.push(label(px, f.b + 15, tickText(v), 'dim', 'text-anchor="middle"'));
    last = px + tw / 2;
  }
  last = Infinity;
  for (const v of ticks) {
    const py = y(v * unit.size);
    if (py < f.t || py > f.b) continue;
    out.push(`<path d="M${f.l},${fx(py)}h-4" stroke="#889"/>`);
    if (py > last - LINE) continue;
    out.push(label(f.l - 6, py + 4, tickText(v), 'dim', 'text-anchor="end"'));
    last = py;
  }
  out.push(label((f.l + f.r) / 2, f.h - 5, `Closest to ${about}, ${unit.unit}`, '', 'text-anchor="middle"'));
  const up = `Farthest from ${about}, ${unit.unit}`;
  if (f.b - f.t > up.length * CHAR) out.push(label(0, 0, up, '', `text-anchor="middle" transform="translate(11,${fx((f.t + f.b) / 2)}) rotate(-90)"`));

  const path = (pts: readonly Orbit[]) => pts.map((o, i) => `${i ? 'L' : 'M'}${fx(x(o.rp))},${fx(y(o.ra))}`).join('');
  out.push('<g clip-path="url(#pl-graph-clip)">');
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
    for (const dy of downward) if (write(p.name, Math.min(px + w + 5, f.r - 2 - w), py + dy, bodyColor(p.id), 'pl-planet-name')) break;
  }
  // Their v∞, on the lines: at the lower left end, at the upper one, or on the way. (Clear lines first, so that they get the room.)
  for (const p of [...g.planets].sort((a, b) => Number(strong.has(b.id)) - Number(strong.has(a.id)))) {
    if (!strong.has(p.id) && !g.large) continue;
    for (const { level, pts } of p.lines) {
      const seen = pts.filter((o) => onLook(o, f.look));
      for (const q of [0.97, 0.85, 0.03, 0.72, 0.15, 0.6, 0.45, 0.3]) {
        const o = seen[Math.round(q * (seen.length - 1))];
        if (o && write(String(level), x(o.rp), y(o.ra), bodyColor(p.id), `pl-level${strong.has(p.id) ? '' : ' faint'}`)) break;
      }
    }
  }
  out.push('</svg>');
  return { svg: out.join(''), taken: spots };
}

/** The room of the legs' circled numbers, if one of them lies over a text of the graph; else none. (In whole pixels: while a dot is dragged the graph is drawn again only for these.) */
export function legsOver(s: PassScene, f: MapFrame, taken: readonly Box[]): Box[] {
  const { x, y } = mapScale(f);
  const all = s.legs.flatMap((o) => (o && onLook(o, f.look) ? [{ x: Math.round(x(o.rp)) - LEG_ROOM, y: Math.round(y(o.ra)) - LEG_ROOM, w: 2 * LEG_ROOM, h: 2 * LEG_ROOM }] : []));
  return all.some((b) => overlaps(b, taken)) ? all : [];
}

/** What is pointed at or chosen: a place on the pass's line (its pump angle), or any orbit, `ids` where two planets' lines cross. */
export type Spot = { pump: number } | { orbit: Orbit; ids?: [string, string] };

/** What moves: the pass's line, its returns and planets, the legs, and the orbit pointed at and the one chosen. */
export function passMapSvg(s: PassScene, d: PassMapData, f: MapFrame, at: Spot | null, chosen: Orbit | null, text: string, taken: readonly Box[] = []): string {
  const { x, y } = mapScale(f);
  const place = (o: Orbit): [number, number] => [x(o.rp), y(o.ra)];
  const path = (pts: readonly Orbit[]) => pts.map((o, i) => `${i ? 'L' : 'M'}${place(o).map(fx).join()}`).join('');
  const out = [open('pl-pass-map', f, `role="img" aria-label="${text}"`)];
  out.push(`<clipPath id="pl-pass-clip">${clipFor(f)}</clipPath><g clip-path="url(#pl-pass-clip)">`);
  const p = s.pass;
  const col = bodyColor(d.stops[d.stop]?.id ?? '');
  if (p) {
    out.push(`<path d="${path(p.all)}" fill="none" stroke="${DARK}" stroke-width="4"/><path class="pl-line" d="${path(p.all)}" fill="none" stroke="${col}" stroke-width="1.5" stroke-dasharray="6 3"/>`);
    out.push(`<path d="${path(p.near)}" fill="none" stroke="${DARK}" stroke-width="8"/><path class="pl-reach" d="${path(p.near)}" fill="none" stroke="${col}" stroke-width="5"/>`);
  }
  /** The orbits that meet a planet just as fast as this one does. */
  const like = (o: Orbit, cls: string) => {
    for (const m of meets(o, d.bodies, d.muSun)) out.push(`<path class="${cls}" data-body="${m.id}" d="${path(curve(circular(m.a, d.muSun), m.w, 0, d.muSun))}" fill="none" stroke="${bodyColor(m.id)}" stroke-width="2"/>`);
  };
  // The planet pointed at: the orbits that meet it that slowly, and the part of the line that comes to it at all.
  const pump = at && 'pump' in at ? at.pump : null;
  const to = p && pump !== null ? p.targets.find((t) => t.pump === pump) : undefined;
  if (p && to) {
    const orbit = d.bodies.find((b) => b.id === to.id)!.orbit;
    out.push(`<path class="pl-to-line" d="${path(curve(circular((orbit.rp + orbit.ra) / 2, d.muSun), to.w, 0, d.muSun))}" fill="none" stroke="${bodyColor(to.id)}" stroke-width="1.5"/>`);
    out.push(`<path class="pl-to-part" d="${path((to.passes === 1 ? p.near : p.all).filter((o) => arrivalLeast(o, orbit, d.muSun, 2)))}" fill="none" stroke="#fff" stroke-width="2"/>`);
  }
  const here = at && 'orbit' in at ? at.orbit : p && pump !== null ? orbitAt(p.at, p.w, pump, p.crank, d.muSun) : null;
  if (chosen) like(chosen, 'pl-like');
  else if (at && 'orbit' in at) like(at.orbit, 'pl-like');
  out.push('</g>');

  const legs = s.legs.flatMap((o, i) => (o && onLook(o, f.look) ? [{ i, at: place(o) }] : []));
  const marks = (p?.marks ?? []).filter((o) => onLook(o, f.look));
  const targets = (p?.targets ?? []).filter((o) => onLook(o, f.look));
  const spots: Box[] = [...taken, { x: 0, y: 0, w: f.l, h: f.h }, { x: 0, y: f.b, w: f.w, h: f.h - f.b }];
  for (const m of [...marks, ...targets]) {
    const [px, py] = place(m);
    spots.push({ x: px - 5, y: py - 5, w: 10, h: 10 });
  }
  for (const { at: [px, py] } of legs) spots.push({ x: px - 8, y: py - 8, w: 16, h: 16 });
  const near = labeler(f.w, f.h, spots);
  marks.forEach((m) => {
    const [px, py] = place(m);
    const one = m.passes === 1;
    out.push(`<circle class="pl-mark" data-ratio="${m.m}:${m.n}" data-passes="${m.passes}" cx="${fx(px)}" cy="${fx(py)}" r="${one ? 5 : 3.5}" fill="${one ? '#fff' : DARK}" stroke="${one ? DARK : col}" stroke-width="1.5"/>`);
    const spot = near(`${m.m}:${m.n}`, px, py, 1, 1);
    if (spot) out.push(label(...spot, `${m.m}:${m.n}`, one ? 'leg' : 'dim'));
  });
  for (const t of targets) {
    const [px, py] = place(t);
    const one = t.passes === 1;
    const k = one ? 7 : 5;
    out.push(`<path class="pl-target" data-body="${t.id}" data-passes="${t.passes}" d="M${fx(px)},${fx(py - k)}l${k},${k}l${-k},${k}l${-k},${-k}z" fill="${one ? bodyColor(t.id) : DARK}" stroke="${one ? '#fff' : bodyColor(t.id)}" stroke-width="1.5"><title>${t.name}</title></path>`);
  }
  for (const { i, at: [px, py] } of legs) {
    out.push(`<g class="pl-map-leg" data-leg="${i + 1}"><title>Leg ${i + 1}, as flown</title><circle cx="${fx(px)}" cy="${fx(py)}" r="${LEG_R}" fill="#1b2233" stroke="#fff" stroke-width="1.5"/><text x="${fx(px)}" y="${fx(py + 4)}" text-anchor="middle" class="lbl leg">${i + 1}</text></g>`);
  }
  const ring = (cls: string, o: Orbit, r: number, more = '') => out.push(`<circle class="${cls}" ${more} cx="${fx(x(o.rp))}" cy="${fx(y(o.ra))}" r="${r}" fill="none" stroke="#ff7ac8" stroke-width="2.5"/>`);
  if (chosen && onLook(chosen, f.look)) ring('pl-chosen', chosen, 11);
  if (here && onLook(here, f.look)) ring('pl-here', here, 9, pump === null ? '' : `data-pump="${(pump * DEG).toFixed(2)}"`);
  out.push('</svg>');
  return out.join('');
}

/**
 * What a point of the map, px, is about: a return or a planet of the pass's line when one is near, where two planets' lines
 * cross, the line itself, or just the orbit there; null: no orbit (outside, or farthest below closest).
 */
export function pointed(p: Pass | null, g: Graph, f: MapFrame, px: number, py: number): Spot | null {
  const { x, y, orbit } = mapScale(f);
  const near = <T>(all: readonly T[], of: (t: T) => Orbit, within: number): { t: T; d: number } | null => all.reduce<{ t: T; d: number } | null>((q, t) => {
    const o = of(t);
    const d = Math.hypot(x(o.rp) - px, y(o.ra) - py);
    return d <= (q?.d ?? within) ? { t, d } : q;
  }, null);
  const own = (o: CurvePoint) => o;
  const spot = p && near<CurvePoint>([...p.marks, ...p.targets].filter((o) => onLook(o, f.look)), own, 11);
  const cross = near(g.crosses, (c) => c.orbit, 7);
  // (A dot has crossings beside it: the nearer is meant.)
  if (spot && !(cross && cross.d < spot.d - 1)) return { pump: spot.t.pump };
  if (cross) return { orbit: cross.t.orbit, ids: cross.t.ids };
  const line = p && near<CurvePoint>([...p.near, ...p.all], own, 6);
  if (line) return { pump: line.t.pump };
  const o = orbit(px, py);
  return o && { orbit: o };
}
