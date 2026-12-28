/**
 * "Where next?" in the Flyby chain tab: which orbits the next pass of a planet can give, and what each would mean for
 * the arrival (pass-map-view.ts draws it). It takes the top-down map's place while it is wanted, so it is in view while a plot's dot is
 * dragged and costs nobody else any room. Pointing along the line says what an orbit there is; a click on a return
 * adds that pass to the chain, and a click on another planet adds that planet as the next stop (chain-editor.ts). At the
 * first stop, before there is any flyby, the line is what the launch can give.
 */
import { el, esc } from './dom';
import { drawer, roomy, writer } from './chain-views';
import { AU, heat, HEAT_N, mapAxes, mapFrame, onMap, passInfo, passMapSvg, passScene, pointed, slowest, type Heat, type MapAxes, type MapBody, type Pass, type PassInfo, type PassMapData, type PassScene } from './pass-map-view';
import type { ChainResult, Ratio } from './planning-layer';
import { DAY } from './time';
import type { CurvePoint } from '../planning/tisserand';
import { fromCenter } from './units';

const DEG = 180 / Math.PI;
const km = (v: number) => (v / 1e3).toFixed(2);

export interface PassMapHost {
  muSun: number;
  bodies: readonly MapBody[];
  ratios: readonly Ratio[];
  /** Another pass of stop `stop`'s planet (0-based) after it, on this return, with the crank angle it arrives at. */
  add(stop: number, ratio: Ratio, crank: number): void;
  /** Go to another planet from stop `stop`, before the stop after it now. */
  go(stop: number, body: string): void;
}

/** Texts as long as they get, one list a line, so that nothing under the map moves (chain-views.ts roomy). */
const ROOM = [
  ['Thick line: one pass of Mercury, v∞ 88.88 km/s', 'Leaving Mercury at v∞ 88.88 km/s, any direction', 'Next orbit 88.88 × 88.88 AU, period 888,888 days'],
  ['White dots come back, diamonds go on: click one', 'Diamonds are planets in reach: click one', '8:8, back at Mercury after 888,888 days', 'Not in step with Mercury: no return', 'v∞ at Mercury 88.88 to 88.88 km/s, by orbit'],
  ['Least v∞ at Mercury 88.88, more passes 88.88 km/s', 'v∞ at Mercury 88.88 km/s or more (perihelion 88.88)', 'One pass of Mercury is enough', 'The launch can leave this way'],
  ['Takes 88 passes of Mercury, not one', 'One pass at 88,888,888 km radius. Click to add it', 'This chain gets there at v∞ 88.88 km/s', 'Click to add Mercury as stop 88', 'Mercury is the next stop already', 'Off the map: Neptune, Uranus, Saturn, Jupiter'],
];
const CAVEAT = 'Estimates without dates: the plots check them';

export class PassMap {
  private readonly canvas = el('canvas', { className: 'pl-where-heat', width: HEAT_N, height: HEAT_N });
  private readonly svg = el('div', { className: 'pl-where-svg' });
  private readonly pic = el('div', { className: 'pl-where-pic', tabIndex: 0, role: 'slider', ariaLabel: 'Orbit after the pass: arrow keys move along the line, with Shift to the next return or planet; Enter adds it to the chain' }, this.canvas, this.svg);
  private readonly text = el('div', { className: 'pl-where-text' });
  private readonly note = el('div', { className: 'pl-map-note', role: 'status' });
  private readonly stopSel = el('select', { className: 'ui-input', title: 'Pass to look at' });
  private readonly goalSel = el('select', { className: 'ui-input', title: 'Colors show the arrival at' });
  readonly root: HTMLElement;
  private readonly paint = drawer(this.svg);
  private readonly write = writer(this.text);
  private chain: { ids: readonly string[]; result: ChainResult } | null = null;
  /** The stop left (0-based); null: the last flyby, or with none the first stop. The planet chosen for the colors; null: the next other one. */
  private stop: number | null = null;
  private goal: string | null = null;
  private shown: { d: PassMapData; s: PassScene; axes: MapAxes; heat: Heat } | null = null;
  private heatOf = '';
  private at: number | null = null;
  /** The chain has changed since what is drawn: its stop numbers may be another stop's, so nothing is taken from it. */
  private stale = false;
  private size = { w: 0, h: 0 };

  /** `back`: the button to the top-down map. */
  constructor(private readonly host: PassMapHost, back: HTMLElement) {
    // (Its room from the start: the picture would change its size once it has been drawn.)
    this.say(['']);
    this.root = el('div', { className: 'pl-where', hidden: true },
      el('div', { className: 'pl-where-head' }, el('label', {}, 'Leaving ', this.stopSel), el('label', {}, 'then to ', this.goalSel), back),
      this.pic, this.text, this.note);
    new ResizeObserver(([e]) => {
      this.size = { w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) };
      this.draw();
    }).observe(this.pic);
    this.stopSel.onchange = () => {
      this.look(Number(this.stopSel.value));
      this.refresh();
    };
    this.goalSel.onchange = () => {
      this.goal = this.goalSel.value;
      this.refresh();
    };
    this.pic.addEventListener('pointermove', (e) => this.point(this.pumpAt(e)));
    this.pic.addEventListener('pointerleave', () => this.point(null));
    this.pic.addEventListener('blur', () => this.point(null));
    this.pic.addEventListener('click', (e) => {
      this.point(this.pumpAt(e));
      this.take();
    });
    this.pic.addEventListener('keydown', (e) => this.key(e));
  }

  /** Look at the pass at a stop (0-based), toward the next other planet. */
  look(stop: number | null): void {
    this.stop = stop;
    this.goal = null;
    this.at = null;
  }

  /** The chain is another one now; until `update` has it, the map takes no input. */
  expire(): void {
    this.stale = true;
  }

  /** The chain at the dates shown; null: not known (`why`), and what is drawn is an earlier one. */
  update(ids: readonly string[], result: ChainResult | null, why: string): void {
    this.root.classList.toggle('waiting', !result);
    const said = result ? '' : why;
    if (this.note.textContent !== said) this.note.textContent = said;
    // The note lies over the readout: one or the other (its room stays).
    this.root.classList.toggle('noted', said !== '');
    if (!result) return;
    this.chain = { ids, result };
    this.stale = false;
    this.refresh();
  }

  private body(id: string): MapBody {
    return this.host.bodies.find((b) => b.id === id)!;
  }

  private refresh(): void {
    if (!this.chain || this.stale) return;
    const { ids, result } = this.chain;
    const last = ids.length - 2;
    if (this.stop !== null && this.stop > last) this.look(null);
    const stop = this.stop ?? last;
    const here = ids[stop];
    if (this.goal === here) this.goal = null;
    const goal = this.goal ?? ids.slice(stop + 1).find((id) => id !== here) ?? ids.find((id) => id !== here) ?? this.host.bodies.find((b) => b.id !== here)!.id;
    options(this.stopSel, ids.slice(0, -1).map((id, i) => [String(i), `${i + 1}. ${this.body(id).name}`]), String(stop));
    options(this.goalSel, this.host.bodies.filter((b) => b.id !== here).map((b) => [b.id, b.name]), goal);
    const d: PassMapData = { stops: ids.map((id) => this.body(id)), result, muSun: this.host.muSun, stop, goal: this.body(goal), ratios: this.host.ratios, bodies: this.host.bodies };
    const of = `${[...new Set(ids)].sort().join()},${ids.slice(0, -1).includes(ids[ids.length - 1])},${goal}`;
    let { axes, heat: h } = this.shown ?? {};
    if (of !== this.heatOf || !axes || !h) {
      this.heatOf = of;
      axes = mapAxes(d.stops, d.goal);
      h = heat(axes, d.goal.orbit, d.muSun);
      const img = new ImageData(HEAT_N, HEAT_N);
      // (The canvas has its first row at the top.)
      for (let j = 0; j < HEAT_N; j++) img.data.set(h.rgba.subarray(4 * j * HEAT_N, 4 * (j + 1) * HEAT_N), 4 * (HEAT_N - 1 - j) * HEAT_N);
      this.canvas.getContext('2d')!.putImageData(img, 0, 0);
    }
    this.shown = { d, s: passScene(d), axes, heat: h };
    this.draw();
  }

  private draw(): void {
    const { w, h } = this.size;
    if (!this.shown || w < 80 || h < 60) return;
    const { d, s, axes, heat: colors } = this.shown;
    const f = mapFrame(w, h);
    Object.assign(this.canvas.style, { left: `${f.l}px`, top: `${f.t}px`, width: `${f.r - f.l}px`, height: `${f.b - f.t}px` });
    const here = d.stops[d.stop].name;
    this.paint(passMapSvg(s, d, f, axes, colors, this.at, `Orbits ${s.pass?.launch ? 'a launch from' : 'a pass of'} ${esc(here)} can give, colored by the slowest arrival at ${esc(d.goal.name)}`));
    const info = s.pass && this.at !== null ? passInfo(s.pass, this.at, d.goal.orbit, d.muSun) : null;
    const lines = info ? this.about(info) : this.overview();
    this.say(lines);
    const deg = Math.round((this.at ?? s.pass?.pump ?? 0) * DEG);
    this.pic.ariaValueMin = '0';
    this.pic.ariaValueMax = '180';
    this.pic.ariaValueNow = String(deg);
    this.pic.ariaValueText = lines.join('. ');
  }

  private say(lines: string[]): void {
    this.write(`${roomy(ROOM, lines.map((t, i) => `<div${i === 0 ? ' class="pl-where-first"' : ''}>${esc(t)}</div>`).join(''))}<div class="pl-where-caveat">${CAVEAT}</div>`);
  }

  /** What the map shows, and the answer in short. */
  private overview(): string[] {
    const { d, s } = this.shown!;
    const here = d.stops[d.stop].name;
    if (!s.pass) return [d.stop === 0 ? 'The first leg has no solution: move its dates first.' : 'A leg next to this flyby has no solution: move its dates first.'];
    const [one, more] = [slowest(s.pass.near, d.goal.orbit, d.muSun), slowest(s.pass.all, d.goal.orbit, d.muSun)];
    const after = d.stops.findIndex((b, i) => i > d.stop && b.id === d.goal.id);
    const now = after < 0 ? NaN : after === d.stops.length - 1 ? d.result.arrivalVInf : d.result.flybys[after - 1].vInfInMag;
    const name = d.goal.name;
    const off = s.pass.targets.filter((t) => t.passes === 1 && !onMap(this.shown!.axes, t)).map((t) => t.name).slice(0, 4);
    const launch = s.pass.launch;
    return [
      launch ? `Leaving ${here} at v∞ ${km(s.pass.w)} km/s, any direction` : `Thick line: one pass of ${here}, v∞ ${km(s.pass.w)} km/s`,
      ...this.clicks(s.pass),
      more === null ? `No pass at this v∞ gets as far as ${name}` : one === null ? `One pass does not get to ${name}; more do, at v∞ ${km(more)}`
        : one - more < 5 ? `Least v∞ at ${name} ${km(one)} km/s` : `Least v∞ at ${name} ${km(one)}, more passes ${km(more)} km/s`,
      ...(off.length ? [`Off the map: ${off.join(', ')}`] : Number.isFinite(now) ? [`This chain gets there at v∞ ${km(now)} km/s`] : []),
    ];
  }

  /** What there is to click on the map as it is. */
  private clicks(p: Pass): string[] {
    const on = (t: CurvePoint) => onMap(this.shown!.axes, t);
    const [dots, diamonds] = [p.marks.some(on), p.targets.some(on)];
    if (p.launch) return diamonds ? ['Diamonds are planets in reach: click one'] : [];
    return dots && diamonds ? ['White dots come back, diamonds go on: click one'] : dots ? ['White dots come back: click one'] : diamonds ? ['Diamonds are planets in reach: click one'] : [];
  }

  /** The orbit pointed at. */
  private about({ orbit, period, mark, target, passes, rp, arrival }: PassInfo): string[] {
    const { d } = this.shown!;
    const here = d.stops[d.stop];
    const goal = d.goal.name;
    const days = (s: number) => `${Math.round(s / DAY).toLocaleString('en-US')} days`;
    const far = arrival && (arrival.far !== null && arrival.far - arrival.least > 50 ? [arrival.far, 'aphelion'] as const : arrival.near !== null && arrival.near - arrival.least > 50 ? [arrival.near, 'perihelion'] as const : null);
    const first = `Next orbit ${(orbit.rp / AU).toFixed(2)} × ${(orbit.ra / AU).toFixed(2)} AU, period ${days(period)}`;
    const launch = this.shown!.s.pass!.launch;
    if (target) {
      return [
        first,
        launch ? `v∞ at ${target.name} ${km(target.w)} km/s or more` : `v∞ at ${target.name} ${km(target.w)} to ${km(target.fastest)} km/s, by orbit`,
        launch ? 'The launch can leave this way' : target.passes > 1 ? `Takes ${target.passes} passes of ${here.name}, not one` : `One pass of ${here.name} is enough`,
        d.stops[d.stop + 1].id === target.id ? `${target.name} is the next stop already` : target.passes > 1 ? 'Come back first: a white dot' : `Click to add ${target.name} as stop ${d.stop + 2}`,
      ];
    }
    return [
      first,
      mark ? `${mark.m}:${mark.n}, back at ${here.name} after ${days(period * mark.n)}` : `Not in step with ${here.name}: no return`,
      arrival ? `v∞ at ${goal} ${km(arrival.least)} km/s or more${far ? ` (${far[1]} ${km(far[0])})` : ''}` : `Does not come as far as ${goal}`,
      passes > 1 ? `Takes ${passes} passes of ${here.name}, not one`
        : launch ? 'The launch can leave this way' : `One pass${rp > 1e9 ? ', very far out' : ` at ${fromCenter(rp, here.id)}`}${mark ? '. Click to add it' : ''}`,
    ];
  }

  // -- Pointing ----------------------------------------------------------------------

  private pumpAt(e: MouseEvent): number | null {
    const s = this.shown;
    if (!s?.s.pass || this.stale || this.root.classList.contains('waiting')) return null;
    const b = this.pic.getBoundingClientRect();
    return pointed(s.s.pass, mapFrame(this.size.w, this.size.h), s.axes, e.clientX - b.left, e.clientY - b.top);
  }

  private point(at: number | null): void {
    if (at === this.at) return;
    this.at = at;
    this.pic.classList.toggle('can', this.mark()?.passes === 1 || !!this.next());
    this.draw();
  }

  private mark() {
    return this.at === null ? null : this.shown?.s.pass?.marks.find((m) => m.pump === this.at) ?? null;
  }

  /** The planet pointed at, if it can be the next stop. */
  private next() {
    const { d, s } = this.shown ?? {};
    return this.at === null ? null : s?.pass?.targets.find((t) => t.pump === this.at && t.passes === 1 && d!.stops[d!.stop + 1].id !== t.id) ?? null;
  }

  private take(): void {
    if (this.stale || this.root.classList.contains('waiting')) return;
    const [m, to] = [this.mark(), this.next()];
    const { d, s } = this.shown ?? {};
    if (!d || !s || (!to && m?.passes !== 1)) return;
    this.at = null;
    this.pic.classList.remove('can');
    if (to) this.host.go(d.stop, to.id);
    else this.host.add(d.stop, { m: m!.m, n: m!.n }, s.pass!.crank);
  }

  private key(e: KeyboardEvent): void {
    const p = this.shown?.s.pass;
    if (!p || this.stale || e.ctrlKey || e.metaKey || e.altKey) return;
    // (Up the line, to a larger orbit, is a smaller pump angle.)
    const way = { ArrowRight: -1, ArrowUp: -1, ArrowLeft: 1, ArrowDown: 1 }[e.key];
    if (!way && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (!way) return this.take();
    const from = this.at ?? p.pump;
    if (e.shiftKey) {
      const next = [...p.marks, ...p.targets.filter((t) => onMap(this.shown!.axes, t))].filter((m) => way * (m.pump - from) > 1e-9).sort((a, b) => way * (a.pump - b.pump))[0];
      if (next) this.point(next.pump);
    } else {
      const { pump: lo } = p.all[0], { pump: hi } = p.all[p.all.length - 1];
      this.point(Math.max(lo, Math.min(hi, from + way / DEG)));
    }
  }
}

/** A picker's choices and the one chosen, touched only where they changed (it may be open). */
function options(sel: HTMLSelectElement, all: readonly (readonly [string, string])[], value: string): void {
  const key = JSON.stringify(all);
  if (sel.dataset.all !== key) {
    sel.dataset.all = key;
    sel.replaceChildren(...all.map(([v, textContent]) => el('option', { value: v, textContent })));
  }
  if (sel.value !== value) sel.value = value;
}
