/**
 * Pure helpers for the planner's Flyby chain tab: the body picker's list and
 * default dates, the flyby maths the close-up draws (turn angles, periapsis,
 * feasibility), and the two SVG diagrams (top-down sketch of the
 * chain, and a close-up of one flyby). Planning aids only: nothing here
 * touches the simulation, and none of it feeds back into the replay.
 */
import { ballisticPeriapsis, eccentricity, keplerPropagate, maxTurn, type ChainResult, type FlybyReport } from './planning-layer';
import { deriveMeta } from './body-meta';
import { BODIES } from './physics';
import type { PlotView } from './plot-zoom';
import type { PickBody } from './system-view';

export type { PickBody };

const DEG = 180 / Math.PI;
const OBLIQUITY = (84381.406 / 3600) * (Math.PI / 180);
type V3 = readonly number[];
const mag = (v: V3) => Math.hypot(v[0], v[1], v[2]);

// -- Flyby maths ---------------------------------------------------------------

/** Angle between two vectors, rad (0..pi). */
export function turnAngle(vIn: V3, vOut: V3): number {
  const c = (vIn[0] * vOut[0] + vIn[1] * vOut[1] + vIn[2] * vOut[2]) / (mag(vIn) * mag(vOut));
  return Math.acos(Math.max(-1, Math.min(1, c)));
}

export { ballisticPeriapsis, eccentricity, maxTurn };

/** Largest turn of a powered flyby (v∞ in, v∞ out, burn at periapsis) with periapsis rp, rad. */
export function maxTurnPowered(vin: number, vout: number, mu: number, rp: number): number {
  return Math.asin(1 / eccentricity(vin, mu, rp)) + Math.asin(1 / eccentricity(vout, mu, rp));
}

export type Verdict = 'ok' | 'powered' | 'low' | 'surface';
/** A periapsis burn below this is called ballistic, m/s. */
export const BALLISTIC_DV = 1;

/**
 * Plain feasibility of a flyby from its report: through the planet ("surface"),
 * into the atmosphere or below the minimum altitude ("low"), clear but needing a
 * periapsis burn ("powered"), or a free ballistic pass ("ok").
 */
export function verdict(f: Pick<FlybyReport, 'rpPowered' | 'radius' | 'minRadius' | 'periapsisDv'>): Verdict {
  if (!(f.rpPowered >= f.radius)) return 'surface';
  if (f.rpPowered < f.minRadius) return 'low';
  return f.periapsisDv > BALLISTIC_DV ? 'powered' : 'ok';
}

export const VERDICT_TEXT: Record<Verdict, string> = {
  ok: 'Feasible: a free (ballistic) flyby',
  powered: 'Feasible with a periapsis burn',
  low: 'Too low: below the lowest safe altitude',
  surface: 'Impossible: periapsis below the surface',
};
export const VERDICT_COLOR: Record<Verdict, string> = { ok: '#5fd38a', powered: '#e8c050', low: '#ff9a4a', surface: '#ff6b6b' };

// -- Sequence defaults ----------------------------------------------------------

/** Semi-major axis about the central body from a state relative to it (vis-viva), m. (`muSun` here and below: the central body's GM.) */
export function semiMajorAxis(s: readonly number[], muSun: number): number {
  const r = Math.hypot(s[0], s[1], s[2]);
  const v2 = s[3] * s[3] + s[4] * s[4] + s[5] * s[5];
  return 1 / (2 / r - v2 / muSun);
}

/** Hohmann transfer time between circular orbits of radii a1 and a2, s. */
export function hohmannTime(a1: number, a2: number, muSun: number): number {
  const a = (a1 + a2) / 2;
  return Math.PI * Math.sqrt((a * a * a) / muSun);
}

const DAY = 86400;
/** The distance from the Sun at which a turn takes a year, m, and the Sun's GM, m^3/s^2. */
const YEAR_AT = 1.496e11;
const MU_SUN = 1.3271244004127942e20;

/**
 * A leg's reference time of flight between two bodies, s, rounded to whole days: the Hohmann transfer time
 * between circular orbits at their semi-major axes, or one orbital period of the body (at least a year) for a
 * return to the same body (a half-period Lambert leg back to the same point is degenerate).
 * `tick`: what a day is in the system (planning/system.ts).
 */
export function legReference(from: PickBody, to: PickBody, muSun: number, tick = DAY): number {
  const a1 = semiMajorAxis(from.helio, muSun);
  const a2 = semiMajorAxis(to.helio, muSun);
  const t = from.id === to.id ? 365.25 * tick * Math.max(1, Math.sqrt((a1 / (YEAR_AT * Math.cbrt((muSun / MU_SUN) * (tick / DAY) ** 2))) ** 3)) : hohmannTime(a1, a2, muSun);
  return Math.round(t / tick) * tick;
}

/** A starting date for the next encounter: the previous one plus the leg's reference time (at least 30 days, or ticks). */
export function nextDate(prevT: number, from: PickBody, to: PickBody, muSun: number, tick = DAY): number {
  return prevT + Math.max(30 * tick, legReference(from, to, muSun, tick));
}

/** Shortest flight time of a chain leg, days (ticks of the system). */
export const MIN_TOF_DAYS = 5;

/** Flight times (s) a date search tries for a leg: its reference time `ref` (s) ± `halfDays`, at least MIN_TOF_DAYS. */
export function tofRange(ref: number, halfDays: number): [number, number] {
  return [Math.max(MIN_TOF_DAYS * 86400, ref - halfDays * 86400), ref + halfDays * 86400];
}

// -- Diagrams -----------------------------------------------------------------------

/** Two directions across a plane that is looked down on, ICRF. */
export interface Plane { x: V3; y: V3 }
/** The ecliptic: the plane of the top-down view about the Sun. */
export const ECLIPTIC: Plane = { x: [1, 0, 0], y: [0, Math.cos(OBLIQUITY), Math.sin(OBLIQUITY)] };

/** The plane looked down on along a system's pole. */
export function planeOf(pole: V3): Plane {
  // (Across from the ICRF x axis, or from y for a pole close to that.)
  const k = Math.abs(pole[0]) < 0.9 ? 0 : 1;
  const d = [0, 1, 2].map((i) => (i === k ? 1 : 0) - pole[k] * pole[i]);
  const n = mag(d);
  const x = d.map((v) => v / n);
  return { x, y: [pole[1] * x[2] - pole[2] * x[1], pole[2] * x[0] - pole[0] * x[2], pole[0] * x[1] - pole[1] * x[0]] };
}

/** ICRF to x, y in a plane (the top-down view). */
export function toPlane(r: V3, { x, y }: Plane = ECLIPTIC): [number, number] {
  return [x[0] * r[0] + x[1] * r[1] + x[2] * r[2], y[0] * r[0] + y[1] * r[1] + y[2] * r[2]];
}
export const toEcliptic = (r: V3): [number, number] => toPlane(r);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fx = (x: number) => x.toFixed(1);

export interface ChainPicture {
  seq: readonly string[];
  names: readonly string[];
  times: readonly number[];
  /** State about the central body, ICRF, of each encounter body at its encounter, m and m/s. */
  states: readonly (readonly number[])[];
  result: ChainResult;
  /** Legs that are no single arc of the flight the chain is (flight-chain.ts): not drawn, and said not to be. */
  gaps?: readonly (string | null)[];
  /** GM of the central body. */
  muSun: number;
  /** About another center than the Sun: the plane looked down on, its color, and the length of the scale bar: that many m, or null for a round number of km that fits. */
  plane?: Plane;
  color?: string;
  bar?: null;
}

/** Colors per body for the sketch; any other body has the one it has on the map. */
const BODY_COLOR: Record<string, string> = { mercury: '#b0a99f', venus: '#e6c27a', earth: '#5aa8ff', mars: '#e0704a', jupiter: '#d9a66b', saturn: '#e8d08a', uranus: '#8fe3e3', neptune: '#5c7cff', pluto: '#c9b49a' };
let others: Map<string, string> | undefined;
export function bodyColor(id: string): string {
  if (BODY_COLOR[id]) return BODY_COLOR[id];
  others ??= new Map(deriveMeta(BODIES).map((m, i) => [BODIES[i].id, m.color]));
  return others.get(id) ?? '#a9b0bd';
}

/** Between two points of a curve drawn the direction from the center turns no more than this, rad: no corners show where the map is large and zoomed in. */
const FINE = 3 / DEG;
/**
 * Points (x, y in the plane looked down on) along a Kepler arc from state (r, v) over dt seconds: n steps of equal time, and with `fine`
 * more where it turns fast, as a leg from the outermost planets does at its closest to the center.
 */
function arc(r: V3, v: V3, dt: number, mu: number, n: number, plane?: Plane, fine = true): [number, number][] {
  const at = (t: number): V3 => (t === 0 ? r : keplerPropagate(r, v, t, mu).r);
  const pts: [number, number][] = [toPlane(r, plane)];
  const on = (ta: number, a: V3, tb: number, b: V3, depth: number): void => {
    if (fine && depth < 8 && turnAngle(a, b) > FINE) {
      const t = (ta + tb) / 2, m = at(t);
      on(ta, a, t, m, depth + 1);
      on(t, m, tb, b, depth + 1);
    } else pts.push(toPlane(b, plane));
  };
  let from = r;
  for (let i = 1; i <= n; i++) {
    const to = at((dt * i) / n);
    on((dt * (i - 1)) / n, from, (dt * i) / n, to, 0);
    from = to;
  }
  return pts;
}

/**
 * Half-width a drawing covers, from a fixed ladder (`base` times powers of `ratio`), so that what is in it keeps its size
 * while the thing drawn changes a little: the first step that holds `need`. `was`, the step shown now, is kept until
 * `need` is clearly inside the next smaller one, so that a value at the edge of a step does not flip between two.
 */
export function steadyExtent(need: number, base: number, ratio: number, was: number | null = null): number {
  let ext = base;
  while (ext < need && ext < 1e30) ext *= ratio;
  return was !== null && was > ext && need > (0.85 * was) / ratio ? was : ext;
}

type Points = readonly (readonly [number, number])[];

/** The chain's curves, ecliptic x, y in m, and how much of the plane they need. */
export interface ChainScene {
  orbits: { id: string; pts: Points }[];
  legs: Points[];
  /** The legs at steps of equal time, for where their names go. */
  steps: Points[];
  /** Farthest that the planets' orbits, and the legs, are from the sun along either axis. */
  orbitExt: number;
  legExt: number;
}

/** Curves worked out before, by what they depend on; `memo` keeps those the last scene used. */
export type SceneMemo = Map<string, Points>;

const reach = (all: readonly Points[]): number => {
  let ext = 0;
  for (const pts of all) for (const [x, y] of pts) if (Number.isFinite(x) && Number.isFinite(y)) ext = Math.max(ext, Math.abs(x), Math.abs(y));
  return ext;
};

/** Ten years: over that a planet's orbit does not change by as much as a line's width. */
const ORBIT_KEEP = 3.15576e8;

export function chainScene(p: ChainPicture, memo: SceneMemo = new Map()): ChainScene {
  const used: SceneMemo = new Map();
  const curve = (key: string, make: () => Points): Points => {
    const pts = used.get(key) ?? memo.get(key) ?? make();
    used.set(key, pts);
    return pts;
  };
  const orbits: ChainScene['orbits'] = [];
  p.seq.forEach((id, i) => {
    if (orbits.some((o) => o.id === id)) return;
    const s = p.states[i];
    const a = semiMajorAxis(s, p.muSun);
    const period = a > 0 ? 2 * Math.PI * Math.sqrt((a * a * a) / p.muSun) : 0;
    if (period > 0) orbits.push({ id, pts: curve(`${id},${Math.floor(p.times[i] / ORBIT_KEEP)}`, () => arc(s.slice(0, 3), s.slice(3, 6), period, p.muSun, 120, p.plane)) });
  });
  const leg = (l: ChainResult['legs'][number], i: number, fine: boolean): Points => {
    const r0 = l.arc?.r ?? p.states[i].slice(0, 3);
    if (p.gaps?.[i]) {
      const [a, b] = [toPlane(r0, p.plane), toPlane(p.states[i + 1], p.plane)];
      return [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], b] as Points;
    }
    // Enough points per revolution that multi-revolution loops and resonant orbits stay smooth.
    return Number.isFinite(l.v1[0]) ? curve(`${fine},${p.seq[i]},${l.t0},${l.t1},${l.v1.join()}`, () => arc(r0, l.v1, l.arc?.tof ?? l.t1 - l.t0, p.muSun, 80 * (1 + l.revs), p.plane, fine)) : [toPlane(r0, p.plane), toPlane(p.states[i + 1], p.plane)];
  };
  const [legs, steps] = [true, false].map((fine) => p.result.legs.map((l, i) => leg(l, i, fine)));
  memo.clear();
  for (const [k, v] of used) memo.set(k, v);
  return { orbits, legs, steps, orbitExt: reach(orbits.map((o) => o.pts)), legExt: reach(legs) };
}

/** Half-width the map covers for a scene (see steadyExtent): the orbits with a margin, and in steps more for legs beyond them. */
export function chainExtent(s: ChainScene, was: number | null = null): number {
  const base = 1.1 * s.orbitExt;
  return base > 0 ? steadyExtent(1.03 * s.legExt, base, 1.2, was) : 1.1 * s.legExt || 1;
}

export interface Box { x: number; y: number; w: number; h: number }
/** Size of the drawings' text (planner.css .lbl), px. */
export const CHAR = 6.7;
export const LINE = 13;

/**
 * Puts labels where they cover neither each other nor what was given to keep clear of. `at` tries places around a point
 * (dx, dy: which side), nearest first and up to `far` lines off, and gives the text's left end and baseline, or null when all are taken.
 * `free` takes a box if it is.
 */
export function labeler(w: number, h: number, taken: Box[]) {
  const free = (b: Box): boolean => {
    if (taken.some((t) => b.x < t.x + t.w && t.x < b.x + b.w && b.y < t.y + t.h && t.y < b.y + b.h)) return false;
    taken.push(b);
    return true;
  };
  const place = (text: string, x: number, y: number, side: 1 | -1, far = 2): [number, number] | null => {
    const tw = text.length * CHAR;
    for (let d = 0; d <= far; d++) {
      for (const [dx, dy] of [[side, 0], [side, 1], [side, -1], [0, 1], [0, -1], [-side, 0], [-side, 1], [-side, -1]]) {
        const cx = x + dx * (tw / 2 + 10), cy = y + dy * (LINE * (dx ? 0.8 : 1.2)) + Math.sign(dy) * d * LINE;
        const b = { x: cx - tw / 2, y: cy - LINE / 2, w: tw, h: LINE };
        if (b.x < 2 || b.y < 2 || b.x + tw > w - 2 || b.y + LINE > h - 2) continue;
        if (free(b)) return [b.x, cy + 4];
      }
    }
    return null;
  };
  return Object.assign(place, { free });
}

/** The longest of 1, 2, 5 times a power of ten that is no longer than `m`. */
function roundLength(m: number): number {
  const p = 10 ** Math.floor(Math.log10(m));
  return (m >= 5 * p ? 5 : m >= 2 * p ? 2 : 1) * p;
}

/** How to draw the map: its size, px; how much of the plane it covers; and the leg being changed (0-based), or -1. */
export interface MapView { w: number; h: number; ext?: number; active?: number; /** Zoomed: what of the plane is shown, m (as wide for its height as the map). */ view?: PlotView; /** What lies over its top right corner, px. */ corner?: { w: number; h: number } }

/** Dots this close together, px, and so many of them, have one label: the planets near the Sun on a map with Pluto on it. */
const CLOSE = 10;
const CROWD = 4;
/** Groups of places that lie together, by index, each around its first. */
function crowds(at: readonly (readonly [number, number])[]): number[][] {
  const groups: number[][] = [];
  at.forEach(([x, y], i) => {
    const g = groups.find(([j]) => Math.hypot(at[j][0] - x, at[j][1] - y) < CLOSE);
    if (g) g.push(i);
    else groups.push([i]);
  });
  return groups.filter((g) => g.length >= CROWD);
}
/** Stops by their numbers: "1–5, 7". */
function numbers(g: readonly number[]): string {
  const runs: number[][] = [];
  for (const i of g) {
    if (runs.length && runs[runs.length - 1][1] === i - 1) runs[runs.length - 1][1] = i;
    else runs.push([i, i]);
  }
  return runs.map(([a, b]) => (a === b ? `${a + 1}` : `${a + 1}–${b + 1}`)).join(', ');
}

/** Top-down SVG of the chain: the central body, its members' orbits, Lambert legs, encounter markers. Centered, however wide it is. */
export function chainSvg(p: ChainPicture, { w, h, ext: given, active = -1, view, corner }: MapView = { w: 420, h: 420 }, scene = chainScene(p)): string {
  const legs = p.result.legs;
  const ext = given ?? chainExtent(scene);
  const k = view ? w / (view.x[1] - view.x[0]) : Math.min(w, h) / 2 / ext;
  const [cx, cy] = view ? [-view.x[0] * k, view.y[1] * k] : [w / 2, h / 2];
  const sx = (x: number) => cx + x * k;
  const sy = (y: number) => cy - y * k;
  const path = (pts: Points) => pts.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)).map(([x, y], i) => `${i ? 'L' : 'M'}${fx(sx(x))},${fx(sy(y))}`).join('');
  const out: string[] = [];
  const text = (at: readonly [number, number], s: string, cls = 'lbl') => out.push(`<text x="${fx(at[0])}" y="${fx(at[1])}" class="${cls}">${esc(s)}</text>`);
  out.push(`<svg class="pl-chain-map" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Top-down view of the chain: ${esc(p.names.join(' to '))}" xmlns="http://www.w3.org/2000/svg">`);
  for (const o of scene.orbits) out.push(`<path d="${path(o.pts)}" fill="none" stroke="${bodyColor(o.id)}" stroke-opacity="0.35" stroke-dasharray="3 4"/>`);
  out.push(`<circle cx="${fx(cx)}" cy="${fx(cy)}" r="5" fill="${p.color ?? '#ffd24a'}"/>`);
  scene.legs.forEach((pts, i) => {
    const l = legs[i];
    if (p.gaps?.[i]) return;
    const ok = Number.isFinite(l.v1[0]);
    const res = l.resonant;
    // Resonant returns in green (a 2 pi return draws a closed loop: the spacecraft's whole orbit); multi-revolution legs loop too.
    const col = !ok ? '#ff6b6b' : res ? '#7fe0c0' : '#ffffff';
    const kind = res ? 'resonant' : l.revs > 0 ? 'multirev' : 'lambert';
    out.push(`<path class="pl-leg" data-leg="${i + 1}" data-kind="${kind}"${i === active ? ' data-active="true"' : ''} d="${path(pts)}${res && res.ratio !== 'half' && ok ? 'Z' : ''}" fill="none" stroke="${col}" stroke-width="${i === active ? 3.5 : 1.75}"${active >= 0 && i !== active ? ' stroke-opacity="0.55"' : ''}${ok ? '' : ' stroke-dasharray="6 4"'}/>`);
  });
  // The dots first, then their names, then the legs', each clear of all before it.
  const flyIdx = new Map(p.result.flybys.map((f, i) => [i + 1, f]));
  const at = p.seq.map((_, i): [number, number] => {
    const [x, y] = toPlane(p.states[i], p.plane);
    return [sx(x), sy(y)];
  });
  const place = labeler(w, h, [{ x: cx - 6, y: cy - 6, w: 12, h: 12 }, { x: 0, y: 0, w: 15 * CHAR + 8, h: 2 * LINE + 6 }, { x: 0, y: h - 30, w: 60, h: 30 }, ...(corner ? [{ x: w - corner.w, y: 0, ...corner }] : []), ...at.map(([x, y]) => ({ x: x - 7, y: y - 7, w: 14, h: 14 }))]);
  const crowd = crowds(at);
  p.seq.forEach((id, i) => {
    const [x, y] = at[i];
    const f = flyIdx.get(i);
    const ring = f ? VERDICT_COLOR[verdict(f)] : i === 0 ? '#8fd0ff' : '#c9a0ff';
    const role = i === 0 ? 'depart' : i === p.seq.length - 1 ? 'arrive' : 'flyby';
    const name = `${i + 1}. ${p.names[i]}`;
    out.push(`<g class="pl-enc" data-role="${role}"><title>${esc(name)} (${role})</title><circle cx="${fx(x)}" cy="${fx(y)}" r="5" fill="${bodyColor(id)}" stroke="${ring}" stroke-width="2.5"/>`);
    const group = crowd.find((g) => g.includes(i));
    const label = !group ? name : group[0] === i ? numbers(group) : '';
    const to = label && place(label, x, y, x < cx ? -1 : 1);
    if (to) text(to, label);
    out.push('</g>');
  });
  scene.steps.forEach((pts, i) => {
    const l = legs[i];
    const res = l.resonant;
    const name = `Leg ${i + 1}${res ? ` (${res.ratio === 'half' ? 'half-period' : res.ratio})` : l.revs > 0 ? ` (${l.revs} rev${l.revs > 1 ? 's' : ''})` : ''}${p.gaps?.[i] ? ': not one arc' : ''}`;
    for (const part of res && res.ratio !== 'half' ? [0.25, 0.5, 0.75] : view ? [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9] : [0.5, 0.35, 0.65]) {
      const m = pts[Math.floor((pts.length - 1) * part)];
      if (!m || !Number.isFinite(m[0] + m[1])) continue;
      // (Farther from its line it would seem to be about another; without room there is none.)
      const to = place(name, sx(m[0]), sy(m[1]), m[0] < 0 ? -1 : 1, i === active ? 2 : 0);
      if (!to) continue;
      text(to, name, 'lbl leg');
      break;
    }
  });
  const long = p.bar === null ? roundLength((w / 5) / k) : 1.495978707e11;
  const bar = long * k;
  if (bar > 20 && bar < w - 40) out.push(`<path d="M10,${fx(h - 9)}h${fx(bar)}" stroke="#889" stroke-width="2"/><text x="10" y="${fx(h - 14)}" class="lbl">${p.bar === null ? `${(long / 1e3).toLocaleString('en-US')} km` : '1 AU'}</text>`);
  out.push(`<text x="8" y="15" class="lbl dim">Top-down view</text><text x="8" y="${15 + LINE}" class="lbl dim">Dashed: orbits</text>`);
  out.push('</svg>');
  return out.join('');
}

// -- Close-up of a flyby --------------------------------------------------------------

/** How the body flown past moves: its velocity about what it goes around (m/s, ICRF), which side its orbit goes counterclockwise seen from (any length), and the name of what it goes around. */
export interface PassMotion { v: V3; north: V3; center: string }

/** The motion of a body with this state about its center (m, m/s). */
export const motionOf = (s: V3, center: string): PassMotion => ({ v: [s[3], s[4], s[5]], north: cross([s[0], s[1], s[2]], [s[3], s[4], s[5]]), center });

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Unit vector, or null for one that has no direction. */
const unit = (v: V3): V3 | null => {
  const n = mag(v);
  return n > 0 && Number.isFinite(n) ? v.map((x) => x / n) : null;
};
/** Direction of a × b, or null where they are too nearly parallel (or either is nothing) for there to be one. */
const across = (a: V3, b: V3, least = 1e-9): V3 | null => {
  const [p, q] = [unit(a), unit(b)];
  const c = p && q && cross(p, q);
  return c && mag(c) > least ? unit(c) : null;
};

/** The plane a close-up is drawn in, from the side it is looked at. */
export interface PassFrame {
  /** Across the picture and up in it; toward the viewer. */
  right: V3;
  up: V3;
  toward: V3;
  /** Part of the body's velocity that is in the plane, 0..1, and its angle to the plane, rad. */
  along: number;
  tilt: number;
  /** How far to the left the center is: 1, all in the plane; 0, in front of the picture or behind it. */
  left: number;
}

/** Less of the body's motion than this in the plane is no direction: it goes straight through the picture. */
const THROUGH = 0.02;

/**
 * The plane of the way in and out, turned so that the body's motion about its center is up, and seen from the side that
 * has the center on the left. (Always possible: with n toward the viewer, n × v is to the left, and its product with the
 * direction to the center is n · (r × v) / |r|.) Without a turn there is no such plane: then the one with the way in and
 * the body's motion. A motion straight through the picture comes toward the viewer, with north up.
 */
export function passFrame(vIn: V3, vOut: V3, { v, north }: PassMotion): PassFrame | null {
  const [V, N] = [unit(v), unit(north)];
  if (!V || !N || !unit(vIn) || !unit(vOut)) return null;
  const n = across(vIn, vOut) ?? across(vIn, v) ?? N;
  const inPlane = Math.hypot(...V.map((x, k) => x - dot(V, n) * n[k]));
  const through = inPlane < THROUGH;
  const side = dot(n, through ? V : N);
  const toward = side < 0 ? n.map((x) => -x) : n;
  const right = across(through ? N : V, toward) ?? planeOf(toward).x;
  const up = cross(toward, right);
  const inward = across(N, V);
  return { right, up, toward, along: through ? 0 : Math.min(1, inPlane), tilt: Math.acos(Math.min(1, inPlane)), left: inward ? -dot(inward, right) : 0 };
}

/** The close-up's own units (it is drawn at any width). The planet is in the middle: the closest approach can be on any side. */
const PASS = { w: 160, h: 120, cx: 80, cy: 60, half: 57 };
/** Of the half-height it covers, how far from the planet a periapsis can be. */
const PASS_REACH = 0.88;
/** Half-height it covers, in lowest safe radii, for the usual pass. */
const PASS_USUAL = 3.6;
/** Each step out makes the planet this much smaller; after the last one a pass is off the picture. */
const PASS_STEP = 3;
const PASS_STEPS = 3;
/** Size of its text (planner.css .pl-flyby-svg .lbl). */
const PASS_CHAR = 5.2;
const PASS_LINE = 9;
/** The arrow of the planet's motion, when all of that is in the plane. */
const PASS_ARROW = 26;

/**
 * Half-height a close-up covers, m: always the same for a pass within some 3 radii, so the planet keeps its size
 * while the pass moves; then out by whole steps (steadyExtent). A pass beyond the last step is not in the picture
 * (`off`), which goes back to the planet at its usual size.
 */
export function passExtent(f: Pick<FlybyReport, 'rpPowered' | 'minRadius'>, was: number | null = null): { ext: number; zoom: number; off: boolean } {
  const base = PASS_USUAL * f.minRadius;
  const rp = Number.isNaN(f.rpPowered) ? 0 : f.rpPowered;
  const ext = steadyExtent(rp / PASS_REACH, base, PASS_STEP, was);
  const zoom = Math.round(ext / base);
  return zoom > PASS_STEP ** PASS_STEPS ? { ext: base, zoom: 1, off: true } : { ext, zoom, off: false };
}

/** Both speeds are there, so the pass can be worked out (a leg next to it with no transfer has none). */
export const solved = (f: FlybyReport): boolean => Number.isFinite(f.vInfInMag) && Number.isFinite(f.vInfOutMag) && f.vInfInMag > 0 && f.vInfOutMag > 0;

/**
 * The way past the planet in a frame's plane, m, x to the right and y up, from the planet: the closest approach, and
 * from there back along the way in and on along the way out, to `far` from the planet (hyperbola branches of the powered-flyby model).
 */
export function passPath(f: FlybyReport, mu: number, frame: PassFrame, far: number): { periapsis: [number, number]; before: [number, number][]; after: [number, number][] } {
  // (A turn no pass can make has no periapsis: as good as straight at the center.)
  const rp = f.rpPowered > 0 ? Math.min(f.rpPowered, 1e30) : 1e-3 * f.radius;
  const angle = (v: V3) => Math.atan2(dot(v, frame.up), dot(v, frame.right));
  const spin = dot(cross(f.vInfIn, f.vInfOut), frame.toward) < 0 ? -1 : 1;
  const half = (vinf: number) => Math.asin(1 / eccentricity(vinf, mu, rp));
  const [a, b] = [half(f.vInfInMag), half(f.vInfOutMag)];
  // Where the closest approach turns by more or less than is asked for, it is off by as much on the way in as on the way out.
  const heading = angle(f.vInfIn) + spin * (a + (turnAngle(f.vInfIn, f.vInfOut) - a - b) / 2);
  const at = heading - (spin * Math.PI) / 2;
  const [c, s] = [Math.cos(at), Math.sin(at)];
  const branch = (vinf: number, way: 1 | -1) => {
    // By hyperbolic anomaly: even steps for a flat pass and for a needle.
    const size = mu / (vinf * vinf);
    const e = eccentricity(vinf, mu, rp);
    const end = Math.acosh(Math.max(1, (far / size + 1) / e));
    return Array.from({ length: 41 }, (_, i): [number, number] => {
      const H = (end * i) / 40;
      const [x, y] = [size * (e - Math.cosh(H)), way * spin * size * Math.sqrt(e * e - 1) * Math.sinh(H)];
      return [c * x - s * y, s * x + c * y];
    });
  };
  return { periapsis: [rp * c, rp * s], before: branch(f.vInfInMag, -1), after: branch(f.vInfOutMag, 1) };
}

/** Whether two boxes share any of the picture. */
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * Close-up of one flyby in its own plane, to scale: the planet, its minimum-altitude ring, and the way in and out. The
 * planet's motion about its center (`motion`) is always up, along its orbit (dashed; straight at this scale), with the
 * center on the left. So a closest approach in the upper half is ahead of the planet and takes speed off, and one in the
 * lower half is behind it and adds some. The arrow is as long as the part of that motion that is in the plane.
 * `f` null, or without a solution: only the planet, in a frame of the same size.
 */
export function flybySvg(f: FlybyReport | null, mu: number, body: string, name: string, motion: PassMotion | null, was: number | null = null): string {
  const { w, h, cx, cy, half } = PASS;
  const frame = f && motion && mu > 0 && solved(f) ? passFrame(f.vInfIn, f.vInfOut, motion) : null;
  const v = f && frame ? verdict(f) : 'none';
  const col = v === 'none' ? '#778' : VERDICT_COLOR[v];
  const [R, low] = f ? [f.radius, f.minRadius] : [1, 1];
  const { ext, zoom, off } = f && frame ? passExtent(f, was) : { ext: PASS_USUAL * low, zoom: 1, off: false };
  const k = half / ext;
  const said = v === 'none' ? 'no pass to show' : VERDICT_TEXT[v];
  const out = [`<svg class="pl-flyby-svg" data-verdict="${v}" data-zoom="${off ? 'off' : zoom}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(name)} flyby close-up: ${esc(said)}" xmlns="http://www.w3.org/2000/svg">`];
  const disk = Math.max(1.5, R * k);
  const path = f && frame ? passPath(f, mu, frame, 4 * ext) : null;
  if (frame) out.push(`<title>${esc(passTitle(frame, name, motion!.center, path!.periapsis[1], v === 'ok'))}</title>`);
  out.push(`<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" fill="#0b0f18" rx="4" stroke="${col}" stroke-opacity="0.6"/>`);
  const color = bodyColor(body);
  if (frame && frame.along > 0) out.push(`<path class="pl-pass-orbit" d="M${cx},${h - 1}V1" stroke="${color}" stroke-opacity="0.7" stroke-dasharray="3 4"/>`);
  if (low > R) out.push(`<circle cx="${cx}" cy="${cy}" r="${fx(low * k)}" fill="#6aa0ff" fill-opacity="0.15" stroke="#6aa0ff" stroke-opacity="0.5" stroke-dasharray="3 3"/>`);
  out.push(`<circle class="pl-planet" cx="${cx}" cy="${cy}" r="${fx(disk)}" fill="${color}" fill-opacity="0.85"/>`);
  if (!f || !frame || !path) return [...out, '</svg>'].join('');

  const tip = cy - disk - PASS_ARROW * frame.along;
  if (frame.along > 0) out.push(`<path class="pl-pass-motion" d="M${cx},${fx(cy - disk)}V${fx(tip)}M${cx - 3.5},${fx(tip + 4.5)}L${cx},${fx(tip)}L${cx + 3.5},${fx(tip + 4.5)}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>`);
  // Coming straight at the viewer: the point of the arrow.
  else out.push(`<circle class="pl-pass-motion" cx="${cx}" cy="${cy}" r="2" fill="#0b0f18"/>`);

  // Texts go where they cover the least: the arrow and each other above all, then the line.
  const boxes: Box[] = [{ x: cx - 5, y: tip - 2, w: 10, h: cy - tip }, { x: cx - disk, y: cy - disk, w: 2 * disk, h: 2 * disk }];
  const line: [number, number][] = [];
  const text = (s: string, places: readonly (readonly [number, number])[]) => {
    const tw = s.length * PASS_CHAR;
    let best: Box | null = null, least = Infinity;
    for (const [x, y] of places) {
      const b = { x: Math.max(4, Math.min(w - 4 - tw, x)), y: Math.max(3, Math.min(h - 3 - PASS_LINE, y)), w: tw, h: PASS_LINE };
      const cost = boxes.reduce((sum, t) => sum + 10 * overlap(b, t), 0) + line.filter(([px, py]) => px > b.x - 1 && px < b.x + tw + 1 && py > b.y - 1 && py < b.y + PASS_LINE + 1).length;
      if (cost < least) [best, least] = [b, cost];
    }
    if (!best) return;
    boxes.push(best);
    out.push(`<text x="${fx(best.x)}" y="${fx(best.y + 7)}" class="lbl">${esc(s)}</text>`);
  };
  const ends: { s: string; x: number; y: number }[] = [];
  if (off) {
    // Which way it is.
    const [x, y] = path.periapsis, d = Math.hypot(x, y) || 1;
    boxes.push({ x: cx + (50 * x) / d - 8, y: cy - (50 * y) / d - 8, w: 16, h: 16 });
    out.push(`<path class="pl-pass-off" d="M-4,-5L4,0L-4,5" transform="translate(${fx(cx + (50 * x) / d)},${fx(cy - (50 * y) / d)}) rotate(${fx((Math.atan2(-y, x) * 180) / Math.PI)})" fill="none" stroke="${col}" stroke-width="2"/>`);
  } else {
    const [a, b] = [path.before, path.after].map((pts) => pts.map(([x, y]): [number, number] => [cx + x * k, cy - y * k]));
    const all = [...a.slice(1).reverse(), ...b];
    out.push(`<polyline points="${all.map(([x, y]) => `${fx(x)},${fx(y)}`).join(' ')}" fill="none" stroke="${col}" stroke-width="2"/>`);
    out.push(`<circle class="pl-pass-low" cx="${fx(cx + path.periapsis[0] * k)}" cy="${fx(cy - path.periapsis[1] * k)}" r="3" fill="${col}"/>`);
    const inside = ([x, y]: readonly [number, number]) => x > 9 && y > 9 && y < h - 9 && x < w - 9;
    for (let i = 1; i < all.length; i++) {
      const [[x0, y0], [x1, y1]] = [all[i - 1], all[i]];
      const n = Math.min(60, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 3));
      for (let j = 0; j < n; j++) line.push([x0 + ((x1 - x0) * j) / n, y0 + ((y1 - y0) * j) / n]);
    }
    // Arrowheads where the way in enters the picture and the way out leaves it.
    const edge = (pts: [number, number][], s: string, way: 1 | -1) => {
      const i = pts.findIndex((p) => !inside(p));
      if (i < 1) return;
      const [[x0, y0], [x1, y1]] = [pts[i - 1], pts[i]];
      // (The place on that step where it comes to the edge: steps are long there.)
      let [near, far] = [0, 1];
      for (let j = 0; j < 12; j++) {
        const m = (near + far) / 2;
        if (inside([x0 + m * (x1 - x0), y0 + m * (y1 - y0)])) near = m;
        else far = m;
      }
      const [x, y] = [x0 + near * (x1 - x0), y0 + near * (y1 - y0)];
      const deg = (Math.atan2(way * (y1 - y0), way * (x1 - x0)) * 180) / Math.PI;
      out.push(`<path d="M-4,-4L5,0L-4,4z" transform="translate(${fx(x)},${fx(y)}) rotate(${fx(deg)})" fill="#ddd"/>`);
      boxes.push({ x: x - 5, y: y - 5, w: 10, h: 10 });
      ends.push({ s, x, y });
    };
    edge(a, 'in', -1);
    edge(b, 'out', 1);
  }
  for (const { s, x, y } of ends) {
    const tw = s.length * PASS_CHAR;
    text(s, [[x + 8, y - 4], [x - 8 - tw, y - 4], [x + 6, y - 14], [x - 6 - tw, y - 14], [x + 6, y + 6], [x - 6 - tw, y + 6], [x - tw / 2, y - 16], [x - tw / 2, y + 8]]);
  }
  if (off || zoom > 1) {
    const s = off ? 'Off the picture' : `Zoomed out ${zoom}×`;
    const x = w - 5 - s.length * PASS_CHAR;
    text(s, [[5, h - 13], [x, h - 13], [5, 5], [x, 5]]);
  }
  // Not where the center is nearly in front of the picture or behind it.
  if (frame.left > 0.25) text(`← ${motion!.center}`, [cy - 5, cy - 18, cy + 9, cy - 31, cy + 22, 5, h - 13].map((y) => [5, y] as const));
  out.push('</svg>');
  return out.join('');
}

/** What the picture shows, in words. `height`: how far up the closest approach is; `free`: without a burn, which has a say in the speed too. */
function passTitle(frame: PassFrame, name: string, center: string, height: number, free: boolean): string {
  const moves = frame.along > 0 ? `${name} moves up, along its orbit around ${center} (dashed)` : `${name} moves toward you, straight through this picture, on its orbit around ${center}`;
  const off = frame.along > 0 && frame.tilt * DEG >= 0.5 ? `, and ${(frame.tilt * DEG).toFixed(0)}° out of this picture: its arrow is shorter for it` : '';
  return `${moves}${off}.${frame.along > 0 ? ` The closest approach is ${height > 0 ? 'ahead of' : 'behind'} it${free ? `, which ${height > 0 ? 'takes speed off' : 'adds speed'}` : ''}.` : ''}`;
}
