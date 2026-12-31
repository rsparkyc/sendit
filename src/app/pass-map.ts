/**
 * "Where next?" in the Flyby chain tab: every planet's lines of constant v∞ on one map of orbits (pass-map-view.ts draws it), and
 * which orbits the next pass of a planet can give. It takes the top-down map's place while it is wanted, so it is in view while a plot's dot is
 * dragged and costs nobody else any room; "Enlarge" gives it the results' and the plots' room too.
 *
 * Pointing anywhere says what the orbit there is and how fast it meets each planet. A click on a return or a planet of the
 * pass's line adds that stop to the chain. A click anywhere else chooses the orbit, and the row below offers the legs it can be:
 * "Plan this leg" puts that one in the chain and looks for dates that come closest to those v∞ (chain-editor.ts). At the
 * first stop, before there is any flyby, the line is what the launch can give.
 */
import { el, esc } from './dom';
import { drawer, enlarger, roomy, writer } from './chain-views';
import { distance, graph, graphSvg, isLarge, legsOver, mapFrame, mapScale, meets, onLook, passInfo, passMapSvg, passScene, pointed, reachOf, type Graph, type MapBody, type MapFrame, type Meet, type Pass, type PassInfo, type PassMapData, type PassScene, type Spot } from './pass-map-view';
import { legChoices, type LegChoice } from './leg-choice';
import type { Box } from './flyby-view';
import { orbitPeriod, type ChainResult, type LegAim, type Orbit, type Ratio } from './planning-layer';
import type { SystemView } from './system-view';
import { fromCenter } from './units';

const DEG = 180 / Math.PI;
const km = (v: number) => (v / 1e3).toFixed(2);
const km1 = (v: number) => (v / 1e3).toFixed(1);

export interface PassMapHost {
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

/** A leg planned from here: what was asked, and between which planets. */
export interface Asked { aim: LegAim; orbit: Orbit }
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
  return [
  [`Thick line: one pass of ${M}, v∞ 88.88 km/s`, `Leaving ${M} at v∞ 88.88 km/s, any direction`, `${size} ${look.unit.unit}, period ${period}`],
  ['White dots come back, diamonds go on: click one', `Diamonds are ${noun}s in reach: click one`, `v∞ ${met} km/s${names.length > 4 ? `, and ${names.length - 4} more` : ''}`, `8:8, back at ${M} after ${period}`],
  [`Or click where two ${noun}s’ lines cross: that orbit goes between them`, `v∞ at ${M} 88.88 to 88.88 km/s, by orbit`, `${M} gives v∞ 88.88 now, this needs 88.88: the dates before it will change`, `Asked v∞ 88.88 at ${M}, 88.88 at ${M}; found 88.88 and 88.88 km/s`],
  ['One pass at 88,888,888 km radius. Click to add it', `Click to add ${M} as stop 88`, `Off the map: ${off}`, 'Click to choose this orbit'],
  ];
}
const CAVEAT = 'Estimates without dates: the plots check them';
const NOTHING = 'Choose an orbit on the map first';

const same = (a: Spot | null, b: Spot | null): boolean => a === b || (!!a && !!b && ('pump' in a ? 'pump' in b && a.pump === b.pump : 'orbit' in b && a.orbit.rp === b.orbit.rp && a.orbit.ra === b.orbit.ra));

export class PassMap {
  private readonly lines = el('div', { className: 'pl-where-svg' });
  private readonly svg = el('div', { className: 'pl-where-svg' });
  private readonly pic = el('div', { className: 'pl-where-pic', tabIndex: 0, role: 'slider' }, this.lines, this.svg);
  private readonly text = el('div', { className: 'pl-where-text' });
  private readonly note = el('div', { className: 'pl-map-note', role: 'status' });
  private readonly stopSel = el('select', { className: 'ui-input', title: 'Pass to look at' });
  private readonly legSel = el('select', { className: 'ui-input', title: 'Leg on the orbit chosen' });
  private readonly planBtn = el('button', { className: 'ui-btn small', type: 'button', textContent: 'Plan this leg', title: 'Plan this leg: put it in the chain and find dates with these v∞' });
  private readonly big = enlarger((on) => this.host.enlarge(on));
  readonly root: HTMLElement;
  private readonly paint = drawer(this.svg);
  private readonly room: string[][];
  private readonly write = writer(this.text);
  private chain: { ids: readonly string[]; result: ChainResult } | null = null;
  /** The stop left (0-based); null: the last flyby, or with none the first stop. */
  private stop: number | null = null;
  private shown: { d: PassMapData; s: PassScene } | null = null;
  private graph: { of: string; g: Graph } | null = null;
  /** The planets' lines with their texts where they are best, and what is drawn of them. */
  private plain: { of: string; svg: string; taken: Box[] } = { of: '', svg: '', taken: [] };
  private drawn: { of: string; taken: Box[] } = { of: '', taken: [] };
  private at: Spot | null = null;
  private chosen: Extract<Spot, { orbit: Orbit }> | null = null;
  private legs: LegChoice[] = [];
  private asked: Asked | null = null;
  private answer: Answer = 'now';
  /** The chain has changed since what is drawn: its stop numbers may be another stop's, so nothing is taken from it. */
  private stale = false;
  private size = { w: 0, h: 0 };

  constructor(private readonly host: PassMapHost) {
    const { noun } = host.view;
    this.pic.ariaLabel = `Orbit after the pass: arrow keys move along the line, with Shift to the next return or ${noun}; Page Up and Page Down go to where two ${noun}s’ lines cross, and from there the arrow keys go anywhere; Enter adds the pass, or chooses the orbit`;
    this.room = roomFor(host.view);
    // (Its room from the start: the picture would change its size once it has been drawn.)
    this.say(['']);
    this.root = el('div', { className: 'pl-where', hidden: true },
      el('div', { className: 'pl-where-head' }, el('label', {}, 'Leaving ', this.stopSel), this.big.btn),
      this.pic, this.text, el('div', { className: 'pl-where-leg' }, this.legSel, this.planBtn), this.note);
    new ResizeObserver(([e]) => {
      this.size = { w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) };
      this.draw();
    }).observe(this.pic);
    this.stopSel.onchange = () => {
      this.look(Number(this.stopSel.value));
      this.refresh();
    };
    this.planBtn.onclick = () => this.plan();
    this.pic.addEventListener('pointermove', (e) => this.point(this.spotAt(e)));
    this.pic.addEventListener('pointerleave', () => this.point(null));
    this.pic.addEventListener('blur', () => this.point(null));
    this.pic.addEventListener('click', (e) => {
      this.point(this.spotAt(e));
      this.take();
    });
    this.pic.addEventListener('keydown', (e) => this.key(e));
    this.offer();
  }

  /** Look at the pass at a stop (0-based). */
  look(stop: number | null): void {
    this.stop = stop;
    this.at = null;
    this.choose(null);
  }

  /** What a leg planned here was asked to be, shown beside what the chain has; null: nothing. */
  ask(asked: Asked | null): void {
    this.asked = asked;
  }

  /** The chain is another one now; until `update` has it, the map takes no input. */
  expire(): void {
    this.stale = true;
    this.planBtn.disabled = true;
  }

  /** The chain at the dates shown; null: not known (`why`), and what is drawn is an earlier one. `answer`: what it is to the leg asked for. */
  update(ids: readonly string[], result: ChainResult | null, why: string, answer: Answer): void {
    this.root.classList.toggle('waiting', !result);
    const said = result ? '' : why;
    if (this.note.textContent !== said) this.note.textContent = said;
    // The note lies over the readout: one or the other (its room stays).
    this.root.classList.toggle('noted', said !== '');
    if (!result) return;
    const other = this.chain?.ids.join() !== ids.join();
    this.chain = { ids, result };
    this.answer = answer;
    this.stale = false;
    this.refresh();
    if (other) this.offer();
    this.planBtn.disabled = !this.legs.length;
  }

  private frame(): MapFrame {
    return mapFrame(this.size.w, this.size.h, this.host.view.look);
  }

  private readonly on = (o: Orbit): boolean => onLook(o, this.host.view.look);

  /** An orbit in numbers: "0.72 × 1.02 AU, period 293 days". */
  private sizes(o: Orbit, period: number): string {
    const { unit } = this.host.view.look;
    const at = (r: number) => (unit.digits ? (r / unit.size).toFixed(unit.digits) : Math.round(r / unit.size).toLocaleString('en-US'));
    return `${at(o.rp)} × ${at(o.ra)} ${unit.unit}, period ${this.host.view.long(period, true)}`;
  }

  private body(id: string): MapBody {
    return this.host.view.bodies.find((b) => b.id === id)!;
  }

  private refresh(): void {
    if (!this.chain || this.stale) return;
    const { ids, result } = this.chain;
    const last = ids.length - 2;
    if (this.stop !== null && this.stop > last) this.look(null);
    const stop = this.stop ?? last;
    options(this.stopSel, ids.slice(0, -1).map((id, i) => [String(i), `${i + 1}. ${this.body(id).name}`]), String(stop));
    const d: PassMapData = { stops: ids.map((id) => this.body(id)), result, muSun: this.host.view.mu, stop, ratios: this.host.ratios, bodies: this.host.view.bodies };
    this.shown = { d, s: passScene(d) };
    this.draw();
  }

  /** The planets' lines and where they cross, for the map's size. */
  private graphNow(): Graph {
    const f = this.frame();
    const of = String(isLarge(f));
    if (this.graph?.of !== of) this.graph = { of, g: graph(this.host.view.bodies, this.host.view.mu, f) };
    return this.graph.g;
  }

  /** The planets whose lines are clear: those of the chain, and those the pass (or launch) looked at can go to. */
  private strong(): Set<string> {
    const { d, s } = this.shown!;
    return new Set([...d.stops.map((b) => b.id), ...(s.pass?.targets ?? []).filter((t) => t.passes === 1).map((t) => t.id), ...(this.chosen?.ids ?? [])]);
  }

  private draw(): void {
    const { w, h } = this.size;
    if (!this.shown || w < 80 || h < 60) return;
    const { d, s } = this.shown;
    const f = this.frame();
    const strong = this.strong();
    const of = [w, h, ...[...strong].sort()].join();
    if (this.plain.of !== of) this.plain = { of, ...graphSvg(this.graphNow(), f, strong) };
    // The numbers on the planets' lines make way for the legs' circles.
    const keep = legsOver(s, f, this.plain.taken);
    const now = [of, ...keep.map((b) => `${b.x} ${b.y}`)].join();
    if (this.drawn.of !== now) {
      const { svg, taken } = keep.length ? graphSvg(this.graphNow(), f, strong, keep) : this.plain;
      this.lines.innerHTML = svg;
      this.drawn = { of: now, taken };
    }
    const here = d.stops[d.stop].name;
    const { at } = this;
    this.paint(passMapSvg(s, d, f, at, this.chosen?.orbit ?? this.asked?.orbit ?? null, `Orbits by their closest and farthest from ${esc(this.host.view.about)}, with each ${this.host.view.noun}’s lines of equal v∞, and those ${s.pass?.launch ? 'a launch from' : 'a pass of'} ${esc(here)} can give`, this.drawn.taken));
    const info = s.pass && at && 'pump' in at ? passInfo(s.pass, at.pump, d.muSun) : null;
    const orbit = at && 'orbit' in at ? at.orbit : !at ? this.chosen?.orbit : null;
    const lines = info ? this.about(info) : orbit ? this.anywhere(orbit) : this.overview();
    this.say(lines);
    const deg = Math.round((at && 'pump' in at ? at.pump : s.pass?.pump ?? 0) * DEG);
    this.pic.ariaValueMin = '0';
    this.pic.ariaValueMax = '180';
    this.pic.ariaValueNow = String(deg);
    this.pic.ariaValueText = lines.join('. ');
  }

  private say(lines: string[]): void {
    this.write(`${roomy(this.room, lines.map((t, i) => `<div${i === 0 ? ' class="pl-where-first"' : ''}>${esc(t)}</div>`).join(''))}<div class="pl-where-caveat">${CAVEAT}</div>`);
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
      this.askedText() ?? `Or click where two ${this.host.view.noun}s’ lines cross: that orbit goes between them`,
      ...(off.length ? [`Off the map: ${off.join(', ')}`] : []),
    ];
  }

  /** The leg planned here: asked against found. (While dates are looked for, the chain has those from before: nothing is found yet.) */
  private askedText(): string | null {
    const { d } = this.shown!;
    const { aim } = this.asked ?? {};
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
  private speeds(met: readonly Meet[]): string {
    if (!met.length) return `Meets no ${this.host.view.noun}`;
    const { d } = this.shown!;
    const ids: readonly string[] = this.chosen?.ids ?? [];
    const rank = (m: Meet) => (ids.includes(m.id) ? 0 : d.stops.some((b) => b.id === m.id) ? 1 : 2);
    const first = [...met].sort((a, b) => rank(a) - rank(b)).slice(0, 4);
    const text = met.filter((m) => first.includes(m)).map((m) => `${m.name} ${km1(m.w)}`).join(', ');
    return `v∞ ${text} km/s${met.length > 4 ? `, and ${met.length - 4} more` : ''}`;
  }

  /** Any orbit of the map: what it is, how fast it meets the planets, and whether the pass looked at gives it. */
  private anywhere(o: Orbit): string[] {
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
      this.speeds(met), reach,
      ...(this.at && met.length > 1 ? ['Click to choose this orbit'] : []),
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
      mark ? `${mark.m}:${mark.n}, back at ${here.name} after ${this.host.view.long(period * mark.n, true)}` : this.speeds(met),
      passes > 1 ? `Takes ${passes} passes of ${here.name}, not one` : launch ? 'The launch can leave this way' : `One pass${rp > this.host.view.hardly(here.id) ? ', very far out' : ` at ${fromCenter(rp, here.id)}`}${mark ? '. Click to add it' : ''}`,
      ...(!mark && met.length > 1 ? ['Click to choose this orbit'] : []),
    ];
  }

  // -- Pointing ----------------------------------------------------------------------

  private get closed(): boolean {
    return this.stale || this.root.classList.contains('waiting');
  }

  /** Where the pointer was last. */
  private was: [number, number] | null = null;

  private spotAt(e: MouseEvent): Spot | null {
    if (!this.shown || this.closed) return null;
    // A click comes in whole pixels, a move does not: a click is where the pointer was, so that it takes what was said there.
    if (e.type !== 'click' || !this.was || Math.hypot(e.clientX - this.was[0], e.clientY - this.was[1]) > 1.5) this.was = [e.clientX, e.clientY];
    const b = this.pic.getBoundingClientRect();
    return pointed(this.shown.s.pass, this.graphNow(), this.frame(), this.was[0] - b.left, this.was[1] - b.top);
  }

  private point(at: Spot | null): void {
    if (same(at, this.at)) return;
    this.at = at;
    const mark = this.mark();
    this.pic.classList.toggle('can', !!at && (mark ? mark.passes === 1 : 'orbit' in at || !!this.next() || !this.targetAt()));
    this.draw();
  }

  private mark() {
    const { at } = this;
    return at && 'pump' in at ? this.shown?.s.pass?.marks.find((m) => m.pump === at.pump) ?? null : null;
  }

  private targetAt() {
    const { at } = this;
    return at && 'pump' in at ? this.shown?.s.pass?.targets.find((t) => t.pump === at.pump) ?? null : null;
  }

  /** The planet pointed at, if it can be the next stop. */
  private next() {
    const t = this.targetAt();
    const { d } = this.shown ?? {};
    return t && t.passes === 1 && d!.stops[d!.stop + 1].id !== t.id ? t : null;
  }

  private take(): void {
    const { d, s } = this.shown ?? {};
    const { at } = this;
    if (this.closed || !d || !s || !at) return;
    const [m, to] = [this.mark(), this.next()];
    if (to || m) {
      if (!to && m!.passes !== 1) return;
      this.at = null;
      this.pic.classList.remove('can');
      if (to) this.host.go(d.stop, to.id);
      else this.host.add(d.stop, { m: m!.m, n: m!.n }, s.pass!.crank);
      return;
    }
    if (this.targetAt()) return;
    if ('orbit' in at) this.choose(at);
    else {
      const i = passInfo(s.pass!, at.pump, d.muSun);
      if (i) this.choose({ orbit: i.orbit });
    }
    this.draw();
  }

  /** Choose an orbit (null: none), and offer the legs it can be. */
  private choose(to: Extract<Spot, { orbit: Orbit }> | null): void {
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
    this.planBtn.disabled = this.stale || !this.legs.length;
  }

  private plan(): void {
    const leg = this.legs[Number(this.legSel.value)];
    if (!leg || this.closed) return;
    const { orbit } = this.chosen!;
    this.at = null;
    this.choose(null);
    this.host.plan(leg, orbit);
  }

  private key(e: KeyboardEvent): void {
    const { s, d } = this.shown ?? {};
    if (!s || !d || this.stale || e.ctrlKey || e.metaKey || e.altKey) return;
    // (Up the line, to a larger orbit, is a smaller pump angle.)
    const way = { ArrowRight: -1, ArrowUp: -1, ArrowLeft: 1, ArrowDown: 1 }[e.key];
    const page = { PageDown: 1, PageUp: -1 }[e.key];
    if (!way && !page && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (page) return this.nextCross(page);
    if (!way) {
      // Enter on the orbit chosen plans it.
      if (this.chosen && this.at && 'orbit' in this.at && same(this.at, this.chosen)) return this.plan();
      return this.take();
    }
    if (this.at && 'orbit' in this.at) {
      const { x, y, orbit } = mapScale(this.frame());
      const k = e.shiftKey ? 10 : 2;
      const o = orbit(x(this.at.orbit.rp) + (e.key === 'ArrowRight' ? k : e.key === 'ArrowLeft' ? -k : 0), y(this.at.orbit.ra) + (e.key === 'ArrowDown' ? k : e.key === 'ArrowUp' ? -k : 0));
      if (o) this.point({ orbit: o });
      return;
    }
    const p = s.pass;
    if (!p) return;
    const from = this.at?.pump ?? p.pump;
    if (e.shiftKey) {
      const next = [...p.marks, ...p.targets.filter(this.on)].filter((m) => way * (m.pump - from) > 1e-9).sort((a, b) => way * (a.pump - b.pump))[0];
      if (next) this.point({ pump: next.pump });
    } else {
      const { pump: lo } = p.all[0], { pump: hi } = p.all[p.all.length - 1];
      this.point({ pump: Math.max(lo, Math.min(hi, from + way / DEG)) });
    }
  }

  /** To the next place where two planets' lines cross, of the planets whose lines are clear, the planet left first. */
  private nextCross(way: number): void {
    const { d } = this.shown!;
    const strong = this.strong();
    const here = d.stops[d.stop].id;
    const all = this.graphNow().crosses.filter((c) => c.ids.every((id) => strong.has(id)));
    all.sort((a, b) => Number(b.ids.includes(here)) - Number(a.ids.includes(here)));
    if (!all.length) return;
    const i = all.findIndex((c) => same(this.at, { orbit: c.orbit }));
    const { orbit, ids } = all[i < 0 ? (way > 0 ? 0 : all.length - 1) : (i + way + all.length) % all.length];
    this.point({ orbit, ids });
  }
}

/** v∞ at the two ends of leg `leg` (0-based), m/s. */
export const legSpeeds = (r: ChainResult, leg: number): [number, number] => [leg === 0 ? Math.sqrt(r.c3) : r.flybys[leg - 1].vInfOutMag, leg === r.legs.length - 1 ? r.arrivalVInf : r.flybys[leg].vInfInMag];

/** A picker's choices and the one chosen, touched only where they changed (it may be open). */
function options(sel: HTMLSelectElement, all: readonly (readonly [string, string])[], value: string): void {
  const key = JSON.stringify(all);
  if (sel.dataset.all !== key) {
    sel.dataset.all = key;
    sel.replaceChildren(...all.map(([v, textContent]) => el('option', { value: v, textContent })));
  }
  if (sel.value !== value) sel.value = value;
}
