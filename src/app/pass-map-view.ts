/**
 * The Flyby chain tab's "Where next?" map, without the page (pass-map.ts has that): what is on it and its picture. Every orbit about
 * the Sun is a point, its periapsis across and its apoapsis up; a flyby keeps its v∞, so what it can do is one line
 * (a Tisserand graph; the math is planning/tisserand.ts). The chain's legs are the orbits really flown, from their
 * Lambert or resonant solutions; the colors, other planets' lines, and which planets the line reaches, are the idealization.
 */
import { bodyColor, CHAR, labeler, LINE, type Box } from './flyby-view';
import { arrivalLeast, ballisticPeriapsis, circular, crossings, curve, meetingAt, onePass, orbitAt, orbitPeriod, orbitThrough, passesNeeded, resonancePumps, type ChainResult, type CurvePoint, type Meeting, type Orbit, type Ratio } from './planning-layer';
import { contour, contourLevels, viridis } from './porkchop-view';

export const AU = 149_597_870_700;
const DEG = 180 / Math.PI;

export interface MapBody { id: string; name: string; gm: number; orbit: Orbit }

export interface PassMapData {
  /** The stops, in order. */
  stops: readonly MapBody[];
  result: ChainResult;
  muSun: number;
  /** The flyby looked at (0-based stop; 0: the launch), and the planet the colors are about. */
  stop: number;
  goal: MapBody;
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
  /** The other planets of the chain, each with its v∞ there, as circles in one plane; and where such a line crosses the pass's. */
  others: { id: string; name: string; w: number; line: CurvePoint[]; cross: CurvePoint[] }[];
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
    const { w, pump, crank } = meetingAt(at, vInf);
    const gm = stops[stop].gm;
    const minRadius = launch ? 0 : f.minRadius;
    const reach: [number, number] = launch ? [0, Math.PI] : onePass(w, pump, gm, minRadius);
    const passes = (to: number) => (launch ? 1 : passesNeeded(w, pump, to, gm, minRadius));
    const all = curve(at, w, crank, mu, 0, Math.PI, 180);
    const near = launch ? all : curve(at, w, crank, mu, ...reach, 60);
    pass = {
      launch, at, w, crank, gm, minRadius, pump, reach, all, near,
      // (A return needs an orbit to arrive on: from the launch there is none.)
      marks: launch ? [] : resonancePumps(at, w, mu, d.ratios).flatMap((q) => {
        const o = orbitAt(at, w, q.pump, crank, mu);
        return o ? [{ ...q, ...o, passes: passes(q.pump) }] : [];
      }),
      targets: d.bodies.flatMap((b) => {
        if (b.id === stops[stop].id) return [];
        const [one, more] = [target(near, b.orbit, mu), target(all, b.orbit, mu)];
        const t = one ?? more;
        // (Within reach of one pass or not is about the orbits that get there at all, not about the slowest.)
        const from = one || !more ? 1 : Math.min(...all.filter((o) => arrivalLeast(o, b.orbit, mu, 2)).map((o) => passes(o.pump)));
        return t ? [{ ...t, id: b.id, name: b.name, passes: from }] : [];
      }),
    };
  }
  const others: PassScene['others'] = [];
  stops.forEach((b, i) => {
    if (b.id === stops[stop]?.id || others.some((o) => o.id === b.id)) return;
    const w = i === 0 ? size(r.departureVInf) : i === stops.length - 1 ? r.arrivalVInf : r.flybys[i - 1].vInfInMag;
    if (!Number.isFinite(w)) return;
    const a = (b.orbit.rp + b.orbit.ra) / 2;
    others.push({ id: b.id, name: b.name, w, line: curve(circular(a, mu), w, 0, mu), cross: pass ? crossings(pass.at, pass.w, pass.crank, a, w, mu) : [] });
  });
  return { pass, legs, others };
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
  /** At the goal; null: the orbit does not come that far. */
  arrival: ReturnType<typeof arrivalLeast>;
}

export function passInfo(p: Pass, pump: number, goal: Orbit, mu: number): PassInfo | null {
  const orbit = orbitAt(p.at, p.w, pump, p.crank, mu);
  if (!orbit) return null;
  return {
    pump, orbit, period: orbitPeriod(orbit, mu), mark: p.marks.find((m) => Math.abs(m.pump - pump) < 1e-9) ?? null,
    target: p.targets.find((t) => Math.abs(t.pump - pump) < 1e-9) ?? null,
    passes: p.launch ? 1 : passesNeeded(p.w, p.pump, pump, p.gm, p.minRadius), rp: ballisticPeriapsis(p.w, p.gm, Math.abs(pump - p.pump)), arrival: arrivalLeast(orbit, goal, mu),
  };
}

/** The slowest arrival at the goal that a line's orbits allow, m/s; null when none comes that far. */
export function slowest(line: readonly Orbit[], goal: Orbit, mu: number): number | null {
  let least = Infinity;
  for (const o of line) least = Math.min(least, arrivalLeast(o, goal, mu)?.least ?? Infinity);
  return Number.isFinite(least) ? least : null;
}

// -- The picture --------------------------------------------------------------------

type Span = readonly [number, number];
/** Periapsis and apoapsis covered, m, both on a log scale. They depend on the planets alone, so that a drag moves only what is flown. */
export interface MapAxes { x: Span; y: Span }

export function mapAxes(stops: readonly MapBody[], goal: MapBody): MapAxes {
  const all = [...stops, goal].map((b) => b.orbit);
  // (No orbit lower than the innermost planet that is left again is of use.)
  const left = stops.slice(0, -1).map((b) => b.orbit.rp);
  const most = Math.max(...all.map((o) => o.ra));
  return { x: [0.6 * Math.min(...all.map((o) => o.rp)), 1.1 * most], y: [0.85 * Math.min(...left, most), 2.6 * most] };
}

export interface MapFrame { w: number; h: number; l: number; t: number; r: number; b: number }
export const mapFrame = (w: number, h: number): MapFrame => ({ w, h, l: 40, t: 6, r: w - 8, b: h - 34 });

/** Whether an orbit is on the map. */
export const onMap = (a: MapAxes, o: Orbit): boolean => o.rp >= a.x[0] && o.rp <= a.x[1] && o.ra >= a.y[0] && o.ra <= a.y[1];

/** Between a value and its place, px. */
export function mapScale(f: MapFrame, a: MapAxes): { x: (v: number) => number; y: (v: number) => number } {
  const at = (v: number, [lo, hi]: Span) => Math.log(v / lo) / Math.log(hi / lo);
  return { x: (v) => f.l + at(v, a.x) * (f.r - f.l), y: (v) => f.b - at(v, a.y) * (f.b - f.t) };
}

/** Samples of the colors, each way, and how far above the lowest they go, m/s. */
export const HEAT_N = 80;
const HEAT_SPAN = 12e3;

export interface Heat { rgba: Uint8ClampedArray; lines: { level: number; seg: number[] }[] }

/** The slowest arrival at a planet from each orbit of the map: colors (row 0 at the bottom), and lines of equal v∞ in cells. */
export function heat(a: MapAxes, goal: Orbit, mu: number): Heat {
  const v = new Float64Array(HEAT_N * HEAT_N).fill(NaN);
  const at = (i: number, [lo, hi]: Span) => lo * (hi / lo) ** (i / (HEAT_N - 1));
  let min = Infinity;
  for (let j = 0; j < HEAT_N; j++) for (let i = 0; i < HEAT_N; i++) {
    const o = { rp: at(i, a.x), ra: at(j, a.y) };
    const q = o.rp <= o.ra ? arrivalLeast(o, goal, mu, 12) : null;
    if (q) min = Math.min(min, (v[j * HEAT_N + i] = q.least));
  }
  const rgba = new Uint8ClampedArray(4 * v.length);
  v.forEach((x, k) => {
    if (Number.isFinite(x)) rgba.set([...viridis((x - min) / HEAT_SPAN), 150], 4 * k);
  });
  const levels = Number.isFinite(min) ? contourLevels(min / 1e3, (min + HEAT_SPAN) / 1e3, 6) : [];
  return { rgba, lines: levels.map((level) => ({ level, seg: contour(v, HEAT_N, HEAT_N, level * 1e3) })) };
}

const TICKS = [0.1, 0.2, 0.3, 0.5, 0.7, 1, 1.5, 2, 3, 5, 7, 10, 15, 20, 30, 50, 100];
const fx = (v: number) => v.toFixed(1);
const DARK = '#0b0f18';

/** The map's picture, over its colors. `at`: the pump angle pointed at. */
export function passMapSvg(s: PassScene, d: PassMapData, f: MapFrame, a: MapAxes, h: Heat, at: number | null, label: string): string {
  const { x, y } = mapScale(f, a);
  const inside = (o: Orbit) => onMap(a, o);
  const place = (o: Orbit): [number, number] => [x(o.rp), y(o.ra)];
  const path = (pts: readonly Orbit[]) => pts.map((o, i) => `${i ? 'L' : 'M'}${place(o).map(fx).join()}`).join('');
  const out = [`<svg class="pl-pass-map" viewBox="0 0 ${f.w} ${f.h}" width="${f.w}" height="${f.h}" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg">`];
  out.push(`<clipPath id="pl-pass-clip"><rect x="${f.l}" y="${f.t}" width="${fx(f.r - f.l)}" height="${fx(f.b - f.t)}"/></clipPath>`);
  out.push(`<rect x="${f.l}" y="${f.t}" width="${fx(f.r - f.l)}" height="${fx(f.b - f.t)}" fill="none" stroke="#3a4256"/>`);
  const text = (px: number, py: number, t: string, cls = '', more = '') => out.push(`<text x="${fx(px)}" y="${fx(py)}" class="lbl ${cls}" ${more}>${t}</text>`);
  // Axes. A label too close to the one before it is left out.
  let last = -Infinity;
  for (const v of TICKS) {
    const px = x(v * AU);
    if (px < f.l || px > f.r) continue;
    out.push(`<path d="M${fx(px)},${f.b}v4" stroke="#889"/>`);
    const tw = String(v).length * CHAR;
    if (px - tw / 2 < last + 6 || px + tw / 2 > f.w) continue;
    text(px, f.b + 15, String(v), 'dim', 'text-anchor="middle"');
    last = px + tw / 2;
  }
  last = Infinity;
  for (const v of TICKS) {
    const py = y(v * AU);
    if (py < f.t || py > f.b) continue;
    out.push(`<path d="M${f.l},${fx(py)}h-4" stroke="#889"/>`);
    if (py > last - LINE) continue;
    text(f.l - 6, py + 4, String(v), 'dim', 'text-anchor="end"');
    last = py;
  }
  text((f.l + f.r) / 2, f.h - 5, 'Closest to the Sun, AU', '', 'text-anchor="middle"');
  const up = 'Farthest from the Sun, AU';
  if (f.b - f.t > up.length * CHAR) text(0, 0, up, '', `text-anchor="middle" transform="translate(11,${fx((f.t + f.b) / 2)}) rotate(-90)"`);

  out.push('<g clip-path="url(#pl-pass-clip)">');
  // (Cells to px: the colors are even on the same log scale.)
  const [kx, ky] = [(f.r - f.l) / (HEAT_N - 1), (f.b - f.t) / (HEAT_N - 1)];
  for (const { seg } of h.lines) {
    let p = '';
    for (let i = 0; i < seg.length; i += 4) p += `M${fx(f.l + seg[i] * kx)},${fx(f.b - seg[i + 1] * ky)}L${fx(f.l + seg[i + 2] * kx)},${fx(f.b - seg[i + 3] * ky)}`;
    if (p) out.push(`<path d="${p}" stroke="#fff" stroke-opacity="0.28" fill="none"/>`);
  }
  for (const o of s.others) out.push(`<path class="pl-other" data-body="${o.id}" d="${path(o.line)}" fill="none" stroke="${bodyColor(o.id)}" stroke-opacity="0.75" stroke-dasharray="2 3"/>`);
  const p = s.pass;
  const col = bodyColor(d.stops[d.stop]?.id ?? '');
  if (p) {
    out.push(`<path d="${path(p.all)}" fill="none" stroke="${DARK}" stroke-width="4"/><path class="pl-line" d="${path(p.all)}" fill="none" stroke="${col}" stroke-width="1.5" stroke-dasharray="6 3"/>`);
    out.push(`<path d="${path(p.near)}" fill="none" stroke="${DARK}" stroke-width="8"/><path class="pl-reach" d="${path(p.near)}" fill="none" stroke="${col}" stroke-width="5"/>`);
  }
  // The planet pointed at: the orbits that meet it that slowly, and the part of the line that comes to it at all.
  const to = p && at !== null ? p.targets.find((t) => t.pump === at) : undefined;
  if (p && to) {
    const orbit = d.bodies.find((b) => b.id === to.id)!.orbit;
    out.push(`<path class="pl-to-line" d="${path(curve(circular((orbit.rp + orbit.ra) / 2, d.muSun), to.w, 0, d.muSun))}" fill="none" stroke="${bodyColor(to.id)}" stroke-width="1.5"/>`);
    out.push(`<path class="pl-to-part" d="${path((to.passes === 1 ? p.near : p.all).filter((o) => arrivalLeast(o, orbit, d.muSun, 2)))}" fill="none" stroke="#fff" stroke-width="2"/>`);
  }
  for (const o of s.others) for (const c of o.cross) out.push(`<circle class="pl-cross" cx="${fx(x(c.rp))}" cy="${fx(y(c.ra))}" r="3" fill="none" stroke="${bodyColor(o.id)}"/>`);
  out.push('</g>');

  const taken: Box[] = [{ x: 0, y: 0, w: f.l, h: f.h }, { x: 0, y: f.b, w: f.w, h: f.h - f.b }];
  const spots: Box[] = [];
  const legs = s.legs.flatMap((o, i) => (o && inside(o) ? [{ i, at: place(o) }] : []));
  const marks = (p?.marks ?? []).filter(inside);
  const targets = (p?.targets ?? []).filter(inside);
  for (const m of [...marks, ...targets]) {
    const [px, py] = place(m);
    spots.push({ x: px - 5, y: py - 5, w: 10, h: 10 });
  }
  for (const { at: [px, py] } of legs) spots.push({ x: px - 8, y: py - 8, w: 16, h: 16 });
  const label1 = labeler(f.w, f.h, [...taken, ...spots]);
  marks.forEach((m) => {
    const [px, py] = place(m);
    const one = m.passes === 1;
    out.push(`<circle class="pl-mark" data-ratio="${m.m}:${m.n}" data-passes="${m.passes}" cx="${fx(px)}" cy="${fx(py)}" r="${one ? 5 : 3.5}" fill="${one ? '#fff' : DARK}" stroke="${one ? DARK : col}" stroke-width="1.5"/>`);
    const to = label1(`${m.m}:${m.n}`, px, py, 1, 1);
    if (to) text(...to, `${m.m}:${m.n}`, one ? 'leg' : 'dim');
  });
  for (const t of targets) {
    const [px, py] = place(t);
    const one = t.passes === 1;
    const k = one ? 7 : 5;
    out.push(`<path class="pl-target" data-body="${t.id}" data-passes="${t.passes}" d="M${fx(px)},${fx(py - k)}l${k},${k}l${-k},${k}l${-k},${-k}z" fill="${one ? bodyColor(t.id) : DARK}" stroke="${one ? '#fff' : bodyColor(t.id)}" stroke-width="1.5"/>`);
    const spot = label1(t.name, px, py, -1, 2);
    if (spot) text(...spot, t.name, '', `style="fill:${bodyColor(t.id)}"`);
  }
  for (const { i, at: [px, py] } of legs) {
    out.push(`<g class="pl-map-leg" data-leg="${i + 1}"><title>Leg ${i + 1}, as flown</title><circle cx="${fx(px)}" cy="${fx(py)}" r="7.5" fill="#1b2233" stroke="#fff" stroke-width="1.5"/><text x="${fx(px)}" y="${fx(py + 4)}" text-anchor="middle" class="lbl leg">${i + 1}</text></g>`);
  }
  // (A planet with a diamond has its name there.)
  for (const o of s.others) {
    if (targets.some((t) => t.id === o.id)) continue;
    const seen = o.line.filter(inside);
    if (!seen.length) continue;
    const e = seen.reduce((q, c) => (c.ra > q.ra ? c : q));
    const to = label1(o.name, ...place(e), 1, 3);
    if (to) text(...to, o.name, '', `style="fill:${bodyColor(o.id)}"`);
  }
  // Lines of equal v∞ say their number where there is room, near the top.
  for (const { level, seg } of h.lines) {
    const t = String(level);
    for (const part of [0.93, 0.8, 0.65, 0.5, 0.35]) {
      const j = part * (HEAT_N - 1);
      const i = seg.findIndex((_, k) => k % 4 === 1 && Math.min(seg[k], seg[k + 2]) <= j && Math.max(seg[k], seg[k + 2]) >= j) - 1;
      if (i < 0) continue;
      const [px, py] = [f.l + seg[i] * kx, f.b - j * ky];
      const b = { x: px - (t.length * CHAR) / 2, y: py - LINE / 2, w: t.length * CHAR, h: LINE };
      if (b.x < f.l + 2 || b.x + b.w > f.r - 2 || !label1.free(b)) continue;
      text(b.x, py + 4, t, 'dim pl-level');
      break;
    }
  }
  if (p && at !== null) {
    const o = orbitAt(p.at, p.w, at, p.crank, d.muSun);
    if (o && inside(o)) out.push(`<circle class="pl-here" data-pump="${(at * DEG).toFixed(2)}" cx="${fx(x(o.rp))}" cy="${fx(y(o.ra))}" r="9" fill="none" stroke="#ff7ac8" stroke-width="2.5"/>`);
  }
  out.push('</svg>');
  return out.join('');
}

/** The pump angle of the pass's line nearest to a point of the map, px, on a return or a planet when one is near; null: nothing near. */
export function pointed(p: Pass, f: MapFrame, a: MapAxes, px: number, py: number): number | null {
  const { x, y } = mapScale(f, a);
  const off = (o: Orbit) => Math.hypot(x(o.rp) - px, y(o.ra) - py);
  const near = <T extends CurvePoint>(all: readonly T[], within: number) => all.reduce<{ pump: number; d: number } | null>((q, o) => {
    const d = off(o);
    return d <= (q?.d ?? within) ? { pump: o.pump, d } : q;
  }, null)?.pump ?? null;
  return near([...p.marks, ...p.targets].filter((o) => onMap(a, o)), 11) ?? near([...p.near, ...p.all], 28);
}

