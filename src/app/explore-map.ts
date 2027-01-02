/**
 * Exploring on the Tisserand Graph: a tour made up by clicking, one step at a time, with no destination, no dates and no search. It
 * begins with a body alone. A click on an orbit leaves on it; then the graph is about the body just reached: the line its pass
 * can leave on, returns (white dots) and other bodies (diamonds), and a click goes on from there. The steps stay on the graph as
 * numbered points; a click on one goes back to it. The math is planning/explore.ts: circles in one plane, as the graph is.
 *
 * It is a guest on the map of pass-map.ts, which it has while exploring, and which zooms and moves as ever: after a step the view stays if what comes next is in it. The chain is not touched until "Find dates" makes the
 * tour the chain, on dates that were found for it (chain-editor.ts).
 */
import { button, el } from './dom';
import { options, passLayers, type MapGuest } from './pass-map';
import { distance, meets, offText, orbitSize, passInfo, speedsText, type MapBody, type MapLayers, type MapPoint, type MapSystem, type Pass, type PassInfo, type Spot } from './pass-map-view';
import { bodyColor } from './flyby-view';
import { circular, comeBack, curve, flightOf, goals, goOn, hereOf, leaveOn, lineOf, orbitAt, orbitPeriod, passesNeeded, reachOfPass, resonancePumps, routeOf, slowest, THERE, vInfAt, type Here, type Orbit, type Place, type Ratio, type Refusal, type RoutePlan, type Step, type Exploration as Tour, type Flight } from './planning-layer';
import type { SystemView } from './system-view';
import { fromCenter } from './units';

const km = (v: number) => (v / 1e3).toFixed(2);
const YEAR = 365.25 * 86400;
const c3 = (w: number) => `C3 ${((w / 1e3) ** 2).toFixed(1)} km²/s²`;

/** No dates: the search was stopped, or not begun, as even the fastest flights would outlast the planet positions. Neither: it found none. */
export interface NoDates { stopped?: boolean; tooLong?: boolean }

/** A flight's length: in years once it is some of them. */
export const longTime = (view: SystemView, s: number): string => (view.range.unit === 'years' && s > 2 * YEAR ? `${(s / YEAR).toFixed(1)} years` : view.long(s, true));

export interface ExploreHost {
  view: SystemView;
  ratios: readonly Ratio[];
  /** Look for dates for the tour, and make it the chain on those: null when it is. Otherwise what is known of why not; the words for it are the host's. */
  find(plan: RoutePlan): Promise<NoDates | null>;
  /** When the tour would end as explored, if that is after the planet positions do (`last`); else null. */
  outlasts(plan: RoutePlan): { at: number; last: number } | null;
  /** The tour is another one now, or nobody looks: a search for the one before is of no use. */
  drop(): void;
}

/** The orbit left on and what it is there: `to` the bodies it goes on to, or why it cannot be. */
interface Way { to: MapBody[]; no: Refusal | null }

export class Explorer implements MapGuest {
  private readonly from = el('select', { className: 'ui-input', title: 'Body to explore from' });
  readonly head = el('label', {}, 'From ', this.from);
  private readonly trail = el('div', { className: 'pl-explore-trail', role: 'group', ariaLabel: 'Steps so far' });
  private readonly back = button('Step back', () => this.undo(), 'small', { title: 'Take back the last change to this exploration' });
  private readonly findBtn = button('Find dates', () => void this.find(), 'small primary', { title: 'Find dates on which the legs keep near these orbits, and make it the chain (one Undo step)' });
  readonly foot = el('div', { className: 'pl-explore-foot' }, this.trail, this.back, this.findBtn);
  readonly system: MapSystem;
  /** Set by the map: draw it anew. */
  draw: (moved?: boolean) => void = () => {};
  /** Set by the map: the chain is this tour now, so show that. */
  leave: () => void = () => {};
  private readonly bodies: MapBody[];
  private readonly places: Place[];
  private tour: Tour | null = null;
  private history: Tour[] = [];
  /** An orbit to leave on that goes to several bodies: which is still to be said. */
  private chosen: { orbit: Orbit; to: MapBody[] } | null = null;
  private pass: Pass | null = null;
  private here!: Here;
  /** The search for this tour's dates: under way, or what came of it. */
  private search: { looking: object } | { none: NoDates } | null = null;

  constructor(private readonly host: ExploreHost) {
    const { view } = host;
    // (The model has them on circles: what is drawn and said of them is by those, too.)
    this.bodies = view.bodies.map((b) => ({ ...b, orbit: { rp: distance(b), ra: distance(b) } }));
    const able = this.bodies.filter((b) => b.lines !== false);
    this.places = able.map(({ id, gm }) => ({ id, gm, a: distance(this.body(id)), minRadius: view.system.members.find((m) => m.id === id)!.minRadius }));
    this.system = { about: view.about, noun: view.noun, mu: view.mu, look: view.look, bodies: this.bodies };
    options(this.from, able.map((b) => [b.id, b.name]), '');
    this.from.onchange = () => this.set({ start: this.from.value, steps: [] });
  }

  /** Begin, or go on where it was left. `from`: the body to begin at. */
  open(from: string): void {
    if (!this.places.length) return;
    this.tour ??= { start: this.places.some((p) => p.id === from) ? from : this.places[0].id, steps: [] };
    this.refresh();
  }

  close(): void {
    this.chosen = null;
    this.stop();
  }

  /** There is something to explore about this center. */
  get able(): boolean {
    return this.places.length > 1;
  }

  private body(id: string): MapBody {
    return this.bodies.find((b) => b.id === id)!;
  }

  private place(id: string): Place {
    return this.places.find((p) => p.id === id)!;
  }

  // -- The tour ----------------------------------------------------------------------

  private set(tour: Tour): void {
    this.history.push(this.tour!);
    this.tour = tour;
    this.changed();
  }

  private undo(): void {
    // (An orbit chosen, but not yet where it goes: that is all there is to take back.)
    if (this.chosen) return this.changed();
    const was = this.history.pop();
    if (!was) return;
    this.tour = was;
    this.changed();
  }

  private changed(): void {
    this.chosen = null;
    this.stop();
    this.search = null;
    this.refresh();
    this.draw(true);
  }

  private stop(): void {
    if (this.search && 'looking' in this.search) {
      this.search = null;
      this.host.drop();
    }
  }

  private add(step: Step | Refusal): boolean {
    if ('why' in step) return false;
    this.set({ ...this.tour!, steps: [...this.tour!.steps, step] });
    return true;
  }

  /** Back to when only this many steps were taken. */
  private backTo(steps: number): void {
    this.set({ ...this.tour!, steps: this.tour!.steps.slice(0, steps) });
  }

  /** On to a body by an orbit. */
  private go(orbit: Orbit, to: string): boolean {
    return this.add(goOn(this.here, orbit, this.place(to), this.host.view.mu));
  }

  private async find(): Promise<void> {
    const mine = { looking: {} };
    this.chosen = null;
    this.search = mine;
    this.controls();
    this.draw();
    const none = await this.host.find(routeOf(this.tour!, this.here)).catch((): NoDates => ({}));
    if (this.search !== mine) return;
    this.search = none && !none.stopped ? { none } : null;
    this.controls();
    if (none === null) this.leave();
    else this.draw();
  }

  /** What follows from the tour: where it is, what can be done from there, and the controls. */
  private refresh(): void {
    const here = (this.here = hereOf(this.tour!, this.places, this.host.view.mu));
    this.pass = here.w === null ? null : this.passOf(here, here.w);
    options(this.from, this.places.map((p) => [p.id, this.body(p.id).name]), this.tour!.start);
    this.controls();
  }

  private passOf(here: Here, w: number): Pass | null {
    const { mu } = this.host.view;
    const { place: p, pump } = here;
    const at = circular(p.a, mu);
    const [line, reach] = [lineOf(p, w, mu), reachOfPass(here, mu)];
    if (!line || !reach) return null;
    return {
      launch: false, at, w, crank: 0, gm: p.gm, minRadius: p.minRadius, pump, reach: [...reach],
      all: curve(at, w, 0, mu, ...line, 180), near: curve(at, w, 0, mu, ...reach, 60),
      marks: resonancePumps(at, w, mu, this.host.ratios).flatMap((q) => {
        const o = q.pump >= line[0] && q.pump <= line[1] ? orbitAt(at, w, q.pump, 0, mu) : null;
        return o ? [{ ...q, ...o, passes: passesNeeded(w, pump, q.pump, p.gm, p.minRadius) }] : [];
      }),
      targets: goals(here, this.places, mu).map((g, i, all) => ({ nth: i - all.findIndex((x) => x.id === g.id), ...g.orbit, pump: g.pump, id: g.id, name: this.body(g.id).name, w: g.w, fastest: g.w, passes: g.passes })),
    };
  }

  /** The row under the map: the steps, or where to go by the orbit chosen. */
  private controls(): void {
    const { start, steps } = this.tour!;
    const looking = !!this.search && 'looking' in this.search;
    this.back.disabled = !this.history.length && !this.chosen;
    this.findBtn.disabled = !steps.length || looking;
    if (this.chosen) {
      const { orbit, to } = this.chosen;
      this.trail.replaceChildren(el('span', { textContent: 'On to' }), ...to.map((b) => button(b.name, () => this.go(orbit, b.id), 'small', { title: `Go to ${b.name} on the orbit chosen` })));
      return;
    }
    const stops = [{ id: start, ratio: null as Ratio | null }, ...steps.map((s) => ({ id: s.to, ratio: s.ratio }))];
    this.trail.replaceChildren(...stops.flatMap(({ id, ratio }, i) => {
      const { name } = this.body(id);
      const text = ratio ? `${ratio.m}:${ratio.n} ${name}` : name;
      const b = i === steps.length ? el('b', { textContent: text, title: 'You are here' }) : button(text, () => this.backTo(i), 'small', { title: i ? `Go back to ${name}, stop ${i + 1}` : `Go back to leaving ${name}` });
      return i ? [el('span', { textContent: '›', ariaHidden: 'true' }), b] : [b];
    }));
    this.trail.scrollLeft = this.trail.scrollWidth;
  }

  // -- On the map ----------------------------------------------------------------------

  layers(): MapLayers {
    const { mu, look, about, noun } = this.host.view;
    const { start, steps } = this.tour!;
    const stops = [start, ...steps.map((s) => this.body(s.to).id)].map((id) => this.body(id));
    const here = this.body(this.here.place.id);
    const l = passLayers({ pass: this.pass, legs: steps.map((s) => s.orbit) }, { stops, stop: steps.length }, { look, about, noun }, this.chosen);
    const first = steps.length ? [] : slowest(this.here.place, this.places, mu).map(({ id, orbit }): MapPoint => ({
      key: `body:${id}`, orbit, shape: 'diamond', color: bodyColor(id), size: 7, takes: true, cls: 'pl-target', data: { body: id, passes: 1 },
    }));
    return {
      ...l,
      alt: `Orbits by their closest and farthest from ${about}, with each ${noun}’s lines of equal v∞, ${steps.length ? `the ${steps.length === 1 ? 'step' : `${steps.length} steps`} taken, and what a pass of ${here.name} can give` : `and the slowest ways to leave ${here.name}`}`,
      strong: steps.length ? l.strong : new Set([here.id, ...(this.chosen?.to ?? []).map((b) => b.id)]),
      points: [...first, ...l.points.map((p) => (p.key === legKey(steps.length) ? { ...p, takes: false, under: true } : p.shape === 'diamond' && this.off(p.orbit, bodyOf(p.key)!) ? { ...p, hollow: true } : p))],
      // From orbit to orbit along the line of the body passed between them.
      ways: steps.slice(1).map((s, i) => {
        const p = this.place(s.from);
        const [a, b] = [steps[i].pump, s.left];
        return { from: steps[i].orbit, to: s.orbit, color: bodyColor(s.from), by: curve(circular(p.a, mu), s.out, 0, mu, Math.min(a, b), Math.max(a, b), 16).sort((x, y) => (b > a ? x.pump - y.pump : y.pump - x.pump)) };
      }),
      aimed: steps.length ? legKey(steps.length) : null,
      crosses: !steps.length,
      any: (at) => this.way(at).to.length > 0,
    };
  }

  /** What leaving on an orbit that is no point of its own comes to. */
  private way({ orbit, pump, ids }: Spot): Way {
    const { mu } = this.host.view;
    // (On the line it is at that place of it, not at the pixel's.)
    const left = pump !== undefined && this.here.w !== null ? leaveOn(this.here, orbitAt(circular(this.here.place.a, mu), this.here.w, pump, 0, mu) ?? orbit, mu) : leaveOn(this.here, orbit, mu);
    if ('why' in left) return { to: [], no: left };
    const to = meets(orbit, this.bodies, mu).map((m) => this.body(m.id)).filter((b) => b.id !== this.here.place.id);
    // (Where the lines of two were seen to cross, it is about those.)
    const seen = ids ? to.filter((b) => ids.includes(b.id)) : [];
    return { to: seen.length ? seen : to, no: null };
  }

  take(at: Spot): boolean {
    const { steps } = this.tour!;
    const leg = steps.findIndex((_, i) => at.key === legKey(i + 1));
    if (leg >= 0) {
      this.backTo(leg + 1);
      return true;
    }
    const id = bodyOf(at.key);
    if (id) return this.go(at.orbit, id);
    const ratio = this.host.ratios.find((r) => at.key === `return:${r.m}:${r.n}`);
    if (ratio) return this.add(comeBack(this.here, ratio, this.host.view.mu));
    const { to } = this.way(at);
    if (to.length === 1) return this.go(at.orbit, to[0].id);
    this.chosen = { orbit: at.orbit, to };
    this.controls();
    this.draw();
    return false;
  }

  // -- In words -------------------------------------------------------------------------

  read(at: Spot | null): string[] {
    const { view } = this.host;
    const { steps } = this.tour!;
    const orbit = at?.orbit ?? this.chosen?.orbit;
    if (!orbit) return this.overview();
    const first = `${orbitSize(view.look, orbit)}, period ${view.long(orbitPeriod(orbit, view.mu), true)}`;
    const leg = steps.findIndex((_, i) => at?.key === legKey(i + 1));
    if (leg >= 0) {
      const s = steps[leg], f = this.here.ways[0].flights[leg];
      return [`Step ${leg + 1}: ${this.body(s.from).name} to ${this.body(s.to).name}, ${this.long(f.tof)}`, first, `v∞ ${km(s.out)} leaving, ${km(s.into)} km/s arriving${missed(f) && `; ${this.body(s.to).name} is ${missed(f)}`}`, offText(orbit, view.look) || (leg + 1 === steps.length ? 'You are here' : 'Click to go back to it')];
    }
    const info = at?.pump !== undefined && this.pass ? passInfo(this.pass, at.pump, view.mu) : null;
    const speeds = speedsText(meets(orbit, this.bodies, view.mu), [this.here.place.id, ...(this.chosen?.to ?? []).map((b) => b.id)], view.noun);
    if (info?.mark) return [first, `${info.mark.m}:${info.mark.n}, back at ${this.name} after ${this.long(info.period * info.mark.n)}`, this.passed(info), info.passes > 1 ? 'Come back another way first' : 'Click to come back'];
    const id = bodyOf(at?.key);
    const f = id ? this.flight(orbit, id) : null;
    const met = id && `v∞ at ${this.body(id).name} ${km(info?.target?.w ?? vInfAt(orbit, this.place(id).a, view.mu) ?? 0)} km/s${f ? `, after ${this.long(f.tof)}` : ''}`;
    if (info?.target) return [first, met || speeds, this.passed(info), info.passes > 1 ? 'Come back first: a white dot' : this.goes(orbit, this.body(info.target.id))];
    const { to, no } = id ? { to: [this.body(id)], no: null } : this.way({ ...at, orbit });
    const how = info ? this.passed(info) : no ? this.refused(no) : this.here.w === null ? this.launch(orbit) : `One pass of ${this.name} is enough`;
    return [first, met || speeds, how, no ? '' : !to.length ? `It goes on to no other ${view.noun}` : !at ? 'Choose where it goes, below' : to.length === 1 ? this.goes(orbit, to[0]) : `Click, then choose: ${to.map((b) => b.name).slice(0, 3).join(', ')}${to.length > 3 ? '…' : ''}`].filter(Boolean);
  }

  /** How far from where it is needed a body is that was passed before, in words; '': it is there, or may be. */
  private off(orbit: Orbit, id: string): string {
    const f = this.flight(orbit, id);
    return f ? missed(f) : '';
  }

  /** How it would get to a body by an orbit. */
  private flight(orbit: Orbit, id: string): Flight | null {
    const { mu } = this.host.view;
    const s = goOn(this.here, orbit, this.place(id), mu);
    return 'why' in s ? null : flightOf(this.here, s, this.places, mu);
  }

  private goes(orbit: Orbit, to: MapBody): string {
    const off = this.off(orbit, to.id);
    return off ? `${to.name} is ${off} then: click to go anyway` : `Click to go to ${to.name}`;
  }

  private long(s: number): string {
    return longTime(this.host.view, s);
  }

  private get name(): string {
    return this.body(this.here.place.id).name;
  }

  private launch(orbit: Orbit): string {
    const left = leaveOn(this.here, orbit, this.host.view.mu);
    return 'why' in left ? this.refused(left) : `Leaves ${this.name} at v∞ ${km(left.w)} km/s, ${c3(left.w)}`;
  }

  private refused(no: Refusal): string {
    return no.why === 'misses' ? `Does not meet ${this.name}` : no.why === 'passes' ? `Takes ${no.passes} passes of ${this.name}, not one` : `${this.name} gives v∞ ${km(this.here.w!)}, this needs ${km(no.need)}`;
  }

  private passed({ passes, rp }: PassInfo): string {
    const { id } = this.here.place;
    return passes > 1 ? `Takes ${passes} passes of ${this.name}, not one` : rp > this.host.view.hardly(id) ? 'One pass, very far out' : `One pass at ${fromCenter(rp, id)}`;
  }

  private overview(): string[] {
    const { view } = this.host;
    const { steps } = this.tour!;
    if (!steps.length) return [`Leaving ${this.name}: click any orbit that meets it`, `Diamonds are the slowest way to each ${view.noun}`, `Or where two ${view.noun}s’ lines cross, to arrive faster`];
    const { search, pass } = this;
    const [way] = this.here.ways;
    const now = [`At ${this.name}, v∞ ${km(this.here.w!)} km/s, after ${this.long(way.time)}`, `Left ${this.body(this.tour!.start).name} at v∞ ${km(steps[0].out)} km/s, ${c3(steps[0].out)}`];
    const late = this.host.outlasts(routeOf(this.tour!, this.here));
    if (late) now[1] = lastText(view, late.last);
    if (search) return [...now, ...('looking' in search ? ['Looking for dates…'] : search.none.tooLong ? ['Too long to find dates for (why is below):', 'go back a step, or leave earlier'] : ['No dates found (why is below): change a step,', 'or look again with a wider search range'])];
    const next = pass?.marks.some((m) => m.passes === 1) ? 'White dots come back, diamonds go on: click one' : `Diamonds are ${view.noun}s in reach: click one`;
    if (late) return [...now, endsText(view, late.at), next];
    const bad = way.flights.findIndex((f) => !!missed(f));
    if (bad >= 0) now[1] = `Step ${bad + 1}: ${this.body(steps[bad].to).name} is ${missed(way.flights[bad])} then: dates will differ`;
    return [...now, next, 'Or click anywhere on the thick line'];
  }

  room(): string[][] {
    const { view } = this.host;
    const M = view.system.members.map((m) => m.name).reduce((a, b) => (b.length > a.length ? b : a), '');
    const period = view.long(888888 * view.system.time.size, true);
    const date = 88 * YEAR;
    return [
      [`Step 88: ${M} to ${M}, ${period}`, `At ${M}, v∞ 88.88 km/s, after ${period}`, `Leaving ${M}: click any orbit that meets it`],
      [`Left ${M} at v∞ 88.88 km/s, C3 888.8 km²/s²`, `Step 88: ${M} is 188° behind then: dates will differ`, lastText(view, date)],
      [`Leaves ${M} at v∞ 88.88 km/s, C3 888.8 km²/s²`, `${M} gives v∞ 88.88, this needs 88.88`, endsText(view, date)],
      [`Click, then choose: ${M}, ${M}, ${M}…`, `${M} is 188° behind then: click to go anyway`, 'or look again with a wider search range'],
    ];
  }
}

/** That a tour would end after the planet positions do: when they do, and when it would. */
const lastText = ({ noun, date }: SystemView, last: number): string => `${noun[0].toUpperCase()}${noun.slice(1)} positions end ${date(last)}`;
const endsText = (view: SystemView, at: number): string => `This ends ${view.date(at)}: only faster ways fit`;

const legKey = (n: number) => `leg:${n}`;
const missed = ({ miss }: Flight): string => (miss !== null && Math.abs(miss) > THERE ? `${Math.round((Math.abs(miss) * 180) / Math.PI)}° ${miss > 0 ? 'ahead' : 'behind'}` : '');
/** The body a diamond is for; of any other point null. */
const bodyOf = (key?: string): string | null => (key?.startsWith('body:') ? key.split(':')[1] : null);
