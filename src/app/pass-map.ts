/**
 * The map of orbits as a control (`OrbitMap`): pointed at, clicked and gone over with the keys, enlarged, waiting. What lies on it and
 * what is said of it comes from its host: the Tisserand Graph here (`PassMap`), the tour of moons in moon-map.ts. pass-map-view.ts draws it.
 *
 * The Tisserand Graph in the Flyby chain tab: every planet's lines of constant v∞ on one map of orbits (pass-map-view.ts draws it), and
 * which orbits the next pass of a planet can give. It takes the top-down map's place while it is wanted, so it is in view while a plot's dot is
 * dragged and costs nobody else any room; "Enlarge" makes it as large as the tab, and the rest is under it, a scroll away.
 *
 * It zooms and moves as the porkchops do (porkchop-plot.ts), and zoomed in it has more lines and closer marks. The view stays as the
 * dates change, small and enlarged; another system begins with the whole map.
 *
 * Pointing anywhere says what the orbit there is and how fast it meets each planet. A click on a return or a planet of the
 * pass's line adds that stop to the chain. A click anywhere else chooses the orbit, and the row below offers the legs it can be:
 * "Plan this leg" puts that one in the chain and looks for dates that come closest to those v∞ (chain-editor.ts). At the
 * first stop, before there is any flyby, the line is what the launch can give.
 */
import { button, el, esc, note } from './dom';
import { drawer, enlarger, roomy, writer } from './chain-views';
import { PlotAxes } from './porkchop-plot';
import { badgesOver, distance, escapeSize, flownWays, graph, graphSvg, inFrame, isLarge, laid, mapFrame, mapLimits, mapScale, meets, nearestOn, offText, onLook, orbitSize, overlaySvg, passInfo, passScene, placeOf, pointed, reachOf, RUN, runSvg, seenAt, speedsText, spotOf, wayAt, wholeView, ZOOMED, zoomOf, type Graph, type MapBody, type MapFrame, type MapLayers, type MapPoint, type MapSystem, type MapWay, type Pass, type PassInfo, type PassMapData, type PassScene, type Spot } from './pass-map-view';
import { legChoices, type LegChoice } from './leg-choice';
import { bodyColor, type Box } from './flyby-view';
import type { PlotView } from './plot-zoom';
import { orbitAt, orbitPeriod, type ChainResult, type LegAim, type Orbit, type Ratio } from './planning-layer';
import type { SystemView } from './system-view';
import { fromCenter } from './units';

const DEG = 180 / Math.PI;
const km = (v: number) => (v / 1e3).toFixed(2);

/** What a map of orbits is for: what it says, and what a click does. */
export interface OrbitMapHost {
  /** Its accessible name, with the keys. */
  name(v: MapSystem): string;
  /** What is said under the picture, line by line; null: nothing is pointed at. */
  read(at: Spot | null): string[];
  /** Texts as long as they get, one list a line, so that nothing moves (chain-views.ts roomy). */
  room(v: MapSystem): string[][];
  /** A click, or Enter (`key`), on what can be taken. True: it is used up, and no longer pointed at. */
  take(at: Spot, key: boolean): boolean;
  /** Something else is pointed at. */
  point?(at: Spot | null): void;
  enlarge(on: boolean): void;
  /** Always under the readout. */
  caveat?: string;
}

const same = (a: Spot | null, b: Spot | null): boolean => a === b || (!!a && !!b && a.key === b.key && a.pump === b.pump && a.orbit.rp === b.orbit.rp && a.orbit.ra === b.orbit.ra);
let maps = 0;
/** What makes a way another one. */
const wayKey = ({ from, to, color }: MapWay): string => [color, ...[from.rp, from.ra, to.rp, to.ra].map((v) => v.toPrecision(5))].join(' ');
/** The light runs when nothing has changed for this long, and along all ways takes about this at the most, ms. */
const SETTLED = 400, LONGEST = 4000;

export class OrbitMap {
  /** Its own on the page. */
  private readonly id = `pl-map-${++maps}`;
  private readonly lines = el('div', { className: 'pl-where-svg' });
  private readonly svg = el('div', { className: 'pl-where-svg' });
  /** What runs along the ways, over all else, for as long as it does. */
  private readonly running = el('div', { className: 'pl-where-svg' });
  private readonly pic = el('div', { className: 'pl-where-pic', tabIndex: 0, role: 'slider' }, this.lines, this.svg, this.running);
  /** The box being drawn. */
  private readonly boxed = el('div', { className: 'pl-zoom-box', hidden: true });
  /** What it is zoomed to, and the gestures for that. */
  readonly axes: PlotAxes;
  private readonly text = el('div', { className: 'pl-where-text' });
  private readonly note = note('hint', '', 'pl-map-note', { role: 'status' });
  private readonly big = enlarger((on) => this.host.enlarge(on));
  readonly root: HTMLElement;
  private readonly paint = drawer(this.svg);
  private readonly write = writer(this.text);
  private room: string[][] = [];
  private v: MapSystem | null = null;
  private layers: MapLayers | null = null;
  private graph: { of: string; g: Graph } | null = null;
  /** The bodies' lines with their texts where they are best, and what is drawn of them. */
  private plain: { of: string; svg: string; taken: Box[] } = { of: '', svg: '', taken: [] };
  private drawn: { of: string; taken: Box[] } = { of: '', taken: [] };
  private at: Spot | null = null;
  private expired = false;
  private size = { w: 0, h: 0 };
  /** The ways it has shown the direction of, those it is to, when it does, and the one pointed at. */
  private told = new Set<string>();
  private untold = new Set<string>();
  private soon = 0;
  private runs: { of: string; all: Animation[] } | null = null;
  private onWay = '';
  /** The axes it is drawn for. */
  private zoomedTo: PlotView | null = null;
  /** Where the pointer was last. */
  private was: [number, number] | null = null;
  /** The mouse pointed last, not the keys: what is under it is pointed at while the map zooms. */
  private mouse = false;
  /** The press that was let go last had drawn a box or moved the map: the click that comes of it is none. */
  private dragged = false;

  constructor(private readonly host: OrbitMapHost, { head = [], foot = [] }: { head?: readonly HTMLElement[]; foot?: readonly HTMLElement[] } = {}) {
    // (The buttons are over the picture, not in a corner of it: a small map has no room there beside nine planets' names, and they would cover a mark.)
    const plot = el('div', { className: 'pl-where-plot' });
    this.axes = new PlotAxes(plot, this.pic, {
      signs: true,
      area: () => {
        const { l, t, r, b } = this.frame();
        return { x: l, y: t, w: r - l, h: b - t };
      },
      limits: () => mapLimits(this.v!.look),
      draw: () => this.redraw(),
    });
    plot.append(this.pic, this.boxed, this.axes.hintBox);
    this.root = el('div', { className: 'pl-where' }, el('div', { className: 'pl-where-head' }, ...head, this.axes.buttons, this.big.btn), plot, el('div', { className: 'pl-where-said' }, this.text, this.note), ...foot);
    new ResizeObserver(([e]) => {
      const hidden = !this.size.w;
      this.size = { w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) };
      // (Opened: from the start.)
      if (hidden) this.told.clear();
      // (Beside the results the map can be this narrow, and the choice beside the buttons is to be readable, with the word before it where there is room.)
      this.big.sign(this.size.w > 0 && this.size.w < 320);
      this.draw();
    }).observe(this.pic);
    this.pic.addEventListener('pointerdown', () => { this.dragged = false; });
    this.pic.addEventListener('pointermove', (e) => {
      const { busy } = this.axes;
      this.dragged ||= busy;
      this.mouse = !busy;
      this.point(busy ? null : this.spotAt(e));
    });
    this.pic.addEventListener('pointerleave', () => {
      this.mouse = false;
      this.point(null);
    });
    this.pic.addEventListener('blur', () => this.point(null));
    this.pic.addEventListener('click', (e) => {
      if (this.dragged || e.shiftKey || e.metaKey || e.ctrlKey) return;
      this.point(this.spotAt(e));
      this.take(false);
    });
    this.pic.addEventListener('keydown', (e) => this.key(e));
  }

  /** What system it is of. (Its texts' room comes with it: the picture would change its size once it has been drawn.) */
  show(v: MapSystem): void {
    if (this.v?.look === v.look && this.v.bodies === v.bodies) return;
    // (The same system as exploring has it, its bodies on circles: it stays zoomed to where it is.)
    const other = this.v?.look !== v.look;
    this.v = v;
    this.layers = this.graph = this.at = null;
    this.drawn.of = this.plain.of = '';
    if (other) this.axes.setHome(wholeView(v.look));
    this.pic.ariaLabel = this.host.name(v);
    this.room = this.host.room(v);
    this.say(['']);
  }

  /** What is on it now. What was pointed at still is, if it is still there. */
  update(v: MapSystem, l: MapLayers): void {
    this.show(v);
    this.layers = l;
    this.expired = false;
    this.at = this.kept(l);
    this.draw();
  }

  // -- The order of the passes ---------------------------------------------------------

  /** Once what is drawn has stayed for a moment, a light runs along the ways that are new, one after the other: then nothing moves again. */
  private tell(f: MapFrame): void {
    const now = new Map((this.layers!.ways ?? []).filter((w) => !w.planned).map((w) => [wayKey(w), w]));
    const fresh = [...now.keys()].filter((k) => !this.told.has(k));
    this.untold = new Set([...this.untold, ...fresh].filter((k) => now.has(k)));
    this.told = new Set(now.keys());
    const of = [f.w, f.h, ...f.view.x, ...f.view.y, ...now.keys()].join();
    const moved = !!this.runs && this.runs.of !== of;
    if (moved) this.halt();
    if (this.untold.size && (fresh.length || moved || !this.soon)) this.later();
  }

  private later(): void {
    clearTimeout(this.soon);
    this.soon = window.setTimeout(() => {
      this.soon = 0;
      if (this.closed || this.size.w < 80 || !this.layers) return;
      if (this.axes.busy || this.axes.gliding) return this.later();
      const { untold } = this;
      this.untold = new Set();
      this.run((w) => untold.has(wayKey(w)));
    }, SETTLED);
  }

  /** Along these ways, in their order, once. */
  private run(which: (w: MapWay) => boolean): void {
    this.halt();
    const { layers: l } = this;
    if (!l || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const f = this.frame(), ways = flownWays(l, f), lines = ways.filter(({ way }) => which(way)).map((w) => w.line);
    if (!lines.length) return;
    this.running.innerHTML = runSvg(lines, f, this.id);
    const each = Math.max(60, Math.min(450, LONGEST / lines.length));
    const all = [...this.running.querySelectorAll('g > path')].map((e, i) => e.animate([{ strokeDashoffset: RUN }, { strokeDashoffset: -1 }], { delay: i * each, duration: each * (1 + RUN), fill: 'both' }));
    const mine = (this.runs = { of: [f.w, f.h, ...f.view.x, ...f.view.y, ...ways.map(({ way }) => wayKey(way))].join(), all });
    all[all.length - 1].onfinish = () => { if (this.runs === mine) this.halt(); };
  }

  private halt(): void {
    for (const a of this.runs?.all ?? []) a.cancel();
    this.runs = null;
    this.running.replaceChildren();
  }

  /** The pass pointed at: the one that leads to the orbit of a point (from the first: the one that leaves it), or whose line is there. */
  private passAt(at: Spot | null): MapWay | null {
    const { layers: l, was } = this;
    const ways = l?.ways?.filter((w) => !w.planned);
    if (!at || !ways?.length) return null;
    const is = (o: Orbit) => o.rp === at.orbit.rp && o.ra === at.orbit.ra;
    if (at.key !== undefined) return ways.find((w) => is(w.to)) ?? ways.find((w) => is(w.from)) ?? null;
    if (!this.mouse || !was || at.pump !== undefined) return null;
    const b = this.pic.getBoundingClientRect();
    return wayAt(flownWays(l!, this.frame()), was[0] - b.left, was[1] - b.top);
  }

  /** Have in view what can be done next, and the point it is about; when it is, the view stays. */
  bring(): void {
    const { v, layers: l } = this;
    if (!v || !l) return;
    this.axes.fit(l.points.filter((p) => (p.edge || onLook(p.orbit, v.look)) && (p.under || (p.takes && p.shape !== 'badge'))).map((p) => placeOf(nearestOn(p.orbit, v.look))));
  }

  private kept({ points, main }: MapLayers): Spot | null {
    const { at } = this;
    if (!at) return null;
    if (at.key !== undefined) {
      const p = points.find((q) => q.key === at.key);
      return p ? spotOf(p) : null;
    }
    if (at.pump === undefined) return at;
    const orbit = main && orbitAt(main.at, main.w, at.pump, main.crank, this.v!.mu);
    return orbit ? { orbit, pump: at.pump } : null;
  }

  /** What is drawn is an earlier one, and this is why ('': it is not): dim, and it takes no input. */
  wait(why: string): void {
    this.root.classList.toggle('waiting', why !== '');
    // The note takes the readout's place: one or the other (its room stays).
    this.root.classList.toggle('noted', why !== '');
    if (this.note.textContent !== why) this.note.textContent = why;
  }

  /** What is drawn is of something that is no more; until `update` it takes no input. */
  expire(): void {
    this.expired = true;
  }

  get stale(): boolean {
    return this.expired;
  }

  get closed(): boolean {
    return this.expired || this.root.classList.contains('waiting');
  }

  /** Back to the size it has beside the rest. */
  smaller(): void {
    this.big.set(false);
  }

  private frame(): MapFrame {
    return mapFrame(this.size.w, this.size.h, this.v!.look, this.axes.view ?? undefined);
  }

  /** The bodies' lines and where they cross, for the map's size and what it is zoomed to. */
  private graphNow(): Graph {
    const { v } = this;
    const f = this.frame();
    // (Of the whole map they are the same at any size.)
    const of = zoomOf(f) >= ZOOMED ? [f.w, f.h, ...f.view.x, ...f.view.y].join() : String(isLarge(f));
    if (this.graph?.of !== of) this.graph = { of, g: graph(v!.bodies, v!.mu, f) };
    return this.graph.g;
  }

  /** The axes moved, or a box is being drawn. */
  private redraw(): void {
    if (!this.v) return;
    const { box } = this.axes;
    this.boxed.hidden = !box;
    if (box) Object.assign(this.boxed.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
    // (The pointer has not moved, but the map under it has.)
    if (this.axes.view === this.zoomedTo) return;
    if (this.mouse && this.was && !this.axes.busy) this.point(this.under(this.was));
    this.draw();
  }

  private draw(): void {
    const { v, layers: l, at } = this;
    const { w, h } = this.size;
    if (!v || !l || w < 80 || h < 60) return;
    const f = this.frame();
    this.zoomedTo = this.axes.view;
    for (const [k, px] of Object.entries({ l: f.l, t: f.t, r: w - f.r, b: h - f.b })) this.axes.root.style.setProperty(`--pad-${k}`, `${px}px`);
    const of = [w, h, ...f.view.x, ...f.view.y, ...[...l.strong].sort()].join();
    if (this.plain.of !== of) this.plain = { of, ...graphSvg(this.graphNow(), f, l.strong, this.id) };
    // The numbers on the bodies' lines make way for the circled ones.
    const keep = badgesOver(l.points, f, this.plain.taken);
    const now = [of, ...keep.map((b) => `${b.x} ${b.y}`)].join();
    if (this.drawn.of !== now) {
      const { svg, taken } = keep.length ? graphSvg(this.graphNow(), f, l.strong, this.id, keep) : this.plain;
      this.lines.innerHTML = svg;
      this.drawn = { of: now, taken };
    }
    this.paint(overlaySvg(l, v, f, at, this.drawn.taken, this.id));
    this.tell(f);
    this.pic.classList.toggle('can', this.takes());
    const lines = this.host.read(at);
    this.say(lines);
    this.pic.ariaValueMin = '0';
    this.pic.ariaValueMax = '180';
    this.pic.ariaValueNow = String(Math.round((at?.pump ?? l.main?.pump ?? 0) * DEG));
    this.pic.ariaValueText = lines.join('. ');
  }

  private say(lines: string[]): void {
    const { caveat } = this.host;
    this.write(`${roomy(this.room, lines.map((t, i) => `<div${i === 0 ? ' class="pl-where-first"' : ''}>${esc(t)}</div>`).join(''))}${caveat ? `<div class="pl-where-caveat">${esc(caveat)}</div>` : ''}`);
  }

  // -- Pointing ----------------------------------------------------------------------

  private spotAt(e: MouseEvent): Spot | null {
    if (!this.v || !this.layers || this.closed) return null;
    // A click comes in whole pixels, a move does not: a click is where the pointer was, so that it takes what was said there.
    if (e.type !== 'click' || !this.was || Math.hypot(e.clientX - this.was[0], e.clientY - this.was[1]) > 1.5) this.was = [e.clientX, e.clientY];
    return this.under(this.was);
  }

  /** What is at a place of the page. */
  private under([px, py]: [number, number]): Spot | null {
    if (!this.v || !this.layers || this.closed) return null;
    const b = this.pic.getBoundingClientRect();
    return pointed(this.layers, this.graphNow(), this.frame(), px - b.left, py - b.top);
  }

  point(at: Spot | null): void {
    if (same(at, this.at)) return;
    this.at = at;
    const way = this.passAt(at), on = way ? wayKey(way) : '';
    if (on !== this.onWay) {
      this.onWay = on;
      if (way) this.run((w) => w === way);
    }
    const { layers } = this;
    this.host.point?.(at);
    // (The host may have drawn it already, with something else on it.)
    if (this.layers === layers) this.draw();
  }

  /** Whether a click does something with what is pointed at. */
  private takes(): boolean {
    const { at, layers: l } = this;
    if (!at || !l || this.closed) return false;
    return !!(at.key === undefined ? (typeof l.any === 'function' ? l.any(at) : l.any) : l.points.find((p) => p.key === at.key)?.takes);
  }

  private take(key: boolean): void {
    if (this.takes() && this.host.take(this.at!, key)) this.point(null);
  }

  private key(e: KeyboardEvent): void {
    const { layers: l, at } = this;
    if (!l || this.closed || this.size.w < 80 || e.ctrlKey || e.metaKey || e.altKey) return;
    // (Up the line, to a larger orbit, is a smaller pump angle.)
    const way = { ArrowRight: -1, ArrowUp: -1, ArrowLeft: 1, ArrowDown: 1 }[e.key];
    const page = { PageDown: 1, PageUp: -1 }[e.key];
    if (!way && !page && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    this.mouse = false;
    if (!way && !page) return this.take(true);
    if (page) this.nextCross(page);
    else this.step(e, way!);
    // Where the keys go is in view.
    if (this.at) this.axes.reveal(placeOf(this.edged(this.at) ? nearestOn(this.at.orbit, this.v!.look) : this.at.orbit));
  }

  /** A point that lies at the edge where its orbit is off the map. */
  private edged(at: Spot): boolean {
    return at.key !== undefined && !!this.layers!.points.find((p) => p.key === at.key)?.edge;
  }

  /** An arrow key. */
  private step(e: KeyboardEvent, way: number): void {
    const { layers, at } = this;
    const l = layers!;
    /** On the line: there already, or it is where the keys begin. */
    const line = at && at.pump === undefined ? null : l.main;
    if (e.shiftKey) return this.nextPoint(way, line ?? null);
    if (line) {
      const { pump: lo } = line.all[0], { pump: hi } = line.all[line.all.length - 1];
      const pump = Math.max(lo, Math.min(hi, (at?.pump ?? line.pump) + way / DEG));
      const orbit = orbitAt(line.at, line.w, pump, line.crank, this.v!.mu);
      if (orbit) this.point({ orbit, pump });
      return;
    }
    const f = this.frame();
    const { orbit } = mapScale(f);
    if (!at) {
      const from = this.first()?.orbit ?? orbit(f.l + (f.r - f.l) / 3, f.t + (f.b - f.t) / 3);
      return this.point(from && { orbit: from });
    }
    const [px, py] = seenAt(laid(l.points, f), at, f);
    const o = orbit(px + ({ ArrowRight: 2, ArrowLeft: -2 }[e.key] ?? 0), py + ({ ArrowDown: 2, ArrowUp: -2 }[e.key] ?? 0));
    if (o) this.point({ orbit: o });
  }

  private onMap(): MapPoint[] {
    return this.layers!.points.filter((p) => p.edge || onLook(p.orbit, this.v!.look));
  }

  /** The point the keys begin at. */
  private first(): MapPoint | undefined {
    const all = this.onMap();
    return all.find((p) => p.key === this.layers!.aimed) ?? all[0];
  }

  /** To the next point: along the line where there are any on it, else in their order; from any other orbit, to the nearest. */
  private nextPoint(way: number, line: Pass | null): void {
    const { at, layers } = this;
    const along = line ? layers!.points.filter((p) => p.pump !== undefined) : [];
    if (line && along.length) {
      const from = at?.pump ?? line.pump;
      const next = along.filter((p) => way * (p.pump! - from) > 1e-9).sort((a, b) => way * (a.pump! - b.pump!))[0];
      return next && this.point(spotOf(next));
    }
    const all = this.onMap();
    const i = all.findIndex((p) => p.key === at?.key);
    const f = this.frame(), marks = laid(all, f);
    const from = at && seenAt(marks, at, f);
    const off = (p: MapPoint) => { const [px, py] = seenAt(marks, p, f); return Math.hypot(px - from![0], py - from![1]); };
    const next = i >= 0 ? all[(i - way + all.length) % all.length] : at ? all.reduce<MapPoint | undefined>((a, b) => (a && off(a) <= off(b) ? a : b), undefined) : this.first();
    if (next) this.point(spotOf(next));
  }

  /** To the next place where two bodies' lines cross, of those whose lines are clear, the first the one it is about. */
  private nextCross(way: number): void {
    const { strong, home = '', crosses } = this.layers!;
    // (Zoomed in, those in view; when there are none, all.)
    const clear = crosses === false ? [] : this.graphNow().crosses.filter((c) => c.ids.every((id) => strong.has(id)));
    const f = this.frame();
    const seen = clear.filter((c) => inFrame(c.orbit, f));
    const all = seen.length ? seen : clear;
    all.sort((a, b) => Number(b.ids.includes(home)) - Number(a.ids.includes(home)));
    if (!all.length) return;
    const i = all.findIndex((c) => same(this.at, { orbit: c.orbit }));
    const { orbit, ids } = all[i < 0 ? (way > 0 ? 0 : all.length - 1) : (i + way + all.length) % all.length];
    this.point({ orbit, ids });
  }
}

// -- Tisserand Graph ------------------------------------------------------------------

/** What has the map while the player explores (explore-map.ts): what it shows, says and does then, and its controls. */
export interface MapGuest {
  readonly head: HTMLElement;
  readonly foot: HTMLElement;
  readonly system: MapSystem;
  readonly able: boolean;
  /** `from`: where the chain starts. */
  open(from: string): void;
  close(): void;
  room(): string[][];
  layers(): MapLayers;
  read(at: Spot | null): string[];
  take(at: Spot, key: boolean): boolean;
  /** Set by the map: something on it changed (`moved`: where the player is, so what comes next is to be in view); and: the player has the chain again. */
  draw: (moved?: boolean) => void;
  leave: () => void;
}

export interface PassMapHost {
  explore: MapGuest;
  /** The system the chain is in: its center, its bodies, and the units and words for them. */
  view: SystemView;
  ratios: readonly Ratio[];
  /** Another pass of stop `stop`'s planet (0-based) after it, on this return, with the crank angle it arrives at. */
  add(stop: number, ratio: Ratio, crank: number): void;
  /** Go to another planet from stop `stop`, before the stop after it now. */
  go(stop: number, body: string): void;
  /** Put a leg in the chain and find dates for its v∞. */
  plan(leg: LegChoice, orbit: Orbit): void;
  enlarge(on: boolean): void;
}

/** What the chain was asked to be: a leg planned from here, by its v∞ and orbit; or a tour explored, by the orbits of its legs. It goes with the chain: another stop or leg ends it, and Undo brings it back. */
export type Asked = { aim: LegAim; orbit: Orbit } | { explored: readonly Orbit[] };
/** The leg asked for, if it is one. */
export const askedLeg = (a: Asked | null) => (a && 'aim' in a ? a : null);
/** What the dates shown are to what was asked: dates for it are being looked for (these are still the ones before), the ones found, or neither. */
export type Answer = 'looking' | 'found' | 'now';

/** Texts as long as they get, one list a line, so that nothing under the map moves (chain-views.ts roomy). */
function roomFor({ system, noun, about, look, long }: SystemView): string[][] {
  const names = system.members.map((m) => m.name);
  const M = names.reduce((a, b) => (b.length > a.length ? b : a), '');
  const size = look.unit.digits ? '88.88 × 88.88' : '88,888 × 88,888';
  const period = long(888888 * system.time.size, true);
  const met = names.slice(0, 4).map((n) => `${n} 88.8`).join(', ');
  // (Of the outer ones, the innermost first off the map last.)
  const off = names.slice(-5, -1).reverse().join(', ');
  const { x, y } = look.axes;
  const offs = [x[0] / 2, x[0]].flatMap((rp) => [y[1], 2 * y[1], Infinity].map((ra) => offText({ rp, ra }, look)));
  return [
  ['Leg 88, as explored: click to choose this orbit', `Thick line: one pass of ${M}, v∞ 88.88 km/s`, `Leaving ${M} at v∞ 88.88 km/s, any direction`, `${size} ${look.unit.unit}, period ${period}`],
  ['White dots come back, diamonds go on: click one', `Diamonds are ${noun}s in reach: click one`, `v∞ ${met} km/s${names.length > 4 ? `, and ${names.length - 4} more` : ''}`, `8:8, back at ${M} after ${period}`, escapeSize(look, { rp: look.axes.x[1] })],
  [`Or click where two ${noun}s’ lines cross: that orbit goes between them`, `v∞ ${met} km/s${names.length > 4 ? `, and ${names.length - 4} more` : ''}`, `v∞ at ${M} 88.88 to 88.88 km/s, by orbit`, `${M} gives v∞ 88.88 now, this needs 88.88: the dates before it will change`, `Asked v∞ 88.88 at ${M}, 88.88 at ${M}; found 88.88 and 88.88 km/s`, leaving(M, 88880, M, 88880)],
  ['One pass at 88,888,888 km radius. Click to add it', `Click to add ${M} as stop 88`, `Off the map: ${off}`, 'Click to choose this orbit', ...offs],
  ];
}
/** The v∞ a leg was flown with, m/s, at its two ends. */
const leaving = (from: string, out: number, to: string, into: number): string => `v∞ ${km(out)} km/s leaving ${from}, ${km(into)} at ${to}`;
const CAVEAT = 'Estimates without dates: the plots check them';
const NOTHING = 'Choose an orbit on the map first';

const markKey = (q: Ratio) => `return:${q.m}:${q.n}`;

/** What the Tisserand Graph has on the map: what the pass (or launch) looked at can do, where that goes, and the legs as flown; faintly behind them, and joined to them, the legs as `explored`. */
export function passLayers(s: PassScene, d: Pick<PassMapData, 'stops' | 'stop'>, { look, about, noun }: Pick<SystemView, 'look' | 'about' | 'noun'>, chosen: Pick<Spot, 'orbit' | 'ids'> | null = null, explored: readonly Orbit[] = []): MapLayers {
  const p = s.pass;
  const here = d.stops[d.stop];
  const color = bodyColor(here?.id ?? '');
  const were = explored.length === s.legs.length ? explored : [];
  const points: MapPoint[] = [
    ...(p?.marks ?? []).map(({ m, n, rp, ra, pump, passes }): MapPoint => {
      const one = passes === 1;
      return { key: markKey({ m, n }), orbit: { rp, ra }, shape: 'dot', color: one ? '#fff' : color, dark: true, size: one ? 5 : 3.5, hollow: !one, label: `${m}:${n}`, takes: one, pump, cls: 'pl-mark', data: { ratio: `${m}:${n}`, passes } };
    }),
    ...(p?.targets ?? []).filter((t) => onLook(t, look)).map(({ id, w, rp, ra, pump, passes, nth }): MapPoint => {
      const one = passes === 1;
      return { key: `body:${id}${nth ? `:${nth}` : ''}`, orbit: { rp, ra }, shape: 'diamond', color: bodyColor(id), size: one ? 7 : 5, hollow: !one, takes: one && d.stops[d.stop + 1]?.id !== id, pump, to: { id, w }, cls: 'pl-target', data: { body: id, passes } };
    }),
    // (Its orbit can be chosen, as any other, but not a path that escapes: no leg can be planned on that. Those off the map are at its edge.)
    ...s.legs.flatMap((o, i): MapPoint[] => (o ? [{ key: `leg:${i + 1}`, orbit: { rp: o.rp, ra: o.ra }, shape: 'badge', color: '#fff', size: 7.5, label: String(i + 1), takes: Number.isFinite(o.ra), edge: true, cls: 'pl-map-leg', data: { leg: i + 1 } }] : [])),
    ...were.map(({ rp, ra }, i): MapPoint => ({ key: `explored:${i + 1}`, orbit: { rp, ra }, shape: 'badge', color: '#fff', size: 7.5, label: String(i + 1), takes: true, under: true, faint: true, edge: true, cls: 'pl-map-explored', data: { leg: i + 1 } })),
  ];
  return {
    alt: `Orbits by their closest and farthest from ${about}, with each ${noun}’s lines of equal v∞, and those ${p?.launch ? 'a launch from' : 'a pass of'} ${here?.name} can give${were.length ? ', and faintly the legs as explored' : ''}`,
    strong: new Set([...d.stops.map((b) => b.id), ...(p?.targets ?? []).filter((t) => t.passes === 1).map((t) => t.id), ...(chosen?.ids ?? [])]),
    home: here?.id, points, passes: p ? [{ pass: p, color, whole: true }] : [], main: p,
    ways: [
      ...were.flatMap((from, i) => { const to = s.legs[i]; return to ? [{ from, to, color: '#8b93a5', planned: true }] : []; }),
      ...s.legs.slice(1).flatMap((to, i) => { const from = s.legs[i]; return from && to ? [{ from, to, color: bodyColor(d.stops[i + 1]?.id ?? ''), by: s.turns?.[i] }] : []; }),
    ], chosen: chosen?.orbit ?? null, any: true,
  };
}

export class PassMap {
  private readonly stopSel = el('select', { className: 'ui-input', title: 'Pass to look at' });
  private readonly legSel = el('select', { className: 'ui-input', title: 'Leg on the orbit chosen' });
  private readonly planBtn = button('Plan this leg', () => this.plan(), 'small');
  private readonly map: OrbitMap;
  readonly root: HTMLElement;
  private chain: { ids: readonly string[]; result: ChainResult } | null = null;
  /** The stop left (0-based); null: the last flyby, or with none the first stop. */
  private stop: number | null = null;
  private shown: { d: PassMapData; s: PassScene } | null = null;
  private chosen: Spot | null = null;
  private legs: LegChoice[] = [];
  private asked: Asked | null = null;
  private answer: Answer = 'now';
  /** The map is the explorer's; of the chain nothing is shown, but it is kept up with. */
  private exploring = false;
  /** Why the chain's own picture would wait now ('': it does not), and whether it is of an earlier chain. */
  private why = '';
  private old = false;
  private readonly exploreBtn = button('Explore', () => this.explore(!this.exploring), 'small tight');
  private readonly heads: HTMLElement;
  private readonly feet: HTMLElement;

  constructor(private readonly host: PassMapHost) {
    const { explore } = host;
    this.planBtn.title = 'Plan this leg: put it in the chain and find dates with these v∞';
    this.map = new OrbitMap({
      name: ({ noun }) => `Orbit after the pass: arrow keys move along the line, with Shift to the next return or ${noun}; Page Up and Page Down go to where two ${noun}s’ lines cross, and from there the arrow keys go anywhere, with Shift to the nearest point; Enter adds the pass, or chooses the orbit`,
      // (Of both, so that the map keeps its size.)
      room: () => together(roomFor(host.view), explore.room()),
      read: (at) => (this.exploring ? explore.read(at) : this.read(at)),
      take: (at, key) => (this.exploring ? explore.take(at, key) : this.take(at, key)),
      enlarge: (on) => host.enlarge(on),
      caveat: CAVEAT,
    }, {
      head: [(this.heads = el('label', {}, 'From ', this.stopSel)), explore.head, this.exploreBtn],
      foot: [(this.feet = el('div', { className: 'pl-where-leg' }, this.legSel, this.planBtn)), explore.foot],
    });
    explore.draw = (moved = false) => {
      if (!this.exploring) return;
      this.map.update(explore.system, explore.layers());
      if (moved) this.map.bring();
    };
    explore.leave = () => this.explore(false);
    this.exploreBtn.hidden = !explore.able;
    this.switch();
    this.root = this.map.root;
    this.root.hidden = true;
    this.map.show(host.view);
    this.stopSel.onchange = () => {
      this.look(Number(this.stopSel.value));
      if (!this.map.stale) this.refresh();
    };
    this.offer();
  }

  /** Explore, with the chain left as it is; or have the chain back. */
  explore(on: boolean): void {
    if (on === this.exploring) return;
    const { explore, view } = this.host;
    this.map.point(null);
    this.exploring = on;
    this.switch();
    if (on) {
      explore.open(this.chain?.ids[0] ?? '');
      this.map.wait('');
      explore.draw(true);
      return;
    }
    explore.close();
    this.map.wait(this.why);
    if (this.shown) {
      this.draw();
      this.map.bring();
    } else this.map.show(view);
    if (this.old) this.map.expire();
    this.offer();
  }

  private switch(): void {
    const { exploring: on } = this;
    const { head, foot } = this.host.explore;
    this.heads.hidden = this.feet.hidden = on;
    head.hidden = foot.hidden = !on;
    this.exploreBtn.setAttribute('aria-pressed', String(on));
    this.exploreBtn.title = on ? 'Stop exploring: the chain is as it was' : 'Explore: click from one to the next with no destination and no dates; the chain stays as it is';
  }

  /** What the wheel zooms. */
  get axes(): PlotAxes {
    return this.map.axes;
  }

  /** Look at the pass at a stop (0-based). */
  look(stop: number | null): void {
    this.stop = stop;
    this.map.point(null);
    this.choose(null);
  }

  /** What a leg planned here was asked to be, shown beside what the chain has; null: nothing. */
  ask(asked: Asked | null): void {
    this.asked = asked;
  }

  /** The chain is another one now, and its stop numbers may be another stop's; until `update` has it, the map takes no input. */
  expire(): void {
    this.old = true;
    if (!this.exploring) this.map.expire();
    this.planBtn.disabled = true;
  }

  /** The chain at the dates shown; null: not known (`why`), and what is drawn is an earlier one. `answer`: what it is to the leg asked for. */
  update(ids: readonly string[], result: ChainResult | null, why: string, answer: Answer): void {
    this.why = result ? '' : why;
    if (!this.exploring) this.map.wait(this.why);
    if (!result) return;
    this.old = false;
    const other = this.chain?.ids.join() !== ids.join();
    this.chain = { ids, result };
    this.answer = answer;
    this.refresh();
    if (other) this.offer();
    this.planBtn.disabled = !this.legs.length;
  }

  private readonly on = (o: Orbit): boolean => onLook(o, this.host.view.look);

  /** An orbit in numbers: "0.72 × 1.02 AU, period 293 days". */
  private sizes(o: Orbit, period: number): string {
    return `${orbitSize(this.host.view.look, o)}, period ${this.host.view.long(period, true)}`;
  }

  private body(id: string): MapBody {
    return this.host.view.bodies.find((b) => b.id === id)!;
  }

  private refresh(): void {
    if (!this.chain) return;
    const { ids, result } = this.chain;
    const last = ids.length - 2;
    if (this.stop !== null && this.stop > last) this.look(null);
    const stop = this.stop ?? last;
    options(this.stopSel, ids.slice(0, -1).map((id, i) => [String(i), `${i + 1}. ${this.body(id).name}`]), String(stop));
    const d: PassMapData = { stops: ids.map((id) => this.body(id)), result, muSun: this.host.view.mu, stop, ratios: this.host.ratios, bodies: this.host.view.bodies };
    this.shown = { d, s: passScene(d) };
    this.draw();
  }

  private draw(): void {
    if (this.exploring) return;
    const { d, s } = this.shown!;
    this.map.update(this.host.view, passLayers(s, d, this.host.view, this.chosen ?? askedLeg(this.asked), this.explored));
  }

  /** The legs as explored, when the chain came of that. */
  private get explored(): readonly Orbit[] {
    return this.asked && 'explored' in this.asked ? this.asked.explored : [];
  }

  private read(at: Spot | null): string[] {
    const { d, s } = this.shown!;
    if (at?.key?.startsWith('explored:')) return this.leg(`Leg ${at.key.slice(9)}, as explored`, at.orbit);
    const leg = at && this.flown(at);
    if (at?.pump !== undefined) {
      const info = passInfo(s.pass!, at.pump, d.muSun);
      if (info) return [...this.about(info), ...(leg && info.mark ? [`Leg ${leg}, as flown`] : [])];
    }
    if (at?.key && leg) {
      if (Number.isFinite(at.orbit.ra)) return this.leg(`Leg ${leg}, as flown`, at.orbit);
      const { look } = this.host.view, [out, into] = legSpeeds(d.result, leg - 1);
      return [`Leg ${leg}, as flown`, escapeSize(look, at.orbit), leaving(d.stops[leg - 1].name, out, d.stops[leg].name, into), offText(at.orbit, look)];
    }
    const orbit = at?.orbit ?? this.chosen?.orbit;
    return orbit ? this.anywhere(orbit, !!at) : this.overview();
  }

  /** A leg's own orbit; where it is off the map, why. */
  private leg(title: string, o: Orbit): string[] {
    const { d } = this.shown!;
    const off = offText(o, this.host.view.look), click = meets(o, d.bodies, d.muSun).length > 1;
    return [`${title}${off && click ? ': click to choose this orbit' : ''}`, this.sizes(o, orbitPeriod(o, d.muSun)), this.speeds(o), ...(off ? [off] : click ? ['Click to choose this orbit'] : [])];
  }

  /** The leg (from 1) that flies this orbit: the one pointed at, or one whose number lies over the point pointed at; 0: none. */
  private flown({ key, orbit: o }: Spot): number {
    if (key?.startsWith('leg:')) return Number(key.slice(4));
    return this.shown!.s.legs.findIndex((l) => !!l && Math.abs(l.rp / o.rp - 1) < 0.01 && Math.abs(l.ra / o.ra - 1) < 0.01) + 1;
  }

  /** What the map shows, and what was asked of the chain and came of it. */
  private overview(): string[] {
    const { d, s } = this.shown!;
    const here = d.stops[d.stop].name;
    if (!s.pass) return [d.stop === 0 ? 'The first leg has no solution: move its dates first.' : 'A leg next to this flyby has no solution: move its dates first.'];
    const off = s.pass.targets.filter((t) => t.passes === 1 && !this.on(t)).map((t) => t.name).slice(0, 4);
    return [
      s.pass.launch ? `Leaving ${here} at v∞ ${km(s.pass.w)} km/s, any direction` : `Thick line: one pass of ${here}, v∞ ${km(s.pass.w)} km/s`,
      ...this.clicks(s.pass),
      this.askedText() ?? (this.explored.length ? 'Faint numbers: the legs as explored' : null) ?? `Or click where two ${this.host.view.noun}s’ lines cross: that orbit goes between them`,
      ...(off.length ? [`Off the map: ${off.join(', ')}`] : []),
    ];
  }

  /** The leg planned here: asked against found. (While dates are looked for, the chain has those from before: nothing is found yet.) */
  private askedText(): string | null {
    const { d } = this.shown!;
    const aim = askedLeg(this.asked)?.aim;
    if (!aim || !d.stops[aim.leg + 1]) return null;
    const [out, into] = legSpeeds(d.result, aim.leg);
    return `Asked v∞ ${km(aim.out)} at ${d.stops[aim.leg].name}, ${km(aim.in)} at ${d.stops[aim.leg + 1].name}; ${this.answer === 'looking' ? 'looking for dates' : `${this.answer} ${km(out)} and ${km(into)} km/s`}`;
  }

  /** What there is to click on the map as it is. */
  private clicks(p: Pass): string[] {
    const [dots, diamonds] = [p.marks.some(this.on), p.targets.some(this.on)];
    const go = `Diamonds are ${this.host.view.noun}s in reach: click one`;
    if (p.launch) return diamonds ? [go] : [];
    return dots && diamonds ? ['White dots come back, diamonds go on: click one'] : dots ? ['White dots come back: click one'] : diamonds ? [go] : [];
  }

  /** The v∞ at the planets an orbit meets, those of the chain first. */
  private speeds(o: Orbit): string {
    const { d } = this.shown!;
    return speedsText(meets(o, d.bodies, d.muSun), [...(this.chosen?.ids ?? []), ...d.stops.map((b) => b.id)], this.host.view.noun);
  }

  /** Any orbit of the map: what it is, how fast it meets the planets, and whether the pass looked at gives it. */
  private anywhere(o: Orbit, pointed: boolean): string[] {
    const { d, s } = this.shown!;
    const here = d.stops[d.stop];
    const met = meets(o, d.bodies, d.muSun);
    const m = met.find((x) => x.id === here.id);
    let reach = met.length < 2 ? `It goes between no two ${this.host.view.noun}s` : `Does not meet ${here.name}: a leg between two other ${this.host.view.noun}s`;
    if (m && s.pass) {
      const { need, passes } = reachOf(s.pass, m, o, d.muSun, this.host.view.speed);
      reach = passes === null ? `${here.name} gives v∞ ${km(s.pass.w)} now, this needs ${km(need)}: ${s.pass.launch ? 'the launch will change' : 'the dates before it will change'}`
        : s.pass.launch ? 'The launch can leave this way' : passes > 1 ? `Takes ${passes} passes of ${here.name}, not one` : `One pass of ${here.name} is enough`;
    }
    return [
      this.sizes(o, orbitPeriod(o, d.muSun)),
      this.speeds(o), reach,
      ...(pointed && met.length > 1 ? ['Click to choose this orbit'] : []),
    ];
  }

  /** An orbit of the pass's line. */
  private about({ orbit, period, mark, target, passes, rp }: PassInfo): string[] {
    const { d, s } = this.shown!;
    const here = d.stops[d.stop];
    const first = this.sizes(orbit, period);
    const { launch } = s.pass!;
    if (target) {
      return [
        first,
        launch ? `v∞ at ${target.name} ${km(target.w)} km/s or more` : `v∞ at ${target.name} ${km(target.w)} to ${km(target.fastest)} km/s, by orbit`,
        launch ? 'The launch can leave this way' : target.passes > 1 ? `Takes ${target.passes} passes of ${here.name}, not one` : `One pass of ${here.name} is enough`,
        d.stops[d.stop + 1].id === target.id ? `${target.name} is the next stop already` : target.passes > 1 ? 'Come back first: a white dot' : `Click to add ${target.name} as stop ${d.stop + 2}`,
      ];
    }
    const met = meets(orbit, d.bodies, d.muSun);
    return [
      first,
      mark ? `${mark.m}:${mark.n}, back at ${here.name} after ${this.host.view.long(period * mark.n, true)}` : this.speeds(orbit),
      passes > 1 ? `Takes ${passes} passes of ${here.name}, not one` : launch ? 'The launch can leave this way' : `One pass${rp > this.host.view.hardly(here.id) ? ', very far out' : ` at ${fromCenter(rp, here.id)}`}${mark ? '. Click to add it' : ''}`,
      ...(!mark && met.length > 1 ? ['Click to choose this orbit'] : []),
    ];
  }

  // -- What a click does ---------------------------------------------------------------

  private take(at: Spot, key: boolean): boolean {
    const { d, s } = this.shown!;
    const to = s.pass?.targets.find((t) => at.key === `body:${t.id}`);
    const mark = s.pass?.marks.find((m) => at.key === markKey(m));
    if (to) this.host.go(d.stop, to.id);
    else if (mark) this.host.add(d.stop, { m: mark.m, n: mark.n }, s.pass!.crank);
    // Enter on the orbit chosen plans it.
    else if (key && this.chosen && at.orbit.rp === this.chosen.orbit.rp && at.orbit.ra === this.chosen.orbit.ra) this.plan();
    else {
      this.choose(at);
      this.draw();
    }
    return !!(to ?? mark);
  }

  /** Choose an orbit (null: none), and offer the legs it can be. */
  private choose(to: Spot | null): void {
    this.chosen = to;
    this.offer();
  }

  private offer(): void {
    const { d } = this.shown ?? {};
    const orbit = this.chosen?.orbit;
    this.legs = d && orbit && this.chain ? legChoices(this.chain.ids, d.stop, meets(orbit, d.bodies, d.muSun), this.chosen!.ids ?? null, (id) => ({ name: this.body(id).name, a: distance(this.body(id)) })) : [];
    const none = orbit ? `This orbit goes between no two ${this.host.view.noun}s` : NOTHING;
    options(this.legSel, this.legs.length ? this.legs.map((l, i) => [String(i), l.text]) : [['', none]], this.legs.length ? '0' : '');
    this.legSel.disabled = !this.legs.length;
    this.planBtn.disabled = this.map.closed || !this.legs.length;
  }

  private plan(): void {
    const leg = this.legs[Number(this.legSel.value)];
    if (!leg || this.map.closed) return;
    const { orbit } = this.chosen!;
    this.map.point(null);
    this.choose(null);
    this.host.plan(leg, orbit);
  }
}

/** v∞ at the two ends of leg `leg` (0-based), m/s. */
export const legSpeeds = (r: ChainResult, leg: number): [number, number] => [leg === 0 ? Math.sqrt(r.c3) : r.flybys[leg - 1].vInfOutMag, leg === r.legs.length - 1 ? r.arrivalVInf : r.flybys[leg].vInfInMag];

/** Room for the texts of either. */
const together = (a: string[][], b: string[][]): string[][] => Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [...(a[i] ?? []), ...(b[i] ?? [])]);

/** A picker's choices and the one chosen, touched only where they changed (it may be open). */
export function options(sel: HTMLSelectElement, all: readonly (readonly [string, string])[], value: string): void {
  const key = JSON.stringify(all);
  if (sel.dataset.all !== key) {
    sel.dataset.all = key;
    sel.replaceChildren(...all.map(([v, textContent]) => el('option', { value: v, textContent })));
  }
  if (sel.value !== value) sel.value = value;
}
