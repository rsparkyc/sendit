/**
 * Capture at a planet by flying past its moons (#310): the Flyby chain tab about that planet. A goal and the longest time it may take;
 * "Find a tour" has the planner look for tours (moon-job.ts) and lists the best one's stops, one under the other, with its orbits
 * on the map of the moons' lines (moon-map.ts), which stays in view. "Fly this tour" turns it into burns in the plan, on a copy
 * that is applied once, at the end; the list and the map follow the flight pass by pass.
 *
 * It begins where the plan's flight comes to the planet. With only a chain there (chain-editor.ts) a tour can be looked for all the
 * same, from the chain's own dates; flying it flies the chain first and then looks again, from the arrival as flown.
 * Nothing here is about a planet in particular: which have such moons, the units and the axes follow from the body data.
 */
import { captureFault } from './capture-orbit';
import { el, esc } from './dom';
import { DurationField } from './duration-field';
import { drawer } from './chain-views';
import { flybySvg } from './flyby-view';
import { MoonMap, orbitSize } from './moon-map';
import type { MoonAsk, MoonFlyAnswer, MoonGoalAsked, MoonProgress, MoonSearchAnswer, MoonStop, MoonTour } from './moon-types';
import { burnNames, burnsOf, finer, firstGoal, firstLongest, goalFault, nameOf, orbitAfter, tourCenters, upTo, usefulMoons, withCorrections, type FoundArrival } from './moon-view';
import type { MissionPlan } from './mission-layer';
import { budget } from './nodes';
import { fmtDv, fmtDvFine } from './numfmt';
import { memberOf, type FlybyReport } from './planning-layer';
import { button, FlybyDistance, fold, pane, Stale } from './planner-widgets';
import { systemView, type SystemView } from './system-view';
import { DAY } from './time';
import { fmtDay, plannerDate } from './timefmt';
import { bodyRadius, distanceMode, fromSurface, onDistanceMode } from './units';

const DEG = 180 / Math.PI;
/** Room, px, from which the results are beside the map (as in chain-editor.ts, but they need less here). */
const BESIDE_W = 760;
const BESIDE_H = 380;
/** The last orbit is flown on for this long (moon-job.ts LASTING), and positions are held a little longer, days. */
const AFTER = 365 + 60;

type Job<T extends string> = Omit<Extract<import('./protocol').ToPlanner, { type: T }>, 'id'>;

export interface MoonHost {
  plan(): MissionPlan;
  missionId(): string;
  /** The flight has begun: what it is flown with stays. */
  begun(): boolean;
  /** Where the plan's flight comes to a body with such moons (`body`: to this one); null: nowhere, or that is over. */
  arrival(body?: string): FoundArrival | null;
  /** When the mission's time is up, s TDB (none: Infinity). */
  deadline(): number;
  /** Jobs in the planner worker, with its bar and Cancel; null when canceled. */
  searchMoons(job: Job<'moon-search'>, ta: number, tb: number): Promise<MoonSearchAnswer | null>;
  flyMoons(job: Job<'moon-fly'>, ta: number, tb: number, onProgress: (p: MoonProgress) => void): Promise<MoonFlyAnswer | null>;
  /** Put a flown tour in the plan, its burns under these names; why not, or null. */
  applyTour(plan: MissionPlan, names: string[], first: number): string | null;
  nodeNames(): readonly string[];
  back(): void;
}

/** A chain that comes to the planet and is not flown yet. */
export interface ChainThere {
  t: number;
  vInf: [number, number, number];
  /** Fly it into the plan, reporting into `out`; whether all of it worked. */
  fly(out: HTMLElement): Promise<boolean>;
}

const size = (v: readonly number[]) => Math.hypot(v[0], v[1], v[2]);
const days = (d: number) => `${d < 10 ? d.toFixed(1) : Math.round(d).toLocaleString('en-US')} days`;
/** Same words for a burn everywhere. */
const passesOf = (stops: readonly MoonStop[]): string => {
  const n = stops.filter((z) => z.kind === 'pass').length;
  return `${n} ${n === 1 ? 'pass' : 'passes'}`;
};
const BURN: Record<MoonStop['burns'][number]['kind'], string> = { aim: 'Aim', correction: 'On the way here', capture: 'Capture', goal: 'Into the orbit' };

/** The pass as the close-up draws it (flyby-view.ts). */
function report(z: MoonStop, minRadius: number): FlybyReport | null {
  if (!z.pass || z.vInf === null) return null;
  const radius = bodyRadius(z.body);
  const rp = radius + z.altitude;
  const out = size(z.pass.after);
  return { body: z.body, t: z.t, vInfIn: z.pass.before, vInfOut: z.pass.after, vInfInMag: size(z.pass.before), vInfOutMag: out, mismatch: 0, turnAngle: z.pass.turn, rpBallistic: rp, rpPowered: rp, periapsisDv: 0, radius, minRadius,
    ballisticBelowSurface: rp < radius, ballisticBelowMin: rp < minRadius, poweredBelowSurface: rp < radius, poweredBelowMin: rp < minRadius };
}

export class MoonEditor {
  readonly root: HTMLElement;
  private view: SystemView;
  private chain: ChainThere | null = null;
  private from: FoundArrival | null = null;
  private goal!: MoonGoalAsked;
  private longest = 0;
  private answer: { r: MoonSearchAnswer; settings: string; effort: 1 | 2 | 3 } | null = null;
  private pick = 0;
  private flown: MoonFlyAnswer | null = null;
  /** The tour that was flown, as the search had it. */
  private asFound: MoonTour | null = null;
  private live: MoonProgress | null = null;
  private selected: number | null = null;
  private working: 'find' | 'fly' | null = null;
  private readonly map = new MoonMap((i) => this.select(i, true));
  private readonly strip = el('div', { className: 'pl-strip where' });
  private readonly title = el('b');
  private readonly arrives = el('span');
  private readonly results = el('div', { className: 'pl-tour-result', role: 'status' });
  private readonly numbers = el('div', { className: 'pl-tour-numbers' });
  private readonly stale = new Stale(this.numbers);
  private readonly others = el('div', { className: 'pl-tour-others', role: 'radiogroup', ariaLabel: 'Tours found' });
  private readonly list = el('div', { className: 'pl-tour', role: 'list', ariaLabel: 'Stops of the tour' });
  private readonly goalSel = el('select', { className: 'ui-input', title: 'Goal' });
  private readonly periSel = el('select', { className: 'ui-input', title: 'Periapsis of the orbit' },
    el('option', { value: 'free', textContent: 'wherever the tour leaves it' }), el('option', { value: 'set', textContent: 'at an altitude…' }));
  private readonly periField = el('label', { className: 'pl-field' }, el('span', { textContent: 'Periapsis' }), this.periSel);
  private readonly peri = this.end('periapsis', 'Periapsis');
  private readonly apo = this.end('apoapsis', 'Apoapsis');
  private readonly time: DurationField;
  private readonly sum = el('div', { className: 'pl-chain-sum' });
  private readonly out = el('div', { className: 'pl-apply-out', role: 'status' });
  private readonly findBtn = button('Find a tour', () => void this.find());
  private readonly widerBtn = button('Look wider', () => void this.find(true));
  private readonly flyBtn = button('Fly this tour', () => void this.fly(), 'primary');

  constructor(private readonly host: MoonHost) {
    this.view = systemView(tourCenters()[0]);
    this.time = new DurationField({
      label: 'Longest time', name: 'Longest time from the arrival to the goal', precision: 'day', part: 'day',
      limits: () => [DAY, Math.max(DAY, Math.min(20 * 365.25 * DAY, this.host.deadline() - (this.start()?.t ?? 0)))], most: () => (this.host.deadline() < Infinity ? 'when the mission’s time is up' : 'the longest it can be'),
      set: (t) => { this.longest = t / DAY; this.time.setValue(t); this.render(); },
    });
    this.goalSel.onchange = () => {
      const v = this.goalSel.value;
      this.setGoal(firstGoal(this.view.central, v === 'capture' ? null : v));
    };
    this.periSel.onchange = () => {
      if (this.goal.kind !== 'planet') return;
      this.setGoal({ ...this.goal, periapsis: this.periSel.value === 'free' ? null : captureFault(this.view.central, { periapsis: -Infinity, apoapsis: 0 }, Infinity)!.limit });
    };
    onDistanceMode(() => { this.syncGoal(); this.render(); });
    this.widerBtn.title = 'Look wider: takes about three times as long, and never finds a worse one';
    const head = el('div', { className: 'pl-tour-head' }, button('‹ Flyby chain', () => this.host.back(), 'small'), this.title, this.arrives);
    this.root = pane('pl-chain pl-moons', [
      el('div', { className: 'pl-tour-goal' },
        el('label', { className: 'pl-field' }, el('span', { textContent: 'Goal' }), this.goalSel), this.apo.root, this.periField, this.peri.root),
      el('div', { className: 'pl-days' }, this.time.root),
      fold('How this works',
        el('div', { className: 'hint', textContent: 'A pass of a moon turns the ship’s way past it. Passing ahead of the moon takes speed off the ship’s orbit about the planet, passing behind it adds some, and neither costs fuel. After a burn into a very long orbit, one pass after another makes the orbit smaller.' }),
        el('div', { className: 'hint', textContent: 'On the map every orbit about the planet is a point: how close it comes to the planet across, how far out it goes up. All orbits on one of a moon’s lines meet that moon at the same v∞, so a pass moves the ship along such a line, and where two moons’ lines cross it can change from one moon to the other.' }),
        el('div', { className: 'hint', textContent: 'Finding a tour takes up to half a minute; it takes the moons where they really are, and the ship on ellipses between them. Flying it takes two to six minutes: every pass is aimed and flown in the full simulation, and where a pass turns out not to lead on, another way or another tour is tried, so the list can change and get shorter. The last orbit is flown on for a year to see that it lasts. No burn goes exactly as planned: small corrections come on top as you fly.' })),
    ], [this.out, this.sum, el('div', { className: 'pl-row' }, this.flyBtn, this.findBtn, this.widerBtn)]);
    const body = this.root.firstElementChild!;
    // Beside the map there is room for all of what was found; in a narrower window it comes after the goal.
    const found = el('div', { className: 'pl-tour-found' }, this.results, this.others, this.list);
    const help = body.lastElementChild!;
    const column = el('div', { className: 'pl-tour-column' }, this.strip, body);
    const main = el('div', { className: 'pl-chain-main' }, column);
    this.results.append(this.numbers, el('div', { className: 'hint', textContent: 'Radiation near the planet is not modeled.' }));
    this.strip.append(this.map.root);
    this.root.prepend(head, main);
    help.before(found);
    new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      if (width === 0) return;
      const beside = width >= BESIDE_W && height > BESIDE_H;
      if (beside === (found.parentElement === main)) return;
      this.root.classList.toggle('beside', beside);
      if (beside) main.append(found);
      else help.before(found);
    }).observe(this.root);
  }

  /** The tour of `body`'s moons: from the plan's flight there, or from a chain that is not flown yet. */
  open(body: string, chain: ChainThere | null): void {
    if (this.working) return;
    const other = !this.goal || this.view.central !== body;
    this.view = systemView(body);
    this.chain = chain;
    this.from = this.host.arrival(body);
    // (A flight to the same place at about the same time is that chain, flown.)
    if (chain && this.from && Math.abs(this.from.t - chain.t) > 30 * DAY) this.from = null;
    if (other) {
      this.answer = this.flown = this.live = null;
      this.selected = null;
      this.stale.clear();
      delete this.numbers.dataset.html;
      this.out.replaceChildren();
      this.longest = Math.min(firstLongest(body), Math.max(1, (this.host.deadline() - (this.start()?.t ?? 0)) / DAY));
      this.time.setValue(this.longest * DAY);
      this.goalSel.replaceChildren(
        el('option', { value: body, textContent: `Orbit about ${this.view.about}` }),
        ...usefulMoons(this.view.system).map((m) => el('option', { value: m.id, textContent: `Orbit about ${m.name}` })),
        el('option', { value: 'capture', textContent: 'Just captured' }));
      this.setGoal(firstGoal(body, body));
    }
    this.render();
  }

  /** The plan or its flight changed. */
  planChanged(plan: MissionPlan): void {
    this.stale.check(plan);
    if (!this.goal || this.working) return;
    const now = this.host.arrival(this.view.central);
    // (The flight of a changed plan takes a moment: nothing found then says nothing yet.)
    if (now && (!this.chain || Math.abs(now.t - this.chain.t) <= 30 * DAY) && now.t !== this.from?.t) {
      this.from = now;
      this.render();
    }
  }

  private start(): { t: number; vInf: number } | null {
    return this.from ?? (this.chain && { t: this.chain.t, vInf: size(this.chain.vInf) });
  }

  // -- The goal -----------------------------------------------------------------------

  private get about(): string {
    return this.goal?.kind === 'moon' ? this.goal.moon : this.view.central;
  }

  private end(which: 'periapsis' | 'apoapsis', name: string): FlybyDistance {
    const to = (alt: number) => ({ ...this.goal, [which]: alt }) as MoonGoalAsked;
    return new FlybyDistance(NaN, () => this.about, {
      name,
      lowest: () => captureFault(this.about, { periapsis: -Infinity, apoapsis: 0 }, Infinity)!.limit,
      lowestIs: () => `the lowest safe altitude at ${nameOf(this.about)}`,
      refuse: (alt) => {
        const f = goalFault(this.view.central, to(alt));
        const at = (x: number) => fromSurface(x, this.about);
        return !f ? null : f.what === 'low' ? `The lowest safe altitude at ${nameOf(this.about)} is ${at(f.limit)}.` : f.what === 'far' ? `An orbit about ${nameOf(this.about)} has to stay below ${at(f.limit)}.` : 'The periapsis cannot be above the apoapsis.';
      },
      set: (alt) => this.setGoal(to(alt)),
    });
  }

  private setGoal(g: MoonGoalAsked): void {
    this.goal = g;
    this.syncGoal();
    this.render();
  }

  private syncGoal(): void {
    const g = this.goal;
    if (!g) return;
    this.goalSel.value = g.kind === 'moon' ? g.moon : g.kind === 'planet' ? this.view.central : 'capture';
    this.apo.root.hidden = g.kind === 'capture';
    this.periField.hidden = g.kind !== 'planet';
    this.peri.root.hidden = g.kind === 'capture' || g.periapsis === null;
    if (g.kind === 'capture') return;
    this.apo.show(g.apoapsis);
    if (g.periapsis !== null) this.peri.show(g.periapsis);
    this.periSel.value = g.periapsis === null ? 'free' : 'set';
  }

  // -- Jobs ---------------------------------------------------------------------------

  private settings(): string {
    return JSON.stringify([this.view.central, this.goal, this.longest, !!this.from]);
  }

  /** What was found is for the goal, the time and the arrival as they are now (an arrival read from the flight is off by some minutes). */
  private current(): boolean {
    const s = this.start();
    return !!this.answer && !!s && this.answer.settings === this.settings() && Math.abs(this.answer.r.ask.t - s.t) < DAY;
  }

  private ask(effort: 1 | 2 | 3): MoonAsk {
    const { t, vInf } = this.start()!;
    // (With a plan the search reads the arrival from its flight.)
    return { body: this.view.central, t, vInf: this.from ? [vInf, 0, 0] : this.chain!.vInf, altitude: null, goal: this.goal, longest: this.longest, effort };
  }

  private span(plan: MissionPlan | null, t: number): [number, number] {
    return [plan ? Math.min(plan.epoch, t) : t - 30 * DAY, t + (this.longest + AFTER) * DAY];
  }

  private async look(effort: 1 | 2 | 3): Promise<boolean> {
    const settings = this.settings();
    const ask = this.ask(effort);
    const plan = this.from ? finer(upTo(this.host.plan(), ask.t).plan) : null;
    const r = await this.host.searchMoons({ type: 'moon-search', plan, ask }, ...this.span(plan, ask.t));
    if (!r) return false;
    this.answer = { r, settings, effort };
    this.pick = 0;
    this.flown = this.live = null;
    this.selected = null;
    this.stale.clear();
    delete this.numbers.dataset.html;
    return r.ok;
  }

  private async work(what: 'find' | 'fly', f: () => Promise<void>): Promise<void> {
    if (this.working || !this.start()) return;
    this.working = what;
    this.out.replaceChildren();
    delete this.out.dataset.state;
    this.render();
    try {
      await f();
    } catch (e) {
      this.out.dataset.state = 'failed';
      this.out.innerHTML = `<div class="pl-fail">${esc(this.sentence((e as Error).message))}</div>`;
    } finally {
      this.working = null;
      this.live = null;
      this.render();
    }
  }

  private find(wider = false): Promise<void> {
    const was = this.answer?.effort ?? 1;
    return this.work('find', async () => { await this.look(wider ? (Math.min(3, was + 1) as 2 | 3) : 1); });
  }

  private fly(): Promise<void> {
    return this.work('fly', async () => {
      const say = (state: string, html: string) => { this.out.dataset.state = state; this.out.innerHTML = html; };
      /** The tour is one the player has seen, from the arrival as it is flown. */
      const before = !!this.from && this.current();
      if (!this.from) {
        const { chain } = this;
        if (!(await chain!.fly(this.out))) return;
        this.from = { body: this.view.central, t: chain!.t, vInf: size(chain!.vInf) };
        say('running', '<div class="hint">The chain is in the plan. Looking for tours from its arrival as flown…</div>');
      }
      const given = this.host.plan();
      if (this.host.begun() && finer(given) !== given) {
        return say('failed', '<div class="pl-fail">This flight has begun, and passes of moons need it worked out more finely from the launch on. Rewind it to its start, then fly the tour.</div>');
      }
      if (!this.current() && !(await this.look(this.answer?.effort ?? 1))) {
        return say('failed', this.answer?.r.message ? `<div class="pl-fail">${esc(this.sentence(this.answer.r.message))}</div>` : '');
      }
      const { r } = this.answer!;
      const start = this.host.plan();
      // (Found just now, from the arrival as flown: not what the player saw when they asked. One the ship cannot do is not begun.)
      const takes = withCorrections(r.tours[this.pick]).dv;
      const aboard = budget(upTo(start, r.ask.t).plan).remaining;
      if (!before && takes > aboard) {
        return say('partial', `<div class="pl-fail">The chain is in the plan, the tour is not: from its arrival as flown the best tour found takes ${fmtDv(takes)}, and the ship arrives with ${fmtDv(aboard)}. Look wider, allow more time, or ask for a larger orbit.</div>`);
      }
      const { plan: base, removed } = upTo(start, r.ask.t);
      const plan = finer(base);
      // (The one chosen, and those to go on to when it cannot be flown.)
      const tours = [r.tours[this.pick], ...r.tours.filter((_, i) => i !== this.pick)];
      say('running', '<div class="hint">Flying the tour, pass by pass: two to six minutes. The map and the clock can be used meanwhile; the plan gets it all at the end.</div>');
      const f = await this.host.flyMoons({ type: 'moon-fly', plan, missionId: this.host.missionId(), ask: r.ask, capture: tours[0].capture, others: tours.slice(1).map((t) => t.capture) }, ...this.span(plan, r.ask.t), (p) => {
        this.live = p;
        this.render();
      });
      if (!f) return say('canceled', '<div class="hint">Canceled: the plan is as it was.</div>');
      this.flown = f;
      this.asFound = tours[f.tour] ?? tours[0];
      this.selected = null;
      const put = (anyway = false) => {
        if (!anyway && this.host.plan() !== start) {
          say('failed', '<div class="pl-fail">The tour is flown, but the plan changed meanwhile. Putting the tour in it takes the plan back to how it was, with the tour added.</div>');
          return this.out.append(button('Put the tour in', () => put(true)));
        }
        const why = this.host.applyTour(f.plan, burnNames(f.stops, this.host.nodeNames().slice(0, plan.burns.length), f.plan.burns.length), plan.burns.length);
        if (why) return say('failed', `<div class="pl-fail">Not put in the plan: it would not be valid (${esc(why)}).</div>`);
        // (Its numbers are for the plan as it is now.)
        this.render();
        this.stale.of(this.host.plan());
        say(f.ok ? 'done' : 'partial', `<div class="${f.ok ? 'pl-ok' : 'pl-fail'}">In the plan: ${f.plan.burns.length - plan.burns.length} burns${removed ? `, in place of ${removed} that were there` : ''}, each named after the stop it is for.${finer(start) !== start ? ' The whole flight is now worked out more finely, as moons need: earlier passes may move a little.' : ''}</div>`);
      };
      if (f.ok) return put();
      say('failed', `<div class="pl-fail">${esc(this.sentence(f.message))} The plan is as it was.</div>`);
      if (f.plan.burns.length > plan.burns.length) this.out.append(button(f.reached === 'orbit' ? 'Put it in the plan: it ends in orbit' : 'Put what worked in the plan', () => put()));
    });
  }

  private readonly sentence = (s: string): string => (s ? `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}` : '');

  // -- What is shown ------------------------------------------------------------------

  private get tour(): MoonTour | null {
    return this.answer?.r.tours[this.pick] ?? null;
  }

  private get stops(): readonly MoonStop[] {
    return this.live?.stops ?? this.flown?.stops ?? this.tour?.stops ?? [];
  }

  private select(i: number | null, scroll = false): void {
    this.selected = i === this.selected && !scroll ? null : i;
    this.render();
    if (scroll) this.list.querySelector(`[data-stop="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  private render(): void {
    if (!this.goal) return;
    const s = this.start();
    const { view, stops } = this;
    this.title.textContent = `${nameOf(view.central)} by its moons`;
    this.arrives.textContent = s ? `Arrives ${fmtDay(s.t)} at v∞ ${(s.vInf / 1e3).toFixed(2)} km/s, ${this.from ? 'as your plan flies' : 'by the chain’s dates (not flown yet)'}` : 'Nothing arrives there';
    const selected = this.selected !== null && this.selected < stops.length ? this.selected : null;
    this.map.update(view, { stops, selected, goal: this.goal });
    const current = this.current();
    const busy = this.working !== null;
    this.findBtn.disabled = busy || !s;
    this.findBtn.textContent = this.answer && !current ? 'Find a tour again' : 'Find a tour';
    this.widerBtn.hidden = !this.answer || !current || this.answer.effort === 3;
    this.widerBtn.disabled = busy;
    this.flyBtn.disabled = busy || !s || !this.tour || !current;
    this.flyBtn.textContent = this.from ? 'Fly this tour' : 'Fly the chain and a tour';
    this.flyBtn.title = this.from ? 'Fly this tour: put its burns in the plan (two to six minutes)' : 'Fly the chain into the plan, look for tours again from its arrival as flown, and fly the best one (some minutes)';
    for (const f of [this.goalSel, this.periSel]) f.disabled = busy;
    for (const f of [this.time.root, this.apo.root, this.peri.root]) f.inert = busy;
    this.renderNumbers(current);
    this.renderOthers();
    this.renderStops(selected);
  }

  private renderNumbers(current: boolean): void {
    const r = this.answer?.r;
    const say = (html: string) => {
      if (this.numbers.dataset.html === html) return;
      this.numbers.dataset.html = this.numbers.innerHTML = html;
    };
    const row = (what: string, dv: string, time: string, cls = '') => `<tr${cls && ` class="${cls}"`}><td>${what}</td><td>${dv}</td><td>${time}</td></tr>`;
    if (this.live) {
      this.sum.innerHTML = `Flying${this.live.tour ? ` tour ${this.live.tour + 1} of ${this.live.tours}, the one before did not work` : ''}: ${passesOf(this.live.stops)}, ${days(this.live.days)}, <b>${fmtDv(this.live.dv)}</b> so far`;
      return;
    }
    const plan = this.from ? upTo(this.host.plan(), this.start()!.t).plan : null;
    const has = plan ? budget(plan).remaining : null;
    const { flown, tour } = this;
    if (!tour || !r) {
      const why = r?.message ?? '';
      const without = r?.alone ? ` With burns alone the same takes ${fmtDv(r.alone.dv)} ${r.alone.days < 0.5 ? 'at once' : `in ${days(r.alone.days)}`}.` : '';
      say(why ? `<div class="pl-fail">${esc(this.sentence(why))}${without} Allow more time, or choose another orbit.</div>` : `<div class="hint">Choose a goal, then Find a tour: how to get there with the least fuel by flying past ${esc(usefulMoons(this.view.system).map((m) => m.name).join(', '))}.${has === null ? '' : ` The ship arrives with ${fmtDv(has)}.`}</div>`);
      this.sum.textContent = this.working === 'find' ? 'Looking for tours: up to half a minute…' : 'No tour yet';
      return;
    }
    const need = withCorrections((flown && this.asFound) || tour);
    const { alone } = r;
    const [dv, time] = flown ? [flown.totals.all, flown.days] : [need.dv, tour.days];
    const left = flown ? flown.totals.left : has === null ? null : has - dv;
    const t = flown?.totals;
    const later = tour.stops.slice(1).flatMap((z) => z.burns);
    const into = (goal: boolean) => later.reduce((q, b) => q + ((b.kind === 'goal') === goal ? b.dv : 0), 0);
    const parts = t ? [['Aim before the planet', t.aim], ['Capture', t.capture], ['Planned between passes', t.planned], ['Corrections', t.corrections], ['Into the last orbit', t.goal]] as const
      : [['Capture', burnsOf(tour.stops[0])], ['Planned between passes', into(false)], ['Corrections, about', need.corrections], ['Into the last orbit', into(true)]] as const;
    /** So little that the first burn that does not go as planned uses it up. */
    const scarce = left !== null && left < Math.max(20, 0.05 * dv);
    /** Flown, and not at the goal: its numbers are for a part of the way, so they are not set beside the whole of it. */
    const short = !!flown && !flown.ok;
    let html = `<table class="pl-table pl-tour-sums"><tr><th></th><th>Burns</th><th>Time</th></tr>${row(short ? 'Flown before it stopped' : flown ? 'With its moons, as flown' : 'With its moons', fmtDv(dv), days(time), 'main')}`;
    html += parts.filter(([, v]) => v >= 0.05).map(([what, v]) => row(`<span class="pl-tour-part">${what}</span>`, fmtDv(v), '')).join('');
    if (flown) html += row('As searched for', fmtDv(need.dv), days((this.asFound ?? tour).days));
    html += alone ? row('Burns alone', fmtDv(alone.dv), alone.days < 0.5 ? 'at once' : days(alone.days)) : row('Burns alone', '—', 'not in that time');
    if (has !== null) html += row('The ship arrives with', fmtDv(has), '') + row(left! < 0 ? 'Short by' : short ? 'Left there' : flown ? 'Left at the end' : 'Would be left', fmtDv(Math.abs(left!)), '', left! < 0 ? 'main bad' : scarce ? 'main warnc' : 'main');
    html += '</table>';
    if (has !== null && left! < 0) html += `<div class="pl-fail">The ship has ${fmtDv(has)} and this takes ${fmtDv(dv)}: ${fmtDv(-left!)} short. Allow more time, ask for a larger orbit, or bring more propellant.</div>`;
    else if (scarce && !short) html += `<div class="pl-warn">${left! < 1 ? 'Nothing is left' : `Only ${fmtDv(left!)} is left`} for the corrections that burns need in flight: allow more time, ask for a larger orbit, or bring more propellant.</div>`;
    if (has === null) html += '<div class="hint">What the ship has left is known once the chain is flown.</div>';
    if (flown) {
      const { orbit, lasts, instead } = flown;
      const about = this.about;
      const alt = (o: { periapsis: number; apoapsis: number }) => `${fromSurface(o.periapsis, about).replace(/ km.*$/, '')} × ${fromSurface(o.apoapsis, about)}`;
      if (orbit) html += `<div>${short ? 'It is then in' : 'Ends in'} ${alt(orbit)} about ${esc(nameOf(about))}.${instead ? ` You asked for ${alt(instead)}: an orbit that size would not last there, so the largest that does was taken.` : ''}</div>`;
      if (flown.crosses.length) html += `<div class="pl-note">It comes near the orbit${flown.crosses.length > 1 ? 's' : ''} of ${esc(flown.crosses.map(nameOf).join(' and '))}: over years a close pass there can change it.</div>`;
      const other = (this.asFound ?? tour).stops.filter((z) => z.kind === 'pass').some((z, k) => flown.stops[k + 1]?.body !== z.body);
      if (flown.tour && !short) html += '<div class="pl-note">The tour chosen could not be flown to its end: this is another of those found.</div>';
      if (other && !short) html += `<div class="pl-note">${flown.tour ? 'It too' : 'The tour found'} could not be flown quite as it was: some passes are others.</div>`;
      if (lasts) html += `<div class="${lasts.ok ? '' : 'bad'}">${lasts.ok ? `It lasts: flown on for ${days(lasts.days)}, it stays between ${fromSurface(lasts.lowest, about)} and ${fromSurface(lasts.highest, about)}.` : `It does not last: ${days(lasts.days)}${flown.hits ? `, then the ship runs into ${esc(nameOf(flown.hits))}` : ''}.`}</div>`;
    }
    if (!flown && alone && alone.dv <= dv) html += '<div class="pl-warn">This saves nothing: burns alone get there with less. Look wider, or allow more time.</div>';
    if (!current && !flown) html += '<div class="pl-stale">For the goal or the time as they were: find a tour again.</div>';
    say(html);
    const saves = alone ? alone.dv - dv : 0;
    if (short) {
      this.sum.innerHTML = `<b class="bad">${flown.reached === 'orbit' ? 'In orbit, but not the one asked for' : 'The goal was not reached'}</b>: ${fmtDv(dv)} in ${days(time)}, ${passesOf(flown.stops)} flown`;
      return;
    }
    this.sum.innerHTML = this.working === 'find' ? 'Looking for tours: up to half a minute…' : `<b>${fmtDv(dv)}</b> in ${days(time)}${left === null ? '' : left < 0 ? `, <b class="bad">${fmtDv(-left)} short</b>` : `, <b class="${scarce ? 'warnc' : ''}">${fmtDv(left)} left</b>`}${alone && saves > 0 ? `, ${fmtDv(saves)} less than with burns alone` : ''}`;
  }

  private renderOthers(): void {
    const tours = this.answer?.r.tours ?? [];
    this.others.hidden = tours.length < 2 || !!this.flown || !!this.live;
    this.others.replaceChildren(...(this.others.hidden ? [] : tours.map((t, i) => {
      const b = el('button', { type: 'button', className: `pl-op${i === this.pick ? ' chosen' : ''}`, disabled: this.working !== null, innerHTML: `<b>${fmtDv(withCorrections(t).dv)}</b> <span>${days(t.days)}</span> <span>${passesOf(t.stops)}</span>` });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(i === this.pick));
      b.onclick = () => { this.pick = i; this.selected = null; this.render(); };
      return b;
    })));
  }

  private renderStops(selected: number | null): void {
    const { stops, view } = this;
    this.list.hidden = !stops.length;
    if (!stops.length) return this.list.replaceChildren();
    const radius = distanceMode() === 'radius';
    const unit = orbitSize(view.central, { rp: 1, ra: 1 }).replace(/^\S+ × \S+ /, '');
    const head = el('div', { className: 'pl-tour-row head', innerHTML: `<span></span><span>Stop</span><span>Date</span><span>${radius ? 'Radius' : 'Altitude'}, km</span><span title="Closest and farthest from the center of ${esc(nameOf(view.central))}">Orbit after, ${esc(unit)}</span><span>Burns, m/s</span>` });
    this.list.replaceChildren(head, ...stops.map((z, i) => {
      const o = orbitAfter(view.central, z);
      const alt = z.altitude + (radius ? bodyRadius(z.body) : 0);
      const dv = burnsOf(z);
      const name = z.kind === 'pass' ? nameOf(z.body) : z.kind === 'capture' ? 'Capture' : z.body === view.central ? 'Last orbit' : `Orbit ${nameOf(z.body)}`;
      const b = el('button', { type: 'button', className: 'pl-tour-row', title: `${plannerDate(z.t)}, ${days((z.t - stops[0].t) / DAY)} after the arrival`, dataset: { stop: String(i), kind: z.kind },
        innerHTML: `<span>${z.kind === 'pass' ? i : ''}</span><span>${esc(name)}</span><span>${fmtDay(z.t)}</span><span>${Number.isFinite(alt) ? Math.round(alt / 1e3).toLocaleString('en-US') : '—'}</span><span>${o ? orbitSize(view.central, o, true) : '—'}</span><span>${dv >= 0.05 ? dv.toFixed(1) : '·'}</span>` });
      b.setAttribute('aria-expanded', String(i === selected));
      b.onclick = () => this.select(i);
      return el('div', { role: 'listitem', className: 'pl-tour-stop' }, b, i === selected ? this.detail(z, i) : null);
    }));
  }

  /** The stop looked at: its picture, what the pass does, and its burns. */
  private detail(z: MoonStop, i: number): HTMLElement {
    const { view, stops } = this;
    const m = memberOf(view.system, z.body);
    const pic = el('div', { className: 'pl-pass-pic' });
    const f = m && report(z, m.minRadius);
    if (f) drawer(pic)(flybySvg(f, m.gm, z.body, nameOf(z.body)));
    const lines: string[] = [`${plannerDate(z.t, false)}, ${days((z.t - stops[0].t) / DAY)} after the arrival`];
    if (z.vInf !== null) lines.push(`v∞ ${(z.vInf / 1e3).toFixed(2)} km/s${z.pass ? `, turned ${(z.pass.turn * DEG).toFixed(1)}°` : ''}`);
    if (z.pass) lines.push(z.pass.side === 'ahead' ? 'Passes ahead of the moon: takes speed off the ship' : 'Passes behind the moon: adds speed to the ship');
    const before = orbitAfter(view.central, stops[i - 1]);
    const after = orbitAfter(view.central, z);
    if (after) lines.push(`Orbit ${before ? `${orbitSize(view.central, before, true)} → ` : ''}${orbitSize(view.central, after)}`);
    const burns = z.burns.filter((b) => b.dv >= 0.005);
    return el('div', { className: 'pl-tour-detail' }, f ? pic : null,
      el('div', { innerHTML: lines.map((t) => `<div>${esc(t)}</div>`).join('') + (burns.length ? `<table class="pl-table"><tr><th>Burn</th><th>When</th><th>Δv</th></tr>${burns.map((b) => `<tr><td>${b.index === null ? '' : `#${b.index + 1} `}${BURN[b.kind]}</td><td class="nowrap">${fmtDay(b.t)}</td><td class="nowrap">${fmtDvFine(b.dv)}</td></tr>`).join('')}</table>` : '<div class="hint">No burn for this stop.</div>') }));
  }
}
