/**
 * The map of a tour of moons (moon-editor.ts): every orbit about the planet is a point, its closest across and its farthest up, with
 * each moon's lines of equal v∞ (pass-map-view.ts draws those for this map and for "Where next?" of the Flyby chain tab alike).
 * On it the orbits the tour goes through, joined in order and in the color of the moon that turned the ship; what the pass
 * looked at could have done; and the goal. Pointing says what an orbit is, a click on one of the tour's looks at that pass.
 */
import { drawer, enlarger } from './chain-views';
import { el, esc } from './dom';
import { bodyColor, labeler, type Box } from './flyby-view';
import type { MoonGoalAsked, MoonNext, MoonStop } from './moon-types';
import { orbitAfter, nameOf, tourLook, tourPass } from './moon-view';
import { graph, graphSvg, isLarge, mapFrame, mapScale, meets, onLook, type Graph, type MapFrame } from './pass-map-view';
import { orbitPeriod, type Orbit } from './planning-layer';
import type { SystemView } from './system-view';
import { bodyRadius } from './units';

export interface TourOnMap {
  stops: readonly MoonStop[];
  /** The stop looked at (0: the capture); null: none. */
  selected: number | null;
  goal: MoonGoalAsked;
  /** The passes that can come next, the best first, and the one looked at. */
  next?: readonly MoonNext[];
  aimed?: number | null;
  /** What the list says that the map does not show: said under the map while that hides the list. */
  say?: string;
}

const DARK = '#0b0f18';
const fx = (v: number) => v.toFixed(1);

/** An orbit by its distances from the center: "0.79 × 9.2 million km"; `bare`: without the unit. */
export function orbitSize(center: string, o: Orbit, bare = false): string {
  const { unit } = tourLook(center);
  const at = (r: number) => {
    const v = r / unit.size;
    return unit.digits === 2 ? (v < 9.95 ? v.toFixed(2) : v.toFixed(1)) : v < 99.5 && unit.digits ? v.toFixed(1) : Math.round(v).toLocaleString('en-US');
  };
  return `${at(o.rp)} × ${at(o.ra)}${bare ? '' : ` ${unit.unit}`}`;
}

/** The tour's orbits with the stop that leads to each, those that are on the map. */
export function tourPoints(center: string, stops: readonly MoonStop[]): { i: number; o: Orbit }[] {
  const look = tourLook(center);
  return stops.flatMap((z, i) => {
    const o = orbitAfter(center, z);
    return o && onLook(o, look) ? [{ i, o }] : [];
  });
}

const byDistance = (center: string, o: { periapsis: number; apoapsis: number }): Orbit => ({ rp: o.periapsis + bodyRadius(center), ra: o.apoapsis + bodyRadius(center) });
/** The passes that can come next, each at the orbit the ship comes on, those that are on the map. */
export function nextPoints(center: string, next: readonly MoonNext[]): { i: number; o: Orbit }[] {
  const look = tourLook(center);
  return next.flatMap((q, i) => {
    const o = byDistance(center, q.on);
    return onLook(o, look) ? [{ i, o }] : [];
  });
}
/** How large one is drawn: the less there is still to spend, the larger. */
export function nextSize(next: readonly MoonNext[], i: number): number {
  const all = next.flatMap((q) => (q.deadEnd || q.rest === null ? [] : [q.dv + q.rest]));
  const q = next[i];
  if (q.deadEnd || q.rest === null) return 3;
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  return 7.5 - (hi > lo ? 4 * Math.sqrt((q.dv + q.rest - lo) / (hi - lo)) : 0);
}

/** What lies over the moons' lines. */
export function tourSvg(view: SystemView, d: TourOnMap, f: MapFrame, at: Orbit | null, text: string, taken: readonly Box[]): string {
  const { x, y } = mapScale(f);
  const { central } = view;
  const place = (o: Orbit): [number, number] => [x(o.rp), y(o.ra)];
  const path = (pts: readonly Orbit[]) => pts.map((o, i) => `${i ? 'L' : 'M'}${place(o).map(fx).join()}`).join('');
  const out = [`<svg class="pl-tour-map" viewBox="0 0 ${f.w} ${f.h}" width="${f.w}" height="${f.h}" role="img" aria-label="${esc(text)}" xmlns="http://www.w3.org/2000/svg">`];
  out.push(`<clipPath id="pl-tour-clip"><rect x="${f.l}" y="${f.t}" width="${fx(f.r - f.l)}" height="${fx(f.b - f.t)}"/></clipPath><g clip-path="url(#pl-tour-clip)">`);
  const { goal, stops, selected } = d;
  const spots: Box[] = [...taken, { x: 0, y: 0, w: f.l, h: f.h }, { x: 0, y: f.b, w: f.w, h: f.h - f.b }];
  if (goal.kind === 'planet') {
    const ra = goal.apoapsis + bodyRadius(central);
    if (ra > f.look.axes.y[0] && ra < f.look.axes.y[1]) out.push(`<path class="pl-goal" d="M${f.l},${fx(y(ra))}H${fx(Math.min(f.r, x(ra)))}" stroke="#fff" stroke-width="1.5" stroke-dasharray="2 4"/>`);
  } else if (goal.kind === 'moon') {
    const a = view.system.members.find((m) => m.id === goal.moon)?.a;
    if (a) out.push(`<circle class="pl-goal" cx="${fx(x(a))}" cy="${fx(y(a))}" r="9" fill="none" stroke="#fff" stroke-width="1.5" stroke-dasharray="2 4"/>`);
  }
  // What the pass looked at can do, from the orbit it comes on.
  const z = selected === null ? undefined : stops[selected];
  const pass = z && z.kind !== 'capture' ? tourPass(view, z, orbitAfter(central, stops[selected! - 1])) : null;
  if (z && pass) {
    const col = bodyColor(z.body);
    out.push(`<path class="pl-line" d="${path(pass.all)}" fill="none" stroke="${col}" stroke-width="1.5" stroke-dasharray="6 3"/>`);
    out.push(`<path d="${path(pass.near)}" fill="none" stroke="${DARK}" stroke-width="8"/><path class="pl-reach" d="${path(pass.near)}" fill="none" stroke="${col}" stroke-width="5" stroke-opacity="0.75"/>`);
  }
  const points = tourPoints(central, stops);
  points.forEach(({ i, o }, k) => {
    const before = points[k - 1];
    if (before) out.push(`<path class="pl-tour-way" d="${path([before.o, o])}" stroke="${DARK}" stroke-width="4"/><path d="${path([before.o, o])}" stroke="${bodyColor(stops[i].body)}" stroke-width="2"/>`);
  });
  const next = d.next ?? [];
  const aim = d.aimed == null ? undefined : next[d.aimed];
  if (aim) {
    // The way there, and what the pass there could do then.
    const o = byDistance(central, aim.on);
    const col = bodyColor(aim.body);
    const can = tourPass(view, { ...aim.tour.stops[aim.tour.stops.length - 1], vInf: aim.vInf }, o);
    if (can) out.push(`<path d="${path(can.near)}" fill="none" stroke="${DARK}" stroke-width="7"/><path class="pl-reach" d="${path(can.near)}" fill="none" stroke="${col}" stroke-width="4" stroke-opacity="0.75"/>`);
    const from = points.at(-1);
    if (from) out.push(`<path d="${path([from.o, o])}" stroke="${bodyColor(aim.tour.stops.at(-2)!.body)}" stroke-width="2" stroke-dasharray="3 3"/>`);
  }
  out.push('</g>');
  const near0 = nextPoints(central, next);
  for (const { o } of near0) { const [px, py] = place(o); spots.push({ x: px - 5, y: py - 5, w: 10, h: 10 }); }
  for (const { o } of points) { const [px, py] = place(o); spots.push({ x: px - 4, y: py - 4, w: 8, h: 8 }); }
  const near = labeler(f.w, f.h, spots);
  for (const { i, o } of points) {
    if (i === selected) continue;
    const [px, py] = place(o);
    out.push(`<circle class="pl-tour-orbit" data-stop="${i}" cx="${fx(px)}" cy="${fx(py)}" r="${i ? 3.5 : 5}" fill="${i ? bodyColor(stops[i].body) : '#fff'}" stroke="${DARK}" stroke-width="1"/>`);
  }
  // The best on top of the others.
  for (const { i, o } of [...near0].reverse()) {
    const q = next[i];
    const [px, py] = place(o).map(fx);
    const r = fx(nextSize(next, i));
    const at = `data-next="${i}" cx="${px}" cy="${py}" r="${r}"`;
    out.push(q.deadEnd ? `<circle class="pl-next-dot dead" ${at} fill="${DARK}" stroke="${bodyColor(q.body)}" stroke-width="1"/>` : `<circle class="pl-next-dot" ${at} fill="${bodyColor(q.body)}" stroke="#fff" stroke-width="1.5"/>`);
  }
  for (const { i, o } of near0.slice(0, 3)) {
    if (next[i].deadEnd || next[i].rest === null) continue;
    const text = `${nameOf(next[i].body)} ${Math.round(next[i].dv + next[i].rest!).toLocaleString('en-US')} m/s`;
    const spot = near(text, ...place(o), 1, 1);
    if (spot) out.push(`<text x="${fx(spot[0])}" y="${fx(spot[1])}" class="lbl">${esc(text)}</text>`);
  }
  if (aim) {
    const [px, py] = place(byDistance(central, aim.on));
    out.push(`<circle cx="${fx(px)}" cy="${fx(py)}" r="11" fill="none" stroke="#fff" stroke-width="2"/>`);
  }
  const last = points.at(-1);
  for (const { i, o } of points) {
    if (i === selected || !(i === 0 || i === last?.i || points.length < 12 || i % 5 === 0)) continue;
    const text = i === 0 ? 'Capture' : String(i);
    const spot = near(text, ...place(o), 1, 1);
    if (spot) out.push(`<text x="${fx(spot[0])}" y="${fx(spot[1])}" class="lbl">${text}</text>`);
  }
  const own = points.find((p) => p.i === selected);
  if (own) {
    const [px, py] = place(own.o);
    out.push(`<g class="pl-map-leg" data-stop="${own.i}"><circle cx="${fx(px)}" cy="${fx(py)}" r="9" fill="#1b2233" stroke="#fff" stroke-width="1.5"/><text x="${fx(px)}" y="${fx(py + 4)}" text-anchor="middle" class="lbl leg">${own.i || 'C'}</text></g>`);
  }
  if (at && onLook(at, f.look)) out.push(`<circle class="pl-here" cx="${fx(x(at.rp))}" cy="${fx(y(at.ra))}" r="12" fill="none" stroke="#ff7ac8" stroke-width="2"/>`);
  out.push('</svg>');
  return out.join('');
}

export class MoonMap {
  private readonly lines = el('div', { className: 'pl-where-svg' });
  private readonly svg = el('div', { className: 'pl-where-svg' });
  private readonly pic = el('div', { className: 'pl-where-pic' }, this.lines, this.svg);
  private readonly text = el('div', { className: 'pl-where-text pl-tour-text' });
  private readonly big = enlarger((on) => {
    this.enlarge(on);
    this.draw();
  });
  // (The button lies in the corner where no orbit is: none is closer at its farthest than at its closest. Not in the picture, which takes clicks.)
  readonly root = el('div', { className: 'pl-where pl-tour-where' },
    el('div', { className: 'pl-tour-pic' }, this.pic, el('div', { className: 'pl-map-btns' }, this.big.btn)), this.text);
  private readonly paint = drawer(this.svg);
  private view: SystemView | null = null;
  private d: TourOnMap = { stops: [], selected: null, goal: { kind: 'capture' } };
  private size = { w: 0, h: 0 };
  private graph: { of: string; g: Graph } | null = null;
  private drawn: { of: string; taken: Box[] } = { of: '', taken: [] };
  /** What is pointed at: an orbit, of the tour (`stop`) or not. */
  private at: { o: Orbit; stop: number | null; next: number | null } | null = null;

  constructor(private readonly select: (stop: number) => void, private readonly next: { aim(i: number): void; pick(i: number): void }, private readonly enlarge: (on: boolean) => void) {
    new ResizeObserver(([e]) => {
      this.size = { w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) };
      this.draw();
    }).observe(this.pic);
    this.pic.addEventListener('pointermove', (e) => this.point(e));
    this.pic.addEventListener('pointerleave', () => { this.at = null; this.pic.classList.remove('can'); this.draw(); });
    this.pic.addEventListener('click', (e) => {
      this.point(e);
      if (this.at?.next != null) this.next.pick(this.at.next);
      else if (this.at?.stop != null) this.select(this.at.stop);
    });
  }

  update(view: SystemView, d: TourOnMap): void {
    if (view !== this.view) this.graph = null;
    this.view = view;
    this.d = d;
    this.draw();
  }

  /** Back to the size it has beside the rest. */
  smaller(): void {
    this.big.set(false);
  }

  private frame(): MapFrame {
    return mapFrame(this.size.w, this.size.h, tourLook(this.view!.central));
  }

  private point(e: MouseEvent): void {
    if (!this.view) return;
    const box = this.pic.getBoundingClientRect();
    const [px, py] = [e.clientX - box.left, e.clientY - box.top];
    const { x, y, orbit } = mapScale(this.frame());
    // (The passes that can come next before the ones there are; of some at one place the most promising.)
    let coming: { d: number; i: number; o: Orbit } | null = null;
    for (const { i, o } of nextPoints(this.view.central, this.d.next ?? [])) {
      const d = Math.hypot(x(o.rp) - px, y(o.ra) - py);
      if (d < (coming?.d ?? 11) - 0.5) coming = { d, i, o };
    }
    if (coming) {
      if (this.at?.next !== coming.i) this.next.aim(coming.i);
      this.at = { o: coming.o, stop: null, next: coming.i };
      this.pic.classList.add('can');
      return this.draw();
    }
    let best: { d: number; i: number; o: Orbit } | null = null;
    for (const { i, o } of tourPoints(this.view.central, this.d.stops)) {
      const d = Math.hypot(x(o.rp) - px, y(o.ra) - py);
      if (d < (best?.d ?? 9)) best = { d, i, o };
    }
    const o = best?.o ?? orbit(px, py);
    this.at = o && { o, stop: best?.i ?? null, next: null };
    this.pic.classList.toggle('can', !!best);
    this.draw();
  }

  private draw(): void {
    const { w, h } = this.size;
    const { view, d } = this;
    if (!view || w < 80 || h < 60) return;
    const f = this.frame();
    const strong = new Set([...d.stops.map((z) => z.body), ...(d.stops.length && !d.next ? [] : view.bodies.map((b) => b.id)), ...(d.goal.kind === 'moon' ? [d.goal.moon] : [])]);
    const large = `${view.central} ${isLarge(f)}`;
    if (this.graph?.of !== large) this.graph = { of: large, g: graph(view.bodies, view.mu, f) };
    const of = [view.central, w, h, ...[...strong].sort()].join();
    if (this.drawn.of !== of) {
      const { svg, taken } = graphSvg(this.graph.g, f, strong);
      this.lines.innerHTML = svg;
      this.drawn = { of, taken };
    }
    this.paint(tourSvg(view, d, f, this.at?.o ?? null, `Orbits by their closest and farthest from ${view.about}, with each moon’s lines of equal v∞, and those of the tour`, this.drawn.taken));
    const html = this.said().map((t, i) => `<div${i ? '' : ' class="pl-where-first"'}>${esc(t)}</div>`).join('');
    if (this.text.innerHTML !== html) this.text.innerHTML = html;
  }

  /** Two lines, whatever they say. (`say` alone goes on in the second.) */
  private said(): [string, string] | [string] {
    const { view, d, at } = this;
    if (!view) return ['', ''];
    if (at?.next != null && d.next?.[at.next]) {
      const q = d.next[at.next];
      const here = d.next.filter((p) => Math.abs(p.on.periapsis / q.on.periapsis - 1) < 0.02 && Math.abs(p.on.apoapsis / q.on.apoapsis - 1) < 0.02).length;
      return [`To ${nameOf(q.body)}${q.deadEnd ? ': a dead end, no pass can follow' : ': click to go there'}`, `${orbitSize(view.central, at.o)}${here > 1 ? `, one of ${here} here: the others are in the list` : ''}`];
    }
    if (at) {
      const met = meets(at.o, view.bodies, view.mu).map((m) => `${m.name} ${(m.w / 1e3).toFixed(1)}`);
      const z = at.stop === null ? null : d.stops[at.stop];
      return [
        `${z ? `After ${at.stop ? `${at.stop}. ` : 'the capture at '}${nameOf(z.body)}: ` : ''}${orbitSize(view.central, at.o)}, period ${view.long(orbitPeriod(at.o, view.mu), true)}`,
        met.length ? `v∞ ${met.join(', ')} km/s` : 'Meets no moon',
      ];
    }
    if (this.big.on && d.say) return [d.say];
    if (d.next?.length) return ['Each large dot is a pass that can come next: click one', 'The larger, the less is still to spend; hollow: a dead end'];
    if (!d.stops.length) return [`Every orbit about ${view.about} is a point`, 'Lines: orbits that meet a moon at the v∞ on them, km/s'];
    const z = d.selected === null ? null : d.stops[d.selected];
    return z && z.kind === 'pass' && z.vInf !== null ? [`Thick line: what one pass of ${nameOf(z.body)} can do, v∞ ${(z.vInf / 1e3).toFixed(2)} km/s`, 'Each dot is the orbit after a stop: click one'] : ['Each dot is the orbit after a stop: click one', 'White dashes: the goal'];
  }
}
