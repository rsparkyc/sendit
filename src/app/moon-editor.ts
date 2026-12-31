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
import { el, esc, noteHtml } from './dom';
import { DurationField } from './duration-field';
import { drawer } from './chain-views';
import { flybySvg, motionOf, passFrame, type PassMotion } from './flyby-view';
import { MapRoom } from './map-room';
import { PLOT_KEY, type PlotAxes } from './porkchop-plot';
import { MoonMap } from './moon-map';
import { orbitSize } from './pass-map-view';
import { ask as question } from './ask-dialog';
import { revived, stopName, type KeptTour } from './kept-tour';
import { cutTour, moreTime, OptionList, optionText, plainAsk, refusalText, wishesOf, without } from './moon-hand';
import type { MoonAsk, MoonChoice, MoonFlyAnswer, MoonGoalAsked, MoonNext, MoonNextAnswer, MoonProgress, MoonRefusal, MoonSearchAnswer, MoonStop, MoonTour } from './moon-types';
import { burnNames, burnsOf, finer, firstGoal, firstLongest, goalFault, likelyOf, nameOf, orbitAfter, searchedFor, tourCenters, tourLook, upTo, usefulMoons, type FoundArrival } from './moon-view';
import type { MissionPlan } from './mission-layer';
import { budget } from './nodes';
import { fmtDv, fmtDvFine } from './numfmt';
import { memberOf, type FlybyReport } from './planning-layer';
import type { Progress as OnProgress } from './planner-client';
import { button, FlybyDistance, fold, pane, Progress, Stale } from './planner-widgets';
import { systemView, type SystemView } from './system-view';
import { DAY } from './time';
import { TimeField } from './time-field';
import { fmtDay, plannerDate } from './timefmt';
import { bodyRadius, distanceMode, fromSurface, onDistanceMode } from './units';

const DEG = 180 / Math.PI;
/** Room, px, from which the results are beside the map (as in chain-editor.ts, but they need less here). */
const BESIDE_W = 760;
const BESIDE_H = 380;
/** The last orbit is flown on for this long (moon-job.ts LASTING), and positions are held a little longer, days. */
const AFTER = 365 + 60;

export type MoonJob<T extends string> = Omit<Extract<import('./protocol').ToPlanner, { type: T }>, 'id'>;

export interface MoonHost {
  plan(): MissionPlan;
  missionId(): string;
  /** The flight has begun: what it is flown with stays. */
  begun(): boolean;
  /** Where the plan's flight comes to a body with such moons (`body`: to this one); null: nowhere, or that is over. */
  arrival(body?: string): FoundArrival | null;
  /** What the plan's flight runs into (its ground or its air) and when, s TDB; null: nothing, or that is not known yet. */
  endsEarly(): { t: number; body: string } | null;
  /** When the mission's time is up, s TDB (none: Infinity). */
  deadline(): number;
  /** Jobs in a planner worker of their own, so that no other planning ends a tour being flown; null when canceled. */
  moonJob<T extends 'moon-search' | 'moon-next' | 'moon-fly'>(job: MoonJob<T> & { type: T }, ta: number, tb: number, onProgress: OnProgress): Promise<Extract<import('./protocol').FromPlanner, { type: T }> | null>;
  cancelMoons(): void;
  /** Put a flown tour in the plan, its burns under these names; why not, or null. */
  applyTour(plan: MissionPlan, names: string[], tour: KeptTour): string | null;
  /** The tour whose burns are in the plan. */
  tour(): KeptTour | null;
  /** Work the whole flight out finely (moon-view.ts finer), as one edit. */
  workFinely(): void;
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

/** How the moon of a pass moves, for the close-up. (Which side its orbit is seen from does not depend on the date.) */
function motion(view: SystemView, z: MoonStop): PassMotion | null {
  const state = view.picks.find((p) => p.id === z.body)?.helio;
  return z.pass && state ? { ...motionOf(state, view.system.center.name), v: z.pass.moon } : null;
}

/** Passes picked by hand so far, and those that can come next. */
interface Hand {
  /** Null: not even the first. */
  tour: MoonTour | null;
  options: readonly MoonNext[];
  aimed: number;
  loading: boolean;
  said: string;
  /** Wishes that could not be kept, by the stop they were for. */
  refused: readonly (MoonRefusal & { moon: string })[];
}
/** A tour begun and not in the plan yet, kept in the browser for the flight it is for. */
interface Draft { of: string; body: string; goal: MoonGoalAsked; longest: number; ask: MoonAsk; tour: MoonTour | null; hand: boolean }
const DRAFT = 'sendit.moontour.v1';
/** "1,020 to 1,770", as one unit. */
const span = ([a, b]: readonly [number, number]): string => `${Math.round(Math.max(0, a)).toLocaleString('en-US')} to ${fmtDv(Math.max(0, b))}`;

export class MoonEditor {
  readonly root: HTMLElement;
  private view: SystemView;
  private chain: ChainThere | null = null;
  private from: FoundArrival | null = null;
  private goal!: MoonGoalAsked;
  private longest = 0;
  /** `from`: the passes picked by hand that its tours begin with. */
  private answer: { r: MoonSearchAnswer; settings: string; effort: 1 | 2 | 3; from: MoonTour | null } | null = null;
  private hand: Hand | null = null;
  /** The arrival as the flight has it, once read (for the arrival at `t`). */
  private read: { t: number; ask: MoonAsk } | null = null;
  /** The tour in the plan that is shown, or was last looked at. */
  private kept: KeptTour | null = null;
  private asked = 0;
  private pick = 0;
  private flown: MoonFlyAnswer | null = null;
  /** The tour that was flown, as the search had it. */
  private asFound: MoonTour | null = null;
  private live: MoonProgress | null = null;
  private selected: number | null = null;
  private working: 'find' | 'fly' | null = null;
  private readonly options = new OptionList((i) => this.aim(i, false), (i) => this.pickNext(i));
  private readonly map = new MoonMap((i) => this.select(i, true), { aim: (i) => this.aim(i, true), pick: (i) => this.pickNext(i) }, (on) => {
    this.room.enlarge(on);
    // (Looked at on the enlarged map: its line comes into view now.)
    if (!on && this.selected !== null) this.reveal(this.selected);
  });
  private readonly progress = new Progress(() => this.host.cancelMoons());
  /** The pass looked at or being chosen, live, always in view under the map. */
  private readonly closePic = el('div', { className: 'pl-pass-pic' });
  private readonly closeDraw = drawer(this.closePic);
  private readonly closeText = el('div');
  private readonly close = el('div', { className: 'pl-tour-close', hidden: true }, this.closePic, this.closeText);
  private readonly picker = el('div', { className: 'pl-tour-picker', hidden: true });
  /** After the passes picked there was too little time for the rest. */
  private readonly longerBtn = button('Allow more time', () => {
    const { from = null } = this.answer ?? {};
    const to = this.longer();
    if (to === null || this.working) return;
    this.stretched = from;
    this.longest = to;
    this.time.setValue(this.longest * DAY);
    void this.work('find', async () => { await this.look(1, from); });
  }, 'small');
  /** Passes picked that were already given more time for the rest. */
  private stretched: MoonTour | null = null;
  private readonly refineBtn = button('Work this flight out finely', () => this.host.workFinely());
  private readonly pickerSaid = el('div', { className: 'pl-tour-said', role: 'status' });
  private readonly strip = el('div', { className: 'pl-strip where' });
  /** The map, what scrolls under it, and what was found. */
  private readonly room: MapRoom;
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
  private readonly handBtn = button('Build by hand', () => void this.build(null));
  private readonly backBtn = button('Take back the last pass', () => { const t = this.hand?.tour; if (t) void this.build(cutTour(t, t.stops.length - 2)); });
  private readonly restBtn = button('Find the rest', () => void this.findRest(), 'primary');
  private readonly flyHandBtn = button('Fly these passes', () => void this.fly());
  private readonly changeBtn = button('Change this tour', () => this.change());
  /** Wishes for the pass looked at. */
  private readonly wishDate = new TimeField({ label: 'On', name: 'Date of the pass', precision: 'day', part: 'day', set: (t) => { this.wish({ t }); } });
  private readonly wishLow: FlybyDistance;

  constructor(private readonly host: MoonHost) {
    this.view = systemView(tourCenters()[0]);
    this.time = new DurationField({
      label: 'Longest time', name: 'Longest time from the arrival to the goal', precision: 'day', part: 'day',
      limits: () => [DAY, Math.max(DAY, Math.min(20 * 365.25 * DAY, this.host.deadline() - (this.start()?.t ?? 0)))], most: () => (this.host.deadline() < Infinity ? 'when the mission’s time is up' : 'the longest it can be'),
      set: (t) => { this.longest = t / DAY; this.time.setValue(t); this.render(); if (this.hand && this.read) void this.build(this.hand.tour, this.hand.refused); },
    });
    const at = () => (this.selected !== null && this.stops[this.selected]?.body) || usefulMoons(this.view.system)[0].id;
    this.wishLow = new FlybyDistance(NaN, at, {
      name: 'Lowest', lowest: () => captureFault(at(), { periapsis: -Infinity, apoapsis: 0 }, Infinity)!.limit, lowestIs: () => `the lowest safe altitude at ${nameOf(at())}`,
      set: (altitude) => this.wish({ altitude }),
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
        el('div', { className: 'hint', textContent: 'On the map every orbit about the planet is a point: how close it comes to the planet across, how far out it goes up. All orbits on one of a moon’s lines meet that moon at the same v∞, so a pass moves the ship along such a line, and where two moons’ lines cross it can change from one moon to the other. Point at an orbit to read how fast it meets each moon; the lines for those speeds then show too. The arrow keys do the same, with Shift from dot to dot.' }),
        el('div', { className: 'hint', textContent: `By hand: each large dot on the map is a pass that can come next. Click one, then the next, and have the rest found whenever you like. How high a pass is follows from where the ship goes after it, so it is known once the next one is picked. The map zooms as the plots of a chain do: drag to draw a box, scroll with ${PLOT_KEY} held, or pinch; drag with ${PLOT_KEY} or Shift held to move along. Closer in there are more lines.` }),
        el('div', { className: 'hint', textContent: 'Finding a tour takes up to a minute; it takes the moons where they really are, and the ship on ellipses between them. Flying it takes two to six minutes: every pass is aimed and flown in the full simulation, and where a pass turns out not to lead on, another way or another tour is tried, so the list can change and get shorter. The last orbit is flown on for a year to see that it lasts. No burn goes exactly as planned: small corrections come on top as you fly.' })),
    ], [this.out, this.sum, el('div', { className: 'pl-row' }, this.flyBtn, this.restBtn, this.backBtn, this.flyHandBtn, this.changeBtn, this.findBtn, this.widerBtn, this.handBtn)]);
    this.picker.append(this.pickerSaid, this.options.root);
    const body = this.root.firstElementChild!;
    // Beside the map there is room for all of what was found; in a narrower window it comes after the goal.
    const found = el('div', { className: 'pl-tour-found' }, this.results, this.others, this.picker, this.list);
    const help = body.lastElementChild!;
    const column = el('div', { className: 'pl-tour-column' }, this.strip, this.close, body);
    const main = el('div', { className: 'pl-chain-main' }, column);
    this.results.append(this.numbers, this.longerBtn, this.refineBtn, el('div', { className: 'hint', textContent: 'Radiation near the planet is not modeled.' }));
    this.strip.append(this.map.root);
    this.root.prepend(this.progress.root, head, main);
    help.before(found);
    this.room = new MapRoom({ root: this.root, strip: this.strip, found, beside: main, before: help, least: { w: BESIDE_W, h: BESIDE_H } });
  }

  /** What the wheel zooms: the map. */
  get axes(): PlotAxes {
    return this.map.axes;
  }

  /** The tab is shown again. */
  shown(): void {
    this.room.back();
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
    if (!this.from && !chain && this.host.tour()?.body !== body) return;
    if (other) {
      // (Another planet begins with its goal in view, which is a scroll away from the enlarged map.)
      this.map.smaller();
      this.answer = this.flown = this.live = this.hand = this.read = this.kept = null;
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
      if (this.host.tour()?.body !== body) this.loadDraft();
    }
    this.sync();
    this.render();
  }

  /** The plan or its flight changed. */
  planChanged(plan: MissionPlan): void {
    this.stale.check(plan);
    if (!this.goal || this.working) return;
    const ends = this.kept && this.flown ? this.host.endsEarly() : null;
    const other = ends?.t !== this.ends?.t;
    this.ends = ends;
    if (this.sync() || other) this.render();
    const now = this.host.arrival(this.view.central);
    // (The flight of a changed plan takes a moment: nothing found then says nothing yet.)
    if (now && (!this.chain || Math.abs(now.t - this.chain.t) <= 30 * DAY) && now.t !== this.from?.t) {
      this.from = now;
      this.render();
    }
  }

  private ends: { t: number; body: string } | null = null;

  /** Follow the tour in the plan: put there, opened after a reload, edited, undone. Whether what is shown changed. */
  private sync(): boolean {
    const kept = this.host.tour();
    if (kept === this.kept) return false;
    const was = this.kept;
    this.kept = kept;
    if (kept?.body === this.view.central) {
      if (this.hand) return false; // (Its burns moved while another is being made.)
      this.show(kept);
    } else if (was && this.flown) {
      // (Undone: what is left is the tour as it was found.)
      this.flown = null;
      this.selected = null;
      this.stale.clear();
      delete this.numbers.dataset.html;
      this.out.replaceChildren();
    }
    return true;
  }

  /** The tour in the plan, with its numbers and what it was found as. */
  private show(k: KeptTour): void {
    this.longest = k.longest;
    this.time.setValue(k.longest * DAY);
    this.goal = k.goal;
    this.syncGoal();
    this.from ??= { body: k.body, t: k.ask.t, vInf: size(k.ask.vInf) };
    this.answer = { r: { ok: true, message: '', ask: k.ask, tours: [k.found], alone: k.alone, refused: [] }, settings: this.settings(), effort: 1, from: null };
    this.pick = 0;
    this.asFound = k.found;
    this.flown = { ...k.flown, plan: this.host.plan() };
    this.live = null;
  }

  // -- A tour begun, kept over a reload --------------------------------------------------

  private draftFor(): string {
    const p = this.host.plan();
    return `${this.host.missionId()}|${p.epoch}|${this.view.central}`;
  }

  private saveDraft(): void {
    try {
      const ask = this.hand ? this.read?.ask : this.answer?.r.ask;
      if (!ask || this.flown) return localStorage.removeItem(DRAFT);
      const d: Draft = { of: this.draftFor(), body: this.view.central, goal: this.goal, longest: this.longest, ask, tour: this.hand ? this.hand.tour : this.tour, hand: !!this.hand };
      localStorage.setItem(DRAFT, JSON.stringify(d));
    } catch { /* storage full or blocked: not kept */ }
  }

  private loadDraft(): void {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT) ?? 'null') as Draft | null;
      const s = this.start();
      if (!d || !s || d.of !== this.draftFor() || !d.ask || !(Math.abs(d.ask.t - s.t) < DAY) || (d.tour && (!Array.isArray(d.tour.stops) || !Array.isArray(d.tour.capture?.tour?.legs)))) return;
      if (d.tour) d.tour = revived(d.tour);
      this.longest = d.longest;
      this.time.setValue(d.longest * DAY);
      this.goal = d.goal;
      this.syncGoal();
      if (d.hand) {
        this.read = { t: s.t, ask: d.ask };
        void this.build(d.tour);
      } else if (d.tour) this.answer = { r: { ok: true, message: '', ask: d.ask, tours: [d.tour], alone: null, refused: [] }, settings: this.settings(), effort: 1, from: null };
    } catch { /* not one of ours */ }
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
    // (What is still to spend is for the goal.)
    if (this.hand && this.read) void this.build(this.hand.tour, this.hand.refused);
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

  private readonly bar: OnProgress = (label, done, total) => this.progress.show(label, done, total);

  /** The plan up to the arrival, as finely as the moons need it; null: only a chain. */
  private incoming(t: number): MissionPlan | null {
    return this.from ? finer(upTo(this.host.plan(), t).plan) : null;
  }

  private async look(effort: 1 | 2 | 3, from: MoonTour | null = null): Promise<boolean> {
    const settings = this.settings();
    const known = from && this.read;
    const ask = known ? { ...plainAsk(known.ask, this.goal, this.longest), effort } : this.ask(effort);
    const plan = known ? null : this.incoming(ask.t);
    const r = await this.host.moonJob({ type: 'moon-search', plan, ask, ...(from ? { from: from.capture } : {}) }, ...this.span(plan, ask.t), this.bar);
    if (!r) return false;
    if (from && !r.ok) throw new Error(`${r.message || 'no way on was found'}: take out a pass, allow more time or choose another goal`);
    this.answer = { r, settings, effort, from };
    if (r.ok) this.read = { t: this.start()!.t, ask: plainAsk(r.ask, this.goal, this.longest) };
    this.hand = null;
    this.pick = 0;
    this.flown = this.live = null;
    this.selected = null;
    this.stale.clear();
    delete this.numbers.dataset.html;
    this.saveDraft();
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
      this.out.innerHTML = noteHtml('error', esc(this.sentence((e as Error).message)));
    } finally {
      this.progress.hide();
      this.working = null;
      this.live = null;
      this.render();
      const { then } = this;
      this.then = null;
      then?.();
    }
  }

  private find(wider = false): Promise<void> {
    const { effort = 1, from = null } = this.answer ?? {};
    return this.work('find', async () => { await this.look(wider ? (Math.min(3, effort + 1) as 2 | 3) : 1, wider ? from : null); });
  }

  // -- By hand --------------------------------------------------------------------------

  private findRest(): Promise<void> {
    const from = this.hand?.tour ?? null;
    return this.work('find', async () => { await this.look(1, from); });
  }

  /** The arrival as the flight has it. Reading it, and the ways to begin there, takes some seconds the first time. */
  private async arrival(): Promise<MoonAsk | null> {
    const s = this.start()!;
    if (this.answer?.r.ok && this.current()) this.read = { t: s.t, ask: this.answer.r.ask };
    if (!this.read || Math.abs(this.read.t - s.t) > DAY / 2) {
      this.read = null;
      const ask = this.ask(1);
      const plan = this.incoming(ask.t);
      if (!plan) this.read = { t: s.t, ask };
      else {
        const r = await this.host.moonJob({ type: 'moon-search', plan, ask: { ...ask, stops: [{ moon: usefulMoons(this.view.system)[0].id }], only: true } }, ...this.span(plan, ask.t), this.bar);
        if (!r) return null;
        // (The first moon may be out of reach: the arrival is read all the same.)
        if (!r.ok && !r.refused.length) throw new Error(r.message);
        this.read = { t: s.t, ask: r.ask };
      }
    }
    return plainAsk(this.read!.ask, this.goal, this.longest);
  }

  /** Go on by hand from `tour` (null: from the capture on). */
  private async build(tour: MoonTour | null, refused: Hand['refused'] = []): Promise<void> {
    if (this.working || !this.start()) return;
    const mine = ++this.asked;
    const h: Hand = this.hand = { tour, options: [], aimed: 0, loading: true, said: '', refused };
    this.flown = this.live = null;
    this.selected = null;
    this.stale.clear();
    delete this.numbers.dataset.html;
    delete this.out.dataset.state;
    this.out.replaceChildren();
    this.render();
    try {
      const ask = await this.arrival();
      const r = ask && (await this.host.moonJob({ type: 'moon-next', plan: null, ask, tour: tour?.capture ?? null }, ...this.span(null, ask.t), this.bar));
      if (mine !== this.asked) return;
      if (!r) h.said = 'Canceled.';
      else [h.options, h.said] = [(r as MoonNextAnswer).options, r.ok ? '' : this.sentence(r.message)];
    } catch (e) {
      if (mine !== this.asked) return;
      h.said = this.sentence((e as Error).message);
    }
    this.progress.hide();
    h.loading = false;
    this.saveDraft();
    this.render();
  }

  private pickNext(i: number): void {
    const o = this.hand?.options[i];
    if (o && !this.hand!.loading && !this.working) void this.build(o.tour);
  }

  private aim(i: number, onMap: boolean): void {
    const h = this.hand;
    if (!h || !h.options[i] || (h.aimed === i && this.selected === null)) return;
    h.aimed = i;
    this.selected = null;
    this.room.keep(() => {
      this.options.show(h.options, i, h.loading, !h.tour);
      this.renderClose();
    });
    // (Enlarged, the map scrolls with the list: it would move under the pointer.)
    if (onMap && !this.room.big) this.options.reveal(i);
    this.renderMap();
  }

  /** The tour in the plan, or one found, as passes to change. */
  private change(): void {
    if (this.working) return;
    this.flown = null;
    this.selected = null;
    this.stale.clear();
    delete this.numbers.dataset.html;
    this.out.replaceChildren();
    this.render();
  }

  /** The tour shown, as it was found or picked: what the stops' buttons work on. */
  private get editable(): MoonTour | null {
    return this.flown || this.live ? null : this.hand ? this.hand.tour : this.tour;
  }

  /** Look for a tour of just these passes. */
  private keep(stops: MoonChoice[]): Promise<void> {
    return this.work('find', async () => {
      const ask = await this.arrival();
      if (!ask) return;
      const r = await this.host.moonJob({ type: 'moon-search', plan: null, ask: { ...ask, stops, only: true } }, ...this.span(null, ask.t), this.bar);
      if (!r) return;
      const refused = r.refused.map((q) => ({ ...q, moon: stops[q.stop].moon }));
      if (!r.tours.length) throw new Error(refused.length ? refused.map((q) => refusalText(q, q.moon)).join(' ') : r.message);
      this.then = () => void this.build(r.tours[0], refused);
    });
  }
  private then: (() => void) | null = null;

  private wish(w: Partial<MoonChoice>): void {
    const t = this.editable;
    const k = this.selected;
    if (!t || !k) return;
    const own = wishesOf(t.stops.slice(0, k + 1));
    own[k - 1] = { ...own[k - 1], ...w };
    void this.keep([...own, ...without([t.stops[0], ...t.stops.slice(k)], 1)]);
  }

  private fly(): Promise<void> {
    return this.work('fly', async () => {
      const say = (state: string, html: string) => { this.out.dataset.state = state; this.out.innerHTML = html; };
      /** The tour is one the player has seen, from the arrival as it is flown. */
      const picked = this.hand?.tour ?? null;
      const before = !!this.from && (!!picked || this.current());
      if (!this.from) {
        const { chain } = this;
        if (!(await chain!.fly(this.out))) return;
        this.from = { body: this.view.central, t: chain!.t, vInf: size(chain!.vInf) };
        say('running', noteHtml('hint', 'The chain is in the plan. Looking for tours from its arrival as flown…'));
      }
      const given = this.host.plan();
      if (this.host.begun() && finer(given) !== given) {
        return say('failed', noteHtml('error', 'This flight has begun, and passes of moons need it worked out more finely from the launch on. Rewind it to its start, then fly the tour.'));
      }
      if (!picked && !this.current() && !(await this.look(this.answer?.effort ?? 1))) {
        return say('failed', this.answer?.r.message ? noteHtml('error', esc(this.sentence(this.answer.r.message))) : '');
      }
      const base = picked && await this.arrival();
      if (picked && !base) return;
      const r = picked ? { ask: { ...base!, only: true }, tours: [picked], alone: null } : this.answer!.r;
      const start = this.host.plan();
      if (this.from && finer(start) !== start) {
        const moved = this.movedText(r.ask);
        if (!(await question({ title: 'Work the whole flight out more finely?', action: 'Work it out finely and fly', text: `Passes of moons need this flight worked out more finely than it is, from the launch on. ${moved} Burns before it stay as they are, passes on the way may move. Undo takes it back.` }))) return say('canceled', noteHtml('hint', 'Not flown: the plan is as it was.'));
        if (this.host.plan() !== start) return say('failed', noteHtml('error', 'The plan changed meanwhile: look at the tour again, then fly it.'));
      }
      // (Found just now, from the arrival as flown: not what the player saw when they asked. One the ship cannot do is not begun.)
      const takes = likelyOf(r.tours[this.pick])[0];
      const aboard = budget(upTo(start, r.ask.t).plan).remaining;
      if (!before && takes > aboard) {
        return say('partial', noteHtml('error', `The chain is in the plan, the tour is not: from its arrival as flown the best tour found takes ${fmtDv(takes)} at the least, and the ship arrives with ${fmtDv(aboard)}. Look wider, allow more time, or ask for a larger orbit.`));
      }
      if (before && !picked && takes > aboard && !(await question({ title: 'Fly a tour this ship cannot finish?', action: 'Fly it anyway', text: `It should take ${fmtDv(takes)} at the least, and the ship arrives with ${fmtDv(aboard)}. Flying it takes some minutes and will most likely end in an orbit short of the goal. More time, a larger orbit or more propellant can help.` }))) {
        return say('canceled', noteHtml('hint', 'Not flown: the plan is as it was.'));
      }
      const { plan: rest, removed } = upTo(start, r.ask.t);
      const plan = finer(rest);
      // (The one chosen, and those to go on to when it cannot be flown.)
      const tours = [r.tours[this.pick], ...r.tours.filter((_, i) => i !== this.pick)];
      say('running', noteHtml('hint', 'Flying the tour, pass by pass: mostly one to six minutes, at times ten. The map and the clock can be used meanwhile; the plan gets it all at the end.'));
      /** One that got there, but took so much that another is flown to compare: kept if the player stops here. */
      let there: MoonFlyAnswer | null = null;
      const f = await this.host.moonJob({ type: 'moon-fly', plan, missionId: this.host.missionId(), ask: r.ask, capture: tours[0].capture, others: tours.slice(1).map((t) => t.capture) }, ...this.span(plan, r.ask.t), (label, done, total, moons) => {
        this.bar(label, done, total);
        if (!moons) return;
        if (moons.finished) {
          there = moons.finished;
          say('running', noteHtml('note', `A tour got there for ${fmtDv(there.totals.all)} in ${days(there.days)}, much more than it should take, so it is being flown again, begun a little differently. The cheapest goes in the plan; Cancel takes this one.`));
        }
        this.live = moons;
        this.render();
      }) ?? there as MoonFlyAnswer | null;
      if (!f) return say('canceled', noteHtml('hint', 'Canceled: the plan is as it was.'));
      this.flown = f;
      this.asFound = tours[f.tour] ?? tours[0];
      if (picked) {
        this.answer = { r: { ok: true, message: '', refused: [], ...r }, settings: this.settings(), effort: 1, from: null };
        this.pick = 0;
        this.hand = null;
      }
      this.selected = null;
      const put = (anyway = false) => {
        if (!anyway && this.host.plan() !== start) {
          say('failed', noteHtml('error', 'The tour is flown, but the plan changed meanwhile. Putting the tour in it takes the plan back to how it was, with the tour added.'));
          return this.out.append(button('Put the tour in', () => put(true)));
        }
        const { plan: _p, ...rest } = f;
        void _p;
        const kept: KeptTour = { body: this.view.central, goal: this.goal, longest: this.longest, ask: r.ask, alone: r.alone, found: this.asFound!, flown: rest };
        this.kept = kept;
        const why = this.host.applyTour(f.plan, burnNames(f.stops, this.host.nodeNames().slice(0, plan.burns.length), f.plan.burns.length), kept);
        if (why) return say('failed', noteHtml('error', `Not put in the plan: it would not be valid (${esc(why)}).`));
        // (Its numbers are for the plan as it is now.)
        this.kept = this.host.tour();
        this.saveDraft();
        this.render();
        this.stale.of(this.host.plan());
        say(f.ok ? 'done' : 'partial', noteHtml(f.ok ? 'note' : 'error', `In the plan: ${f.plan.burns.length - plan.burns.length} burns${removed ? `, in place of ${removed} that were there` : ''}, each named after the stop it is for.${finer(start) !== start ? ' The whole flight is worked out finely now.' : ''}${f.ok && f.message ? ` ${esc(this.sentence(f.message))}` : ''}`));
      };
      if (f.ok) return put();
      const tried = f.failed.length + 1;
      say('failed', noteHtml('error', `${esc(this.sentence(f.message))}${tried > 1 ? ` ${tried} of the tours found were tried; this one got nearest.` : ''} The plan is as it was.`));
      if (f.plan.burns.length > plan.burns.length) this.out.append(button(f.reached === 'orbit' && f.hits === null ? 'Put it in the plan: it ends in orbit' : 'Put what worked in the plan', () => put()));
    });
  }

  private readonly sentence = (s: string): string => (s ? `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}` : '');

  /** How the arrival moves once the flight is worked out finely; '' when it is so already, or that is not known yet. */
  private movedText(ask: MoonAsk): string {
    if (!this.from) return '';
    const dt = ask.t - this.from.t;
    const a = Math.abs(dt);
    const dv = size(ask.vInf) - this.from.vInf;
    return a < 60 && Math.abs(dv) < 1 ? 'Its arrival does not move.' : `Its arrival moves to ${plannerDate(ask.t, false)}, ${a < 3600 ? `${Math.max(1, Math.round(a / 60))} min` : a < DAY ? `${(a / 3600).toFixed(1)} h` : days(a / DAY)} ${dt < 0 ? 'earlier' : 'later'}, at v∞ ${(size(ask.vInf) / 1e3).toFixed(2)} km/s.`;
  }

  // -- What is shown ------------------------------------------------------------------

  private get tour(): MoonTour | null {
    return this.answer?.r.tours[this.pick] ?? null;
  }

  private get stops(): readonly MoonStop[] {
    return this.live?.stops ?? (this.hand ? this.hand.tour?.stops : this.flown?.stops ?? this.tour?.stops) ?? [];
  }

  private select(i: number | null, scroll = false): void {
    this.selected = i === this.selected && !scroll ? null : i;
    this.render();
    if (scroll && i !== null) this.reveal(i);
  }

  private reveal(i: number): void {
    // (Not from the enlarged map, which would scroll away: see aim.)
    if (!this.room.big) this.list.querySelector(`[data-stop="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  private render(): void {
    if (this.goal) this.room.keep(() => this.redraw());
  }

  private redraw(): void {
    const s = this.start();
    const { view, stops } = this;
    this.title.textContent = `${nameOf(view.central)} by its moons`;
    this.arrives.textContent = s ? `Arrives ${fmtDay(s.t)} at v∞ ${(s.vInf / 1e3).toFixed(2)} km/s, ${this.from ? 'as your plan flies' : 'by the chain’s dates (not flown yet)'}` : 'Nothing arrives there';
    const selected = this.selected !== null && this.selected < stops.length ? this.selected : null;
    this.renderMap();
    const current = this.current();
    const busy = this.working !== null;
    const { hand, flown } = this;
    const loading = !!hand?.loading;
    this.findBtn.disabled = busy || loading || !s;
    this.findBtn.textContent = flown ? 'Find another tour' : hand ? 'Start over with a tour found' : this.answer && !current ? 'Find a tour again' : 'Find a tour';
    this.findBtn.hidden = !!hand?.tour;
    this.handBtn.disabled = busy || loading || !s;
    this.handBtn.hidden = !!hand && !hand.tour;
    this.handBtn.textContent = hand ? 'Start over' : 'Build by hand';
    this.restBtn.hidden = this.backBtn.hidden = this.flyHandBtn.hidden = !hand?.tour;
    this.restBtn.disabled = this.backBtn.disabled = busy || loading;
    this.flyHandBtn.disabled = busy || loading || !this.from;
    this.flyHandBtn.title = this.from ? 'Put burns for these passes in the plan and stop after the last (some minutes)' : 'Fly the chain first: find the rest, then “Fly the chain and a tour”';
    this.changeBtn.hidden = !flown;
    this.changeBtn.disabled = busy;
    this.flyBtn.hidden = !!hand || !!flown;
    this.widerBtn.hidden = !!flown || !!hand || !this.answer || !current || this.answer.effort === 3;
    this.widerBtn.disabled = busy;
    this.flyBtn.disabled = busy || !s || !this.tour || !current;
    this.flyBtn.textContent = this.from ? 'Fly this tour' : 'Fly the chain and a tour';
    this.flyBtn.title = this.from ? 'Fly this tour: put its burns in the plan (mostly one to six minutes)' : 'Fly the chain into the plan, look for tours again from its arrival as flown, and fly the best one (some minutes)';
    for (const f of [this.goalSel, this.periSel]) f.disabled = busy;
    for (const f of [this.time.root, this.apo.root, this.peri.root]) f.inert = busy;
    this.renderNumbers(current);
    this.renderPicker();
    this.renderClose();
    this.renderOthers();
    this.renderStops(selected);
  }

  private renderMap(): void {
    const { hand, stops } = this;
    const selected = this.selected !== null && this.selected < stops.length ? this.selected : null;
    const next = hand && !this.live && !hand.loading ? hand.options : undefined;
    this.map.update(this.view, { stops, selected, goal: this.goal, next, aimed: next && selected === null ? hand!.aimed : null, say: this.unseen(), wait: hand?.loading && !this.live ? this.nextText(hand) : '' });
  }

  /** Whether a pass can come next that is no dead end. */
  private readonly leadsOn = (h: Hand): boolean => h.options.some((o) => !o.deadEnd);

  /** What there is to do next, or why there is nothing. */
  private nextText(h: Hand): string {
    const last = h.tour?.stops.at(-1);
    const over = !!last && !h.loading && !this.leadsOn(h);
    return over && h.options.length ? `After ${nameOf(last.body)} there are only dead ends: take back the last pass and choose another, or stop here.` : over && h.said && h.said !== 'Canceled.' ? `${h.said} Take back the last pass and choose another, or stop here.` : h.loading ? (h.tour ? 'Looking for the passes that can come next…' : 'Working out the ways to begin: some seconds…') : h.said || (last ? `After ${nameOf(last.body)}: click where to go next, here or on the map.` : 'Click the first moon to pass after the capture, here or on the map.');
  }

  /** What the list says that neither the map nor the footer does: why there is nothing to click, or why no tour was found. */
  private unseen(): string {
    const { hand: h, answer } = this;
    if (this.live || this.working) return '';
    if (h) return h.loading || !this.leadsOn(h) ? this.nextText(h) : '';
    return answer && !answer.r.ok ? this.sentence(answer.r.message) : '';
  }

  private renderPicker(): void {
    const h = this.live ? null : this.hand;
    this.picker.hidden = !h;
    if (!h) return;
    const refused = h.refused.map((q) => noteHtml('warn', `${q.stop + 1}. ${esc(refusalText(q, q.moon))}`)).join('');
    this.pickerSaid.innerHTML = `${refused}<div>${esc(this.nextText(h))}</div>`;
    this.options.root.hidden = !h.options.length;
    this.options.show(h.options, this.selected === null ? h.aimed : -1, h.loading || this.working !== null, !h.tour);
  }

  /** The picture under the map: of the stop looked at; else of the pass before the one pointed at, as that one would have it. */
  private renderClose(): void {
    const { view, stops } = this;
    const z = this.selected === null ? undefined : stops[this.selected];
    const o = z || this.live ? undefined : this.hand?.options[this.hand.aimed];
    const shown = z ?? o?.tour.stops.at(-2);
    this.close.hidden = !z && !o;
    if (this.close.hidden) return;
    const m = shown && memberOf(view.system, shown.body);
    const f = m && report(shown, m.minRadius);
    this.closePic.hidden = !f;
    if (f) this.closeDraw(flybySvg(f, m.gm, shown.body, nameOf(shown.body), motion(view, shown)));
    const at = (q: { periapsis: number; apoapsis: number }) => orbitSize(tourLook(view.central), { rp: q.periapsis + bodyRadius(view.central), ra: q.apoapsis + bodyRadius(view.central) });
    const lines = z ? this.about1(z, this.selected!) : optionText(o!, at);
    const html = lines.map((t, i) => `<div${i ? '' : ' class="pl-where-first"'}>${esc(t)}</div>`).join('');
    if (this.closeText.innerHTML !== html) this.closeText.innerHTML = html;
  }

  /** The time to allow when the one asked for is too short, days: as the search says, or by what the passes picked take; null: it is not that. */
  private longer(): number | null {
    const { r, from } = this.answer ?? {};
    const more = Math.max(r?.longer ? Math.ceil(r.longer.days / 50) * 50 : 0, from && from !== this.stretched ? moreTime(this.longest, from.days) : 0);
    return more > this.longest ? more : null;
  }

  private showLonger(on: boolean): void {
    const to = on && !this.working ? this.longer() : null;
    this.longerBtn.hidden = to === null;
    if (to !== null) this.longerBtn.textContent = `Allow ${days(to)} and find ${this.answer?.from ? 'the rest' : 'a tour'} again`;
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
    const { flown, tour, hand } = this;
    const fine = !flown && plan && finer(this.host.plan()) !== this.host.plan();
    // (Said before anything is changed: what working the flight out finely does to it.)
    const moved = !fine ? '' : r?.ok || this.read ? noteHtml('note', `For moons this flight has to be worked out more finely, from the launch on. ${this.movedText(this.read?.ask ?? r!.ask)} That is done when a tour is flown, and asked first.`)
      : noteHtml('note', `For moons this flight has to be worked out more finely, from the launch on, which can move where it arrives.${r ? ' Worked out so, it does not get there as it is.' : ''}`);
    this.refineBtn.hidden = !(fine && r && !r.ok && !this.read);
    this.showLonger(false);
    if (hand) {
      const { tour: t } = hand;
      const aboard = has === null ? '' : `, of the ${fmtDv(has)} the ship arrives with`;
      say(moved + (t ? `<div>${passesOf(t.stops)} picked, up to ${fmtDay(t.stops.at(-1)!.t)}.</div>` : ''));
      this.numbers.hidden = !this.numbers.innerHTML;
      this.sum.innerHTML = this.working === 'find' ? 'Looking for the rest: up to a minute…' : t ? `<b>${fmtDv(t.dv)}</b> in ${days(t.days)} for ${passesOf(t.stops)}${aboard}, with ${days(Math.max(0, this.longest - t.days))} of the longest time to go` : `By hand: no pass yet${aboard}`;
      return;
    }
    this.numbers.hidden = false;
    if (!tour || !r) {
      this.showLonger(!!r?.longer);
      const why = r?.message ?? '';
      const without = r?.alone ? ` With burns alone the same takes ${fmtDv(r.alone.dv)} ${r.alone.days < 0.5 ? 'at once' : `in ${days(r.alone.days)}`}.` : '';
      say(moved + (why ? noteHtml('error', `${esc(this.sentence(why))}${without}${r?.longer ? '' : ' Allow more time, or choose another orbit.'}`) : noteHtml('hint', `Choose a goal, then Find a tour: how to get there with the least fuel by flying past ${esc(usefulMoons(this.view.system).map((m) => m.name).join(', '))}.${has === null ? '' : ` The ship arrives with ${fmtDv(has)}.`}`)));
      this.sum.textContent = this.working === 'find' ? 'Looking for tours: up to a minute…' : 'No tour yet';
      return;
    }
    const searched = searchedFor((flown && this.asFound) || tour);
    const likely = likelyOf(tour);
    const { alone } = r;
    const [dv, time] = flown ? [flown.totals.all, flown.days] : [likely[0], tour.days];
    const left = flown ? flown.totals.left : has === null ? null : has - dv;
    const t = flown?.totals;
    const later = tour.stops.slice(1).flatMap((z) => z.burns);
    const into = (goal: boolean) => later.reduce((q, b) => q + ((b.kind === 'goal') === goal ? b.dv : 0), 0);
    const parts = t ? [['Aim before the planet', t.aim], ['Capture', t.capture], ['Planned between passes', t.planned], ['Corrections', t.corrections], ['Into the last orbit', t.goal]] as const
      : [['Capture', burnsOf(tour.stops[0])], ['Planned between passes', into(false)], ['Corrections, about', tour.corrections], ['Lost in a long capture burn', tour.losses ?? 0], ['Into the last orbit', into(true)]] as const;
    /** So little that the first burn that does not go as planned uses it up. */
    const scarce = left !== null && (flown ? left < Math.max(20, 0.05 * dv) : has! < likely[1]);
    /** Flown, and not at the goal: its numbers are for a part of the way, so they are not set beside the whole of it. */
    const short = !!flown && !flown.ok;
    /** Flown as picked by hand, and there is more to do. */
    const open = !!flown && flown.ok && !!r.ask.only && !flown.totals.goal && this.goal.kind !== 'capture';
    /** What is flown ends in the ground or the air. */
    const falls = flown && (flown.hits ?? (this.kept ? this.ends?.body : null)) || null;
    const picked = this.answer?.from;
    const tight = !flown && !!picked && left !== null && left < 0 && picked.days > 0.15 * this.longest;
    this.showLonger(!flown && (tight || !!r.longer));
    let html = `<table class="pl-table pl-tour-sums"><tr><th></th><th>Burns</th><th>Time</th></tr>${row(short ? 'Flown before it stopped' : flown ? 'With its moons, as flown' : 'Flying it should take', flown ? fmtDv(dv) : span(likely), days(time), 'main')}${flown ? '' : row('As searched for', fmtDv(searched), '')}`;
    html += parts.filter(([, v]) => v >= 0.05).map(([what, v]) => row(`<span class="pl-tour-part">${what}</span>`, fmtDv(v), '')).join('');
    if (flown) html += row('As searched for', fmtDv(searched), days((this.asFound ?? tour).days));
    html += alone ? row('Burns alone', fmtDv(alone.dv), alone.days < 0.5 ? 'at once' : days(alone.days)) : row('Burns alone', '—', 'not in that time');
    if (has !== null) html += row('The ship arrives with', fmtDv(has), '') + row(left! < 0 ? 'Short by' : short ? 'Left there' : flown ? 'Left at the end' : 'Would be left', flown || left! < 0 ? fmtDv(Math.abs(left!)) : span([has - likely[1], has - likely[0]]), '', left! < 0 ? 'main bad' : scarce ? 'main warnc' : 'main');
    html += '</table>';
    if (has !== null && left! < 0) html += noteHtml('error', `The ship has ${fmtDv(has)} and this takes ${fmtDv(dv)}: ${fmtDv(-left!)} short. ${tight ? `The passes picked take ${days(picked!.days)} of the ${days(this.longest)} allowed, and ${picked === this.stretched ? 'more time did not help: open the last pass picked in the list and choose it again.' : 'the rest needs more than that leaves.'}` : 'Allow more time, ask for a larger orbit, or bring more propellant.'}`);
    else if (scarce && !flown) html += noteHtml('warn', `It may not be enough: the ship has ${fmtDv(has!)}, and flying this has taken up to ${fmtDv(likely[1])}. Allow more time, ask for a larger orbit, or bring more propellant.`);
    else if (scarce && !short) html += noteHtml('warn', `${left! < 1 ? 'Nothing is left' : `Only ${fmtDv(left!)} is left`} for the corrections that burns need in flight: allow more time, ask for a larger orbit, or bring more propellant.`);
    if (falls && !short) html += noteHtml('error', `Left as it is, the ship runs into ${esc(nameOf(falls))}${this.ends ? ` on ${fmtDay(this.ends.t)}` : ''}. ${open ? 'More passes, or a burn at the highest point, can raise its lowest point: Change this tour, then go on.' : 'Change this tour, or raise its lowest point with a burn at the highest.'}`);
    else if (open) html += noteHtml('note', 'These passes are flown; the goal is not reached yet. Change this tour to go on from the last.');
    if (has === null) html += noteHtml('hint', 'What the ship has left is known once the chain is flown.');
    if (flown) {
      const { orbit, lasts, instead } = flown;
      const about = this.about;
      const alt = (o: { periapsis: number; apoapsis: number }) => `${fromSurface(o.periapsis, about).replace(/ km.*$/, '')} × ${fromSurface(o.apoapsis, about)}`;
      if (orbit) html += `<div>${short ? 'It is then in' : 'Ends in'} ${alt(orbit)} about ${esc(nameOf(about))}.${instead ? ` You asked for ${alt(instead)}: an orbit that size would not last there, so the largest that does was taken.` : ''}</div>`;
      if (flown.crosses.length) html += noteHtml('note', `It comes near the orbit${flown.crosses.length > 1 ? 's' : ''} of ${esc(flown.crosses.map(nameOf).join(' and '))}: over years a close pass there can change it.`);
      const other = (this.asFound ?? tour).stops.filter((z) => z.kind === 'pass').some((z, k) => flown.stops[k + 1]?.body !== z.body);
      if (flown.tour && !short) html += noteHtml('note', 'The tour chosen could not be flown to its end: this is another of those found.');
      if (other && !short) html += noteHtml('note', `${flown.tour ? 'It too' : 'The tour found'} could not be flown quite as it was: some passes are others.`);
      if (lasts && !falls) html += `<div class="${lasts.ok ? '' : 'bad'}">${lasts.ok ? `It lasts: flown on for ${days(lasts.days)}, it stays between ${fromSurface(lasts.lowest, about)} and ${fromSurface(lasts.highest, about)}.` : `It does not last: ${days(lasts.days)}${flown.hits ? `, then the ship runs into ${esc(nameOf(flown.hits))}` : ''}.`}</div>`;
    }
    if (!flown && alone && alone.dv <= dv) html += noteHtml('warn', 'This saves nothing: burns alone get there with less. Look wider, or allow more time.');
    if (!current && !flown) html += noteHtml('warn', 'For the goal or the time as they were: find a tour again.', 'pl-stale');
    if (!flown) html += noteHtml('hint', 'Flying takes more than the search says: every pass is aimed in the full simulation. The range is what other flights took, and one can cost more.') + moved;
    if (!flown && r.message) html += noteHtml('note', esc(this.sentence(r.message)));
    say(html);
    const saves = alone ? alone.dv - (flown ? dv : likely[1]) : 0;
    if (short) {
      this.sum.innerHTML = `<b class="bad">${falls ? `It ends up running into ${esc(nameOf(falls))}` : flown.reached === 'orbit' ? 'In orbit, but not the one asked for' : 'The goal was not reached'}</b>: ${fmtDv(dv)} in ${days(time)}, ${passesOf(flown.stops)} flown`;
      return;
    }
    this.sum.innerHTML = this.working === 'find' ? 'Looking for tours: up to a minute…' : `<b>${flown ? fmtDv(dv) : span(likely)}</b>${flown ? ` flown (${fmtDv(searched)} as searched for)` : ''} in ${days(time)}${falls ? `, <b class="bad">but it runs into ${esc(nameOf(falls))}</b>` : open ? ', <b>not at the goal yet</b>' : ''}${left === null ? '' : left < 0 ? `, <b class="bad">${fmtDv(-left)} short</b>` : `, <b class="${scarce ? 'warnc' : ''}">${flown ? fmtDv(left) : span([has! - likely[1], has! - likely[0]])} left</b>`}${alone && saves > 0 ? `, ${flown ? '' : 'at least '}${fmtDv(saves)} less than with burns alone` : ''}`;
  }

  private renderOthers(): void {
    const tours = this.answer?.r.tours ?? [];
    // (Of a flight that stopped short, the others found are what to try next.)
    const at = this.start();
    const has = this.from && at ? budget(upTo(this.host.plan(), at.t).plan).remaining : null;
    const over = this.flown && (this.flown.ok || this.host.tour()?.body === this.view.central);
    this.others.hidden = tours.length < 2 || !!over || !!this.live || !!this.hand;
    this.others.replaceChildren(...(this.others.hidden ? [] : tours.map((t, i) => {
      const b = el('button', { type: 'button', className: 'pl-op', disabled: this.working !== null, innerHTML: `<b>${span(likelyOf(t))}</b> <span>${days(t.days)}</span> <span>${passesOf(t.stops)}</span>${has !== null && has < likelyOf(t)[1] ? ` <span class="${has < likelyOf(t)[0] ? 'bad' : 'warnc'}">${has < likelyOf(t)[0] ? 'too much' : 'may be too much'}</span>` : ''}` });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(i === this.pick));
      b.onclick = () => { this.pick = i; if (this.flown) this.change(); this.selected = null; this.saveDraft(); this.render(); };
      return b;
    })));
  }

  private renderStops(selected: number | null): void {
    const { stops, view } = this;
    this.list.hidden = !stops.length;
    if (!stops.length) return this.list.replaceChildren();
    const radius = distanceMode() === 'radius';
    const unit = orbitSize(tourLook(view.central), { rp: 1, ra: 1 }).replace(/^\S+ × \S+ /, '');
    const head = el('div', { className: 'pl-tour-row head', innerHTML: `<span></span><span>Stop</span><span>Date</span><span>${radius ? 'Radius' : 'Altitude'}, km</span><span title="Closest and farthest from the center of ${esc(nameOf(view.central))}">Orbit after, ${esc(unit)}</span><span>Burns, m/s</span>` });
    this.list.replaceChildren(head, ...stops.map((z, i) => {
      const o = orbitAfter(view.central, z);
      const alt = z.altitude + (radius ? bodyRadius(z.body) : 0);
      const dv = burnsOf(z);
      const name = stopName(view.central, z, i).replace(/^\d+\. /, '');
      const b = el('button', { type: 'button', className: 'pl-tour-row', title: `${plannerDate(z.t)}, ${days((z.t - stops[0].t) / DAY)} after the arrival`, dataset: { stop: String(i), kind: z.kind },
        innerHTML: `<span>${z.kind === 'pass' ? i : ''}</span><span>${esc(name)}</span><span>${fmtDay(z.t)}</span><span>${Number.isFinite(alt) ? Math.round(alt / 1e3).toLocaleString('en-US') : '—'}</span><span>${o ? orbitSize(tourLook(view.central), o, true) : '—'}</span><span>${dv >= 0.05 ? dv.toFixed(1) : '·'}</span>` });
      b.setAttribute('aria-expanded', String(i === selected));
      b.onclick = () => this.select(i);
      return el('div', { role: 'listitem', className: 'pl-tour-stop' }, b, i === selected ? this.detail(z, i) : null);
    }));
  }

  /** What the stop looked at does, in lines beside its picture. */
  private about1(z: MoonStop, i: number): string[] {
    const { view, stops } = this;
    const lines: string[] = [`${plannerDate(z.t, false)}, ${days((z.t - stops[0].t) / DAY)} after the arrival`];
    if (z.vInf !== null) lines.push(`v∞ ${(z.vInf / 1e3).toFixed(2)} km/s${z.pass ? `, turned ${(z.pass.turn * DEG).toFixed(1)}°` : ''}`);
    if (z.pass) lines.push(z.pass.side === 'ahead' ? 'Passes ahead of the moon: takes speed off the ship' : 'Passes behind the moon: adds speed to the ship');
    const by = z.pass && motion(view, z);
    const frame = by && passFrame(z.pass!.before, z.pass!.after, by);
    if (frame) lines.push(`Angle between the picture and the moon’s motion: ${(frame.tilt * DEG).toFixed(1)}°`);
    const before = orbitAfter(view.central, stops[i - 1]);
    const after = orbitAfter(view.central, z);
    if (after) lines.push(`Orbit ${before ? `${orbitSize(tourLook(view.central), before, true)} → ` : ''}${orbitSize(tourLook(view.central), after)}`);
    else if (z.kind === 'pass' && !z.pass) lines.push('How it is left follows from where the ship goes next');
    return lines;
  }

  /** Under the stop looked at in the list: its burns, and what can be done about it. (Its picture is under the map, in view.) */
  private detail(z: MoonStop, i: number): HTMLElement {
    const burns = z.burns.filter((b) => b.dv >= 0.005);
    const t = this.editable;
    const acts: HTMLElement[] = [];
    if (t && i > 0 && !this.working) {
      const small = (text: string, title: string, f: () => void) => { const b = button(text, f, 'small'); b.title = title; return b; };
      const later = i < t.stops.length - 1;
      acts.push(small('Choose again', `Pick another pass here${later ? '; the ones after it go' : ''}`, () => void this.build(cutTour(t, i - 1))));
      if (later) acts.push(small('Go on by hand', 'Keep the tour up to this pass and pick the next yourself', () => void this.build(cutTour(t, i))));
      acts.push(small('Remove', later ? 'Take this pass out; the ones after it stay where they can still be reached' : 'Take this pass out', () => { if (later) void this.keep(without(t.stops, i)); else void this.build(cutTour(t, i - 1)); }));
    }
    const wishes = acts.length && this.hand && z.kind === 'pass' ? el('div', { className: 'pl-tour-wishes' }, this.wishDate.root, this.wishLow.root) : null;
    if (wishes) {
      this.wishDate.setValue(z.t);
      this.wishLow.show(Number.isFinite(z.altitude) ? z.altitude : captureFault(z.body, { periapsis: -Infinity, apoapsis: 0 }, Infinity)!.limit);
    }
    return el('div', { className: 'pl-tour-detail' }, acts.length ? el('div', { className: 'pl-row' }, ...acts) : null, wishes,
      el('div', { innerHTML: (burns.length ? `<table class="pl-table"><tr><th>Burn</th><th>When</th><th>Δv</th></tr>${burns.map((b) => `<tr><td>${b.index === null ? '' : `#${b.index + 1} `}${BURN[b.kind]}</td><td class="nowrap">${fmtDay(b.t)}</td><td class="nowrap">${fmtDvFine(b.dv)}</td></tr>`).join('')}</table>` : noteHtml('hint', 'No burn for this stop.')) }));
  }
}
