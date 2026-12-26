/**
 * The planner's Flyby chain tab: build a body sequence from chips (no typing)
 * and tune its dates on one porkchop plot per leg (departure date across,
 * flight time up; porkchop-plot.ts). Stops are
 * reordered by dragging their cards (stop-drag.ts).
 * A flyby date is one leg's arrival and the next one's departure, so the plots
 * are coupled; the rules are planning/chain-grid.ts's (a resonant return has a
 * fixed flight time, so it gets a panel of its own controls and no plot).
 * Each leg can go the short or long way round, make complete revolutions, or
 * be a resonant return to the same body (resonance ratio and crank angle).
 *
 * Two evaluations run on every change:
 *  - the plots, on the page from the ephemeris chunks it holds, a few
 *    milliseconds per frame (a leg once solved is remembered, so a drag mostly
 *    reuses them);
 *  - the chain itself in the planner worker, coalesced so only one job runs at
 *    a time and the latest settings win: the drawing (top-down sketch, one
 *    close-up per flyby), the tables and "Use this chain" come from it.
 *
 * The budget is a single total (departure + flyby periapsis burns + arrival):
 * the chain's Δv is one sum, and a total trades naturally between burns. The
 * plots outline the dates within it, and "Snap to budget" moves to the nearest.
 */
import { cellAt, CHAIN_SPAN, chainFloor, chainPicture, cheapestInView, LEG_SPAN, NX, plotWindow, slideWindow, windowFor, windowView, type ColorMode, type PlotStyle, type Zoom } from './chain-plot';
import { PLOT_HELP, PLOT_KEY, PorkchopPlot, type Landing, type PlotDot, type Preview } from './porkchop-plot';
import { freeLine, snapToFree } from './free-flyby';
import { snapStep, type PlotLimits, type PlotPoint, type PlotView } from './plot-zoom';
import type { PlotPicture } from './porkchop-view';
import { el, esc } from './dom';
import { chainSvg, flybySvg, legReference, MIN_TOF_DAYS, nextDate, semiMajorAxis, tofRange, verdict, VERDICT_COLOR, VERDICT_TEXT, type PickBody } from './flyby-view';
import { assetChunkRange, BODIES, BODY_DATA, type Ephemeris } from './physics';
import { ChainSolver, dayTime, dropBadResonances, GridJob, lineFlyby, moveStop, nearestWithinBudget, resonantAllowed, resonantFlags, retime, setDeparture, setFlightTime, stretchedLeg, timeDay, type ChainResult, type ChainSpec, type GridWindow, type LegGrid, type LegSpec, type LegType, type Resonance, type ReturnTimes } from './planning-layer';
import type { FromPlanner } from './protocol';
import { stopDrag } from './stop-drag';
import { DurationField } from './duration-field';
import { DAY } from './time';
import { TimeField } from './time-field';
import { DAY_SLACK, dayAt, dayStart, fmtDay } from './timefmt';
import { fromCenter, fromSurface } from './units';
import { fold, foldNote, pane, Stale, type ChainSide } from './planner-widgets';
import type { MissionPlan } from './mission-layer';

const DEG = 180 / Math.PI;
type ChainMsg = Extract<FromPlanner, { type: 'chain' }>;

interface Host {
  /** A planner job is running (starting another would cancel it). */
  plannerBusy(): boolean;
  /** Build and keep the ephemeris over [ta, tb] until released. */
  requireEphemeris(ta: number, tb: number, onProgress: (missing: number, total: number) => void): { ready: Promise<void>; release: () => void };
  runChain(job: { seq: string[]; times: number[]; windowDays: number | null; legs: LegSpec[]; tofWindows?: [number, number][] }, span: number, quiet: boolean): Promise<ChainMsg | null>;
  plan(): MissionPlan;
  setChainSides(sides: ChainSide[]): void;
  useChain(chain: { seq: string[]; times: number[]; result: ChainResult; sides: number[] }, out: HTMLElement): Promise<void>;
}

const SUN = BODIES.find((b) => b.id === 'sun')!;
/** Bodies that orbit the sun directly (no moons: the chain's legs are heliocentric). */
const PICKABLE: PickBody[] = BODIES.filter((b) => b.id !== 'sun' && (b.parentId === null || b.parentId === 'sun') && b.id !== 'moon').map((b) => ({
  id: b.id,
  name: b.name,
  helio: b.state0.map((x, k) => x - SUN.state0[k]),
}));
const nameOf = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;
const muOf = (id: string) => BODIES.find((b) => b.id === id)?.gm ?? 0;
const pick = (id: string) => PICKABLE.find((b) => b.id === id) ?? PICKABLE[0];
/** Resonance choices for a same-body leg: m body periods to n spacecraft revolutions, or a half-period return. */
const RATIOS = ['1:1', '2:1', '3:1', '3:2', '4:3', '1:2', '2:3', 'half'] as const;
const resonanceOf = (v: string): Resonance => (v === 'half' ? 'half' : { m: Number(v.split(':')[0]), n: Number(v.split(':')[1]) });
const ratioOf = (r: Resonance): string => (r === 'half' ? 'half' : `${r.m}:${r.n}`);
const MAX_REVS = 5;
const MIN_TOF = MIN_TOF_DAYS * DAY;
/** Time the plots may take in one frame, ms; what is left continues in the next. */
const FRAME_MS = 10;
/** Ephemeris kept around the dates the plots need, s, so that a drag seldom waits for more. */
const COVER_MARGIN = 200 * DAY;
/** The least and the most Search dates can cover either way, days. */
const SEARCH_DAYS = [10, 365] as const;
/** Zooming a plot: narrowest range (cells are whole days) and widest, days, and how long the axes rest before planet positions are loaded for them, ms. */
const NARROWEST = 21;
const WIDEST = 24 * (NX - 1);
const SETTLE_MS = 150;
/** Days an arrow key moves a dot, alone and with Shift. */
const KEY_DAYS = [1, 10] as const;
const MAX_UNDO = 100;
/** Steps of a stop's date closer together than this, ms, are one change to undo (as history.ts has it for the plan). */
const BURST_MS = 1500;
/** A flyby farther out than this hardly turns: its distance is not worth a line, m. */
const FAR = 1e9;
const kms = (v: number) => (Number.isFinite(v) ? `${(v / 1e3).toFixed(2)} km/s` : '—');

/** A stop: body and absolute encounter time (s TDB). */
interface Stop {
  id: string;
  t: number;
  /**
   * The dot was snapped to a free flyby of this stop: `by` s of the flight time to stop `at` (0: of the launch date) are
   * not whole days because of that. They go again when a dot of this flyby leaves the line.
   */
  free?: { at: number; by: number };
}

/** t is a midnight (of either clock: dates may have been set with the other one shown). */
const isMidnight = (t: number) => (['utc', 'tdb'] as const).some((m) => Math.abs(dayStart(t, m) - t) < 1e-3);
/**
 * The times without a snap's part of a day: stop `at` is `by` s earlier, and all after it with their flight times; but
 * from a stop at midnight on they stay, as that one was given its date after the snap.
 */
function unsnapped(t: number[], { at, by }: { at: number; by: number }): number[] {
  const set = t.findIndex((x, i) => i > at && isMidnight(x));
  return t.map((x, i) => (i >= at && (set < 0 || i < set) ? x - by : x));
}
/** Leg k's (0-based) dot for the stops' times. */
const dotAt = (t: readonly number[], k: number): PlotPoint => ({ x: timeDay(t[k]), y: (t[k + 1] - t[k]) / DAY });

function btn(text: string, onClick: () => void, cls = '', title = ''): HTMLButtonElement {
  const b = el('button', { className: `ui-btn ${cls}`, textContent: text, type: 'button', title: title || text, ariaLabel: title || text });
  b.onclick = onClick;
  return b;
}

interface Cover { ta: number; tb: number; release: () => void }

/** One leg's plot, what it is drawn from, and the dot's dates as text. */
interface LegPlot {
  view: PorkchopPlot;
  /** The grid to have; the one drawn may still be an older window's, at its own dates. */
  win: GridWindow;
  /** The window at the zoom set for all plots: what Reset zoom goes back to. It moves along with the dot. */
  home: GridWindow;
  grid: LegGrid | null;
  /** The grid's picture, for the settings it was made with. */
  picture: { of: unknown[]; is: PlotPicture } | null;
  dep: HTMLElement;
  tof: HTMLElement;
  cheapest: HTMLButtonElement;
  /** The dot, and the axes asked for, when they were last looked at. */
  seen: string;
  goal: PlotView | null;
  key: string;
  job: { key: string; run: GridJob } | null;
}

/** One leg's panel: its plot, or a resonant leg's lines (no plot). */
interface Panel {
  root: HTMLElement;
  at: HTMLElement;
  info: HTMLElement;
  plot: LegPlot | null;
}

export class ChainEditor {
  readonly root: HTMLElement;
  readonly result = el('div', { className: 'pl-result' });
  private readonly visual = el('div', { className: 'pl-chain-visual' });
  private readonly list = el('div', { className: 'pl-stops' });
  private readonly status = el('div', { className: 'hint pl-chain-status', role: 'status' });
  private readonly budget = el('input', { type: 'range', className: 'pl-range', min: '1', max: '30', step: '0.1', value: '10', title: 'Δv budget, km/s' });
  private readonly budgetOut = el('span', { className: 'pl-budget-out' });
  /** How far either way Search dates looks, days. */
  private searchDays = 60;
  private readonly win = new DurationField({
    label: 'Search range', name: 'Range Search dates covers', sign: '± ', precision: 'day', part: 'day',
    limits: () => [SEARCH_DAYS[0] * DAY, SEARCH_DAYS[1] * DAY],
    set: (t) => {
      this.searchDays = Math.round(t / DAY);
      this.win.setValue(this.searchDays * DAY);
      this.settingsNote();
    },
  });
  private readonly key = el('div', { className: 'pl-plot-key' });
  private readonly legsBox = el('div', { className: 'pl-legplots' });
  private readonly undoBtn = btn('Undo', () => this.undo(), '', 'Undo the last change to the chain');
  private stops: Stop[];
  private legs: LegSpec[];
  private last: ChainMsg | null = null;
  private busy = false;
  private pending: { loud: boolean } | null = null;
  private dates: TimeField[] = [];
  /** A stop's date is being held or dragged; the one last stepped, and when. */
  private holding = false;
  private stepped: { i: number; at: number } | null = null;
  private grips: HTMLButtonElement[] = [];
  private panels: Panel[] = [];
  private mode: ColorMode = 'chain';
  private zoom: Zoom = 'closer';
  /** Bottom of the plots' shared color scale, m/s; held while something is being dragged. */
  private floor: number | null = null;
  /** The leg whose dot is being dragged: its axes stay put until the release. */
  private active = -1;
  /** `whole` of that leg when the drag began. */
  private rest: number[] = [];
  private history: { stops: Stop[]; legs: LegSpec[] }[] = [];
  private readonly solver: ChainSolver;
  /** Dates the plots cover (1950 to 2100): the ephemeris builds quickly only where the shipped checkpoints are. */
  private readonly range: { from: number; to: number };
  /** Ephemeris held for the plots, and more of it on its way: what is held stays until that is there. */
  private cover: Cover | null = null;
  private coming: Cover | null = null;
  /** When the wheel over a plot will have come to rest. */
  private restAt = 0;
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  /** Show which preset zoom the plots are at. */
  private syncZoom: () => void = () => {};
  private visible = false;
  private queued = false;
  /** Plot to continue with: a drag keeps changing every plot, and each must get its turn. */
  private turn = 0;
  /** Drawing cost, for measuring: page time of each frame, and from a change to all plots showing it, ms. */
  readonly timing = { frames: [] as number[], settled: [] as number[], since: 0 };
  private searching = false;
  /** "Use this chain" (#161): shown once a check succeeds; its per-leg report below. */
  private readonly useOut = el('div', { className: 'pl-apply-out', role: 'status' });
  private readonly useBtn = btn('Use this chain', () => void this.useChain(), 'primary', 'Use this chain: insert the departure burn and a corrected burn per leg');
  private readonly useStale = new Stale(this.useOut);
  /** The chain's cost and whether its flybys can be flown, in the footer. */
  private readonly sum = el('div', { className: 'pl-chain-sum' });
  private readonly settings = fold('Budget, colors and search');
  private using = false;
  /** Last HTML written to the drawing. */
  private visualHtml = '';

  constructor(private readonly host: Host, private readonly eph: Ephemeris) {
    const asset = assetChunkRange(eph.chunkSpan);
    this.range = { from: eph.chunkStart(asset.lo), to: eph.chunkStart(asset.hi + 1) - 1 };
    this.solver = new ChainSolver(eph.physics, BODY_DATA, this.range);
    const t0 = dayAt(2026, 3, 20);
    this.stops = [{ id: 'earth', t: t0 }];
    for (const id of ['venus', 'earth']) this.stops.push({ id, t: this.defaultDate(this.stops.length, id) });
    this.legs = [{ type: 'auto' }, { type: 'auto' }];
    const chips = el('div', { className: 'pl-chips', role: 'group', ariaLabel: 'Add a stop' },
      el('span', { className: 'pl-chips-label', textContent: 'Add a stop:' }),
      ...PICKABLE.map((b) => {
        const c = btn(b.name, () => this.addStop(b.id), 'pl-chip', `Add ${b.name} to the end of the chain`);
        return c;
      }));
    this.budget.oninput = () => {
      this.syncBudget();
      if (this.last) this.render(this.last);
      this.draw();
    };
    this.win.setValue(this.searchDays * DAY);
    const choice = <T extends string>(label: string, all: readonly (readonly [T, string])[], get: () => T, set: (v: T) => void) => {
      const bs = all.map(([v, text]) => {
        const b = btn(text, () => {
          set(v);
          sync();
        });
        b.dataset.v = v;
        return b;
      });
      const sync = () => bs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === get())));
      sync();
      return { sync, box: el('div', { className: 'pl-field pl-choice' }, el('span', { textContent: label }), el('div', { className: 'pl-row' }, ...bs)) };
    };
    const mode = choice<ColorMode>('Color shows', [['chain', 'Whole chain Δv'], ['leg', 'This leg only']], () => this.mode, (v) => {
      this.mode = v;
      this.renderKey();
      this.draw();
    });
    const zoom = choice<Zoom>('Zoom', [['wide', 'Wide'], ['closer', 'Closer'], ['close', 'Close']], () => (this.panels.some((p) => p.plot?.view.zoomed) ? '' as Zoom : this.zoom), (v) => {
      this.zoom = v;
      this.resetWindows();
      this.draw();
    });
    this.syncZoom = zoom.sync;
    this.undoBtn.disabled = true;
    this.syncBudget();
    this.renderStops();
    this.renderKey();
    this.settings.append(
      el('label', { className: 'pl-field' }, el('span', { textContent: 'Δv budget (total of all burns)' }), el('div', { className: 'pl-slider-row' }, this.budget, this.budgetOut)),
      el('div', { className: 'pl-row' }, mode.box, zoom.box),
      el('div', { className: 'pl-days' }, this.win.root, el('div', { className: 'hint', textContent: 'Either way of the departure date, and of the Hohmann flight time of each leg' })),
      el('div', { className: 'pl-row' },
        btn('Check these dates', () => this.request(true)),
        btn('Snap to budget', () => this.snap(), '', 'Snap to budget: move to the nearest dates within the Δv budget in any of the plots')));
    this.root = pane('pl-chain', [
      this.list,
      chips,
      this.settings,
      this.key,
      el('div', { className: 'hint', textContent: `Click a plot or drag its dot to set the dates; it snaps to the pink line, where the flyby needs no burn. Drag a box, or ${PLOT_KEY} + scroll, to zoom.` }),
      this.legsBox,
      el('div', { className: 'pl-chain-out' }, this.visual, this.result),
      fold('How this works',
        el('div', { className: 'hint', textContent: `Pick the bodies in order (departure, flybys, arrival); drag a stop by its ⠿ handle to move it. Then move the dot in each leg's plot. Up and down changes that leg's flight time, and later stops move along. Left and right moves the launch on the first leg; on a later leg it moves that flyby's date by making the leg before it longer or shorter. The dashed line marks the same arrival date. The pink line marks free flybys: speed in and out of the flyby are the same, so it needs no burn. Close to the line the dot snaps onto it, to a part of a day, so you can slide along it and choose by altitude or departure cost; the arrow keys go by whole days. The line is about the flyby its leg leaves from (in leg 1, the one it goes to). Where it is faint the flyby would be too low. ${PLOT_HELP} A plot zoomed away from its dot comes back to it when the dot moves. The Zoom buttons under “Budget, colors and search” set all plots at once.` }),
        el('div', { className: 'hint', textContent: '“Use this chain” inserts the burns the design needs and nothing else: the departure burn, refined to the first flyby at the chain\'s closest-approach altitude and pass side, then a burn two days after each flyby toward the next stop. No burn goes exactly as planned, so you will need corrections on the way: plan them one at a time as you fly, with Correct course. A leg that fails stops there; the legs before it are kept.' }),
        el('div', { className: 'hint', textContent: 'Plausibility check only: planet-center to planet-center Lambert legs (zero or more complete revolutions), and resonant returns to the same body modeled on the v∞ sphere (two-body arcs; the return date follows from the body). Deep-space maneuvers are not considered; refine any chain with Refine in the Transfer tab, and with “Aim for a flyby…” on a burn in the Burn window.' })),
    ], [this.useOut, this.status, this.sum,
      el('div', { className: 'pl-row' }, this.useBtn,
        btn('Search dates', () => void this.search(), '', 'Search dates: find the cheapest dates within the search range'),
        this.undoBtn)]);
    this.useBtn.disabled = true;
  }

  // -- Sequence -------------------------------------------------------------------

  private time(i: number): number {
    return this.stops[i].t;
  }

  private get spec(): ChainSpec {
    return { seq: this.stops.map((s) => s.id), legs: this.legs };
  }

  private get times(): number[] {
    return this.stops.map((s) => s.t);
  }

  private setTimes(t: readonly number[]): void {
    const was = this.times;
    t.forEach((x, i) => {
      this.stops[i].t = x;
    });
    // A flight time set to something else has no fraction from a snap any more; moved by whole days it still has.
    const own = (a: readonly number[], i: number) => (i > 0 ? a[i] - a[i - 1] : a[0]);
    for (const s of this.stops) {
      if (!s.free) continue;
      const days = (own(t, s.free.at) - own(was, s.free.at)) / DAY;
      if (Math.abs(days - Math.round(days)) * DAY > 1e-3) delete s.free;
    }
  }

  /** The stop whose free flybys leg k's (0-based) plot has a line for, or null. */
  private lineStop(k: number): number | null {
    return lineFlyby(resonantFlags(this.legs), k);
  }

  /** The stops' times without the part of a day that snapping to that line gave them. */
  private whole(k: number): number[] {
    const s = this.lineStop(k);
    const free = s === null ? undefined : this.stops[s].free;
    return free ? retime(unsnapped(this.times, free), resonantFlags(this.legs), this.returns()) : this.times;
  }

  /** Resonant legs' return dates: solved from the ephemeris, or a whole period (half) while that is still loading. */
  private returns(): ReturnTimes {
    const exact = this.solver.returns(this.spec);
    const length = (leg: number) => {
      const r = this.legs[leg].resonance;
      const a = semiMajorAxis(pick(this.stops[leg].id).helio, SUN.gm);
      return (r === 'half' ? 0.5 : r?.m ?? 1) * 2 * Math.PI * Math.sqrt((a * a * a) / SUN.gm);
    };
    const or = (f: () => number, guess: number, ta: number, tb: number) => {
      const t = this.eph.coversRange(Math.min(ta, tb), Math.max(ta, tb)) ? f() : NaN;
      return Number.isNaN(t) ? guess : t;
    };
    return {
      after: (leg, t) => or(() => exact.after(leg, t), t + length(leg), t, t + 1.2 * length(leg)),
      before: (leg, t) => or(() => exact.before(leg, t), t - length(leg), t - 1.2 * length(leg), t),
    };
  }

  /** Leg i (1-based) flies for `tof` s; later stops move along and keep their flight times. */
  private setTof(i: number, tof: number): void {
    this.setTimes(this.timesWith(i - 1, null, tof));
  }

  /** The stops' times (or `t`) with leg k's (0-based) dot elsewhere; null leaves that axis alone. */
  private timesWith(k: number, dep: number | null, tof: number | null, t: number[] = this.times): number[] {
    const resonant = resonantFlags(this.legs);
    const same = (a: number, b: number) => Math.abs(a - b) < 1e-3;
    if (dep !== null && !same(dep, t[k])) t = setDeparture(t, resonant, k, dep, MIN_TOF, this.returns());
    if (tof !== null && !same(tof, t[k + 1] - t[k])) t = setFlightTime(t, resonant, k, tof, MIN_TOF, this.returns());
    return t;
  }

  /** Put every resonant return on its date (later stops keep their flight times). True if a stop moved. */
  private settleReturns(): boolean {
    const t = retime(this.times, resonantFlags(this.legs), this.returns());
    const moved = t.some((x, i) => Math.abs(x - this.stops[i].t) > 1);
    if (moved) this.setTimes(t);
    return moved;
  }

  /** Leg i's (1-based) reference flight time: Hohmann between its bodies (one period for the same body), s. */
  private legRef(i: number): number {
    return legReference(pick(this.stops[i - 1].id), pick(this.stops[i].id), SUN.gm);
  }

  /** Reset leg i (1-based) to its reference flight time, later stops following. */
  private resetLeg(i: number): void {
    if (i < 1 || i >= this.stops.length) return;
    this.setTof(i, Math.max(30 * DAY, this.legRef(i)));
  }

  /** Keep the chain as it is now for Undo; call before changing it. */
  private remember(): void {
    this.history.push({ stops: this.stops.map((s) => ({ ...s })), legs: this.legs.map((l) => ({ ...l })) });
    if (this.history.length > MAX_UNDO) this.history.shift();
    this.undoBtn.disabled = false;
  }

  private undo(): void {
    const now = JSON.stringify([this.stops, this.legs]);
    let h = this.history.pop();
    // A drag that ended where it began changed nothing: go further back.
    while (h && JSON.stringify([h.stops, h.legs]) === now) h = this.history.pop();
    this.undoBtn.disabled = this.history.length === 0;
    if (!h) return;
    this.stops = h.stops;
    this.legs = h.legs;
    this.changed();
  }

  /** Move stop i (0-based) to another place: one Undo step, and the grip keeps the focus for the next arrow key. */
  private move(i: number, to: number): void {
    const was = { seq: this.stops.map((s) => s.id), times: this.times, legs: this.legs };
    const c = moveStop(was, i, to, (a, b) => nextDate(0, pick(a), pick(b), SUN.gm));
    if (c !== was) {
      this.remember();
      this.stops = c.seq.map((id, k) => ({ id, t: c.times[k] }));
      this.legs = c.legs;
      this.changed();
    }
    this.grips[to].focus();
    this.status.textContent = `${nameOf(was.seq[i])} is now stop ${to + 1} of ${this.stops.length}.`;
  }

  private defaultDate(i: number, id: string): number {
    const prev = this.stops[i - 1];
    return nextDate(this.time(i - 1), pick(prev.id), pick(id), SUN.gm);
  }

  private addStop(id: string): void {
    this.remember();
    this.stops.push({ id, t: this.defaultDate(this.stops.length, id) });
    this.legs.push({ type: 'auto' });
    this.changed();
  }

  private removeStop(i: number): void {
    if (this.stops.length <= 2) return;
    this.remember();
    const t = this.times;
    const tofs = t.slice(1).map((x, j) => x - t[j]);
    this.stops.splice(i, 1);
    for (const s of this.stops) delete s.free;
    this.legs.splice(Math.max(0, i - 1), 1);
    if (i > 0 && i < this.stops.length) {
      // The merged leg starts at its Hohmann time; legs after it keep their flight times.
      tofs.splice(i - 1, 2, Math.max(30 * DAY, this.legRef(i)));
      for (let j = i; j < this.stops.length; j++) this.stops[j].t = this.stops[j - 1].t + tofs[j - 1];
    }
    this.changed();
  }

  /** A resonant leg that cannot be one any more goes back to a plain leg. */
  private dropBadResonances(): void {
    this.legs = dropBadResonances(this.stops.map((s) => s.id), this.legs);
  }

  /** The sequence or a leg's settings changed: rebuild the panels around the new dates. */
  private changed(): void {
    this.dropBadResonances();
    this.settleReturns();
    // The last result is for another chain: "Use this chain" waits for the next one.
    this.last = null;
    this.useBtn.disabled = true;
    this.renderStops();
    this.request();
    this.draw();
  }

  /** Dates moved (a drag, a step, a date set): update in place. */
  private moved(): void {
    this.syncDates();
    this.request();
    this.draw();
  }

  private renderStops(): void {
    const n = this.stops.length;
    this.dates = [];
    this.grips = [];
    const rows: HTMLElement[] = [];
    this.stops.forEach((s, i) => {
      const sel = el('select', { className: 'ui-input', title: `Stop ${i + 1} body` });
      for (const b of PICKABLE) sel.append(el('option', { value: b.id, textContent: b.name }));
      sel.value = s.id;
      sel.onchange = () => {
        this.remember();
        s.id = sel.value;
        this.dropBadResonances();
        // A new body changes the legs on both sides: both go back to their Hohmann times (later legs keep theirs).
        this.resetLeg(i);
        this.resetLeg(i + 1);
        this.changed();
      };
      const derived = i > 0 && !!this.legs[i - 1].resonance;
      const date = new TimeField({
        label: 'on', name: `Stop ${i + 1} date`, precision: 'day', part: 'day',
        set: (t, dir) => this.setStop(i, t, dir !== 0),
        gesture: (open) => {
          this.holding = open;
          this.stepped = null;
        },
      });
      date.setDisabled(derived);
      this.dates.push(date);
      const role = i === 0 ? 'Depart' : i === n - 1 ? 'Arrive' : 'Flyby';
      const what = `Move stop ${i + 1} (${nameOf(s.id)})`;
      const grip = el('button', { type: 'button', className: 'pl-grip', title: `${what}: drag, or press the arrow keys`, ariaLabel: `${what}, ${role}: arrow keys change its place` },
        el('span', { className: 'pl-grip-dots', textContent: '⠿', ariaHidden: 'true' }), `${i + 1}. ${role}`);
      stopDrag(this.list, grip, i, (to) => this.move(i, to));
      this.grips.push(grip);
      const rm = btn('✕', () => this.removeStop(i), 'pl-rm', `Remove stop ${i + 1}`);
      rm.disabled = n <= 2;
      rows.push(el('div', { className: 'pl-stop', dataset: { stop: String(i + 1) } },
        grip, sel, rm, el('div', { className: 'pl-stop-date', title: derived ? 'Set by the resonance of the leg before it' : '' }, date.root)));
    });
    this.list.replaceChildren(...rows);
    this.active = -1;
    this.renderKey();
    this.panels = this.legs.map((_, k) => this.legPanel(k + 1));
    this.legsBox.replaceChildren(...this.panels.map((p) => p.root));
    this.resetWindows();
    this.syncDates();
  }

  /**
   * Stop i's (0-based) date is set to t; later stops move along. Updated in place: the button being held, or the text,
   * stays. The steps of one burst are one change to undo. Returns why not, if it cannot be.
   */
  private setStop(i: number, t: number, step: boolean): string | null {
    // (Midnights of two clocks are a minute apart: that much short of it is still that many days. setFlightTime sees to the rest.)
    if (i > 0 && !(t - this.time(i - 1) >= MIN_TOF - DAY_SLACK)) return `Stop ${i + 1} must come at least ${MIN_TOF_DAYS} days after stop ${i}.`;
    const now = performance.now();
    if (!(step && this.stepped?.i === i && (this.holding || now - this.stepped.at < BURST_MS))) this.remember();
    this.stepped = step ? { i, at: now } : null;
    let from = this.times;
    if (!step) {
      // Later stops keep their flight times, without what a snap before this stop did to them. Earlier stops stay.
      for (const { free } of this.stops) if (free && free.at <= i) from = unsnapped(from, free);
      from = from.map((x, j) => (j < i ? this.time(j) : x));
    }
    this.setTimes(i === 0 ? this.timesWith(0, t, null, from) : this.timesWith(i - 1, null, t - this.time(i - 1), from));
    this.settleReturns();
    // (A date from the calendar or the keyboard can be anywhere: the plots start anew around it.)
    if (!step) this.resetWindows();
    this.moved();
    return null;
  }

  /** Center every plot on its dot at the current zoom. */
  private resetWindows(): void {
    this.panels.forEach(({ plot: p }, k) => {
      if (!p) return;
      p.win = p.home = plotWindow(timeDay(this.time(k)), (this.time(k + 1) - this.time(k)) / DAY, this.legRef(k + 1) / DAY, this.zoom, MIN_TOF_DAYS);
      p.view.setHome(windowView(p.home));
    });
    this.syncZoom();
  }

  /** Leg i's panel (1-based): what happens where it starts, its settings, and its plot with the dot's dates under it. */
  private legPanel(i: number): Panel {
    const at = el('div', { className: 'pl-leg-at' });
    const info = el('div', { className: 'pl-leg-info' });
    const head = el('div', { className: 'pl-leg-head' }, el('div', { className: 'pl-card-title', textContent: `Leg ${i}: ${nameOf(this.stops[i - 1].id)} to ${nameOf(this.stops[i].id)}` }));
    const root = el('div', { className: 'pl-legplot-card', dataset: { leg: String(i), kind: this.legs[i - 1].resonance ? 'resonant' : 'plot' } }, head);
    if (this.legs[i - 1].resonance) {
      root.append(at, this.legControls(i), info, el('div', { className: 'hint', textContent: 'No plot: the resonance sets this leg\'s flight time, so it cannot be made longer or shorter. Move its flyby date with the leg before it. Moving the flyby after it moves this whole leg, and the leg before it changes length.' }));
      return { root, at, info, plot: null };
    }
    const k = i - 1;
    const cheapest = btn('Go to cheapest', () => {
      const p = this.panels[k].plot!;
      const c = this.cheapest(p);
      if (c >= 0) this.goTo(k, p.grid!, c);
    }, '', `Go to the cheapest flyable dates in the plot of leg ${i}`);
    head.append(cheapest);
    const view = new PorkchopPlot({
      name: `leg-${i}`,
      label: `Porkchop plot of leg ${i}: departure date across, flight time up.`,
      dotLabel: `Leg ${i} dot: left and right arrows change the ${i === 1 ? 'departure' : 'flyby'} date, up and down the flight time, a day at a time, ${KEY_DAYS[1]} days with Shift`,
      x: { title: i === 1 ? 'Departure date' : 'Flyby date', kind: 'date', time: dayTime },
      y: { title: 'Flight time', kind: 'days' },
      square: true,
      limits: () => this.zoomLimits(k),
      snap: (p, from) => this.snapDot(k, p, from),
      preview: (p) => this.preview(k, p),
      begin: () => {
        this.remember();
        this.active = k;
        this.rest = this.whole(k);
      },
      place: (p) => this.place(k, dayTime(p.x), p.y * DAY, p.off),
      end: (canceled) => {
        this.active = -1;
        if (canceled) this.takeBack();
        else this.draw();
      },
      key: (dx, dy, big, repeat) => {
        // Holding a key down is one change to undo.
        if (!repeat) this.remember();
        const step = KEY_DAYS[big ? 1 : 0] * DAY;
        const t = this.whole(k);
        this.place(k, dx ? t[k] + dx * step : null, dy ? t[k + 1] - t[k] + dy * step : null);
      },
      moved: () => {
        this.syncZoom();
        this.draw();
      },
      // Same arrival date: departure + flight time is constant along this diagonal.
      guide: (d, v) => [{ x: v.x[0], y: d.x + d.y - v.x[0] }, { x: v.x[1], y: d.x + d.y - v.x[1] }],
    });
    const dep = el('b');
    const tof = el('b');
    root.append(view.root, el('div', { className: 'pl-leg-dates' },
      el('span', {}, i === 1 ? 'Departure ' : 'Flyby date ', dep), el('span', {}, 'Flight time ', tof)), at, this.legControls(i), info);
    const home = plotWindow(0, 100, 100, this.zoom, MIN_TOF_DAYS);
    return { root, at, info, plot: { view, win: home, home, grid: null, picture: null, dep, tof, cheapest, seen: '', goal: null, key: '', job: null } };
  }

  /**
   * How far leg k's plot (0-based) zooms: departures where the plots reach, flight times from the shortest
   * to three times the leg's reference (or as wide as departures go). The plots have no other date rule: a leg's
   * departure is the arrival before it, wherever that is.
   */
  private zoomLimits(k: number): PlotLimits {
    const tof = (this.time(k + 1) - this.time(k)) / DAY;
    const { x, y } = this.panels[k].plot!.view.goal!;
    const longest = Math.max(WIDEST, (3 * this.legRef(k + 1)) / DAY, 1.5 * tof);
    return {
      x: { lo: Math.min(timeDay(this.range.from), x[0]), hi: Math.max(timeDay(this.range.to), x[1]), min: NARROWEST, max: WIDEST },
      y: { lo: Math.min(MIN_TOF_DAYS, y[0]), hi: Math.max(longest, y[1]), min: NARROWEST, max: longest },
    };
  }

  /** Move leg k's (0-based) dot; null leaves that axis alone. `off`: the part of a day it is off whole days, on the free-flyby line. */
  private place(k: number, dep: number | null, tof: number | null, off?: PlotPoint): void {
    this.setTimes(this.timesWith(k, dep, tof, this.active === k ? this.rest : this.whole(k)));
    const s = this.lineStop(k);
    if (off && s !== null) this.stops[s].free = off.x ? { at: stretchedLeg(resonantFlags(this.legs), k) + 1, by: off.x * DAY } : { at: k + 1, by: off.y * DAY };
    this.moved();
  }

  /**
   * Where leg k's dot lands for a point of its plot: on the free-flyby line when that is near, else on a whole day (whole
   * days from where a drag began; for a click, midnight of the clock shown, as for a typed date), and where the legs
   * before it let it go.
   */
  private snapDot(k: number, p: PlotPoint, from: PlotPoint | null): Landing | null {
    const { view } = this.panels[k].plot!;
    const { x, y } = view.view!;
    const box: PlotView = { x, y: [Math.max(y[0], MIN_TOF_DAYS), y[1]] };
    const rest = this.active === k ? this.rest : this.whole(k);
    const anchor = from ? dotAt(rest, k) : { x: timeDay(dayStart(dayTime(p.x))), y: 0 };
    const free = this.snapFree(k, p, anchor, box, rest);
    if (free) return { ...free, ok: true };
    const dep = snapStep(p.x, anchor.x, 1, ...box.x);
    const tof = snapStep(p.y, anchor.y, 1, ...box.y);
    if (Number.isNaN(dep) || Number.isNaN(tof)) return null;
    return { ...dotAt(this.timesWith(k, dayTime(dep), tof * DAY, rest), k), ok: true };
  }

  /** The free flyby near a point of leg k's plot, or null. */
  private snapFree(k: number, p: PlotPoint, anchor: PlotPoint, box: PlotView, rest: number[]): PlotPoint & { off: PlotPoint } | null {
    const { grid, view } = this.panels[k].plot!;
    const stop = this.lineStop(k);
    if (!grid || stop === null) return null;
    const { w, h } = view.geom();
    return snapToFree(p, {
      grid, stop, anchor, box,
      px: { x: w / (box.x[1] - box.x[0]), y: h / (view.view!.y[1] - view.view!.y[0]) },
      chain: (q) => {
        const t = this.timesWith(k, dayTime(q.x), q.y * DAY, rest);
        const d = dotAt(t, k);
        // (Moved by the shortest flight time of the leg before: the dot cannot be there.)
        return Math.abs(d.x - q.x) + Math.abs(d.y - q.y) < 1e-6 ? this.local(t, false) : null;
      },
    });
  }

  /** The chain with leg k's dot at a place, worked out for just those dates (the grid's cells may be days apart). */
  private preview(k: number, p: PlotPoint): Preview {
    const now = dotAt(this.times, k);
    const t = p.x === now.x && p.y === now.y ? this.times : this.timesWith(k, dayTime(p.x), p.y * DAY, this.whole(k));
    const r = this.local(t);
    const rows = [`${Math.round(p.y)} days`];
    const title = `${fmtDay(t[k])} → ${fmtDay(t[k + 1])}`;
    if (!r) return { title, rows: [...rows, t[0] < this.range.from || t[t.length - 1] > this.range.to ? 'Outside 1950 to 2100' : 'Loading planet positions'] };
    const { total, flyable } = this.costOf(r);
    const vOut = k === 0 ? Math.sqrt(r.c3) : r.flybys[k - 1].vInfOutMag;
    if (this.mode === 'leg' && Number.isFinite(vOut)) rows.push(`Leaves at v∞ ${kms(vOut)}`);
    if (!Number.isFinite(total)) return { title, rows: [...rows, 'No chain for these dates'] };
    const stop = this.lineStop(k);
    const f = stop === null ? null : r.flybys[stop - 1];
    if (f && verdict(f) === 'ok') rows.push(`Free flyby of ${nameOf(f.body)}${f.rpPowered < FAR ? `, passes at ${fromSurface(f.rpPowered - f.radius, f.body)}` : ''}`);
    return { title, rows: [...rows, `Whole chain ${kms(total)}`], warn: flyable ? undefined : 'A flyby is too low' };
  }

  /** The dates as they were before the drag under way. */
  private takeBack(): void {
    const h = this.history.pop();
    this.undoBtn.disabled = this.history.length === 0;
    if (h) {
      this.setTimes(h.stops.map((s) => s.t));
      h.stops.forEach((s, i) => {
        this.stops[i].free = s.free;
      });
    }
    this.moved();
  }

  /** Put leg k's dot on a cell of its grid. */
  private goTo(k: number, g: LegGrid, c: number): void {
    this.remember();
    const p = cellAt(g.win, c);
    this.place(k, dayTime(p.x), p.y * DAY);
  }

  /** The cheapest flyable cell in a plot, or -1 when there is none or its dot is already cheaper. */
  private cheapest(p: LegPlot, dot = this.dotCost()): number {
    return p.grid && p.view.goal ? cheapestInView(p.grid, p.view.goal, dot?.flyable ? dot.total : Infinity) : -1;
  }

  private syncDates(): void {
    this.dates.forEach((d, j) => {
      d.setValue(this.time(j));
    });
    this.panels.forEach((p, k) => {
      p.info.textContent = this.legText(k + 1);
    });
  }

  /** Leg i's settings (1-based): way round, revolutions and branch, or resonance and crank. */
  private legControls(i: number): HTMLElement {
    const leg = this.legs[i - 1];
    const refresh = () => this.changed();
    const way = el('select', { className: 'ui-input', title: `Leg ${i} way round` });
    const ways: [string, string][] = [['auto', 'Prograde (auto)'], ['short', 'Short way, Type I (< 180°)'], ['long', 'Long way, Type II (> 180°)']];
    if (resonantAllowed(this.stops.map((s) => s.id), i - 1)) ways.push(['resonant', 'Resonant return (same body)']);
    for (const [v, l] of ways) way.append(el('option', { value: v, textContent: l }));
    way.value = leg.resonance ? 'resonant' : leg.type ?? 'auto';
    way.onchange = () => {
      this.remember();
      if (way.value === 'resonant') {
        this.legs[i - 1] = { resonance: { m: 1, n: 1 }, crank: 0 };
      } else {
        this.legs[i - 1] = { type: way.value as LegType, revs: leg.resonance ? 0 : leg.revs, branch: leg.branch };
      }
      refresh();
    };
    const controls: HTMLElement[] = [way];
    if (leg.resonance) {
      const ratio = el('select', { className: 'ui-input', title: `Leg ${i} resonance` });
      for (const r of RATIOS) ratio.append(el('option', { value: r, textContent: r === 'half' ? 'Half a period (far side)' : `${r} (${r.split(':')[0]} body periods, ${r.split(':')[1]} spacecraft rev${r.split(':')[1] === '1' ? '' : 's'})` }));
      ratio.value = ratioOf(leg.resonance);
      ratio.onchange = () => {
        this.remember();
        leg.resonance = resonanceOf(ratio.value);
        refresh();
      };
      controls.push(ratio);
      if (leg.resonance === 'half') {
        const side = el('select', { className: 'ui-input', title: `Leg ${i} out of plane side` });
        side.append(el('option', { value: '1', textContent: 'Tilt north (crank set by v∞)' }), el('option', { value: '-1', textContent: 'Tilt south (crank set by v∞)' }));
        side.value = (leg.crank ?? 0) >= 0 ? '1' : '-1';
        side.onchange = () => {
          this.remember();
          leg.crank = Number(side.value);
          refresh();
        };
        controls.push(side);
      } else {
        const crank = el('input', { type: 'range', className: 'pl-range pl-crank', min: '-180', max: '180', step: '1', value: String(Math.round(((leg.crank ?? 0) * 180) / Math.PI)), title: `Leg ${i} crank angle` });
        const out = el('span', { className: 'pl-crank-out', textContent: `crank ${crank.value}°` });
        let turning = false;
        crank.oninput = () => {
          if (!turning) this.remember();
          turning = true;
          leg.crank = (Number(crank.value) * Math.PI) / 180;
          out.textContent = `crank ${crank.value}°`;
          this.moved();
        };
        crank.onchange = () => {
          turning = false;
        };
        controls.push(el('div', { className: 'pl-slider-row pl-crank-row' }, crank, out));
      }
    } else {
      const revs = el('select', { className: 'ui-input', title: `Leg ${i} revolutions` });
      for (let k = 0; k <= MAX_REVS; k++) revs.append(el('option', { value: String(k), textContent: k === 0 ? '0 revolutions' : `${k} full revolution${k > 1 ? 's' : ''}` }));
      revs.value = String(leg.revs ?? 0);
      revs.onchange = () => {
        this.remember();
        leg.revs = Number(revs.value);
        refresh();
      };
      controls.push(revs);
      if ((leg.revs ?? 0) > 0) {
        const br = el('select', { className: 'ui-input', title: `Leg ${i} branch` });
        for (const [v, l] of [['best', 'Cheaper branch'], ['left', 'Left branch (longer period)'], ['right', 'Right branch (shorter period)']] as const) br.append(el('option', { value: v, textContent: l }));
        br.value = leg.branch ?? 'best';
        br.onchange = () => {
          this.remember();
          leg.branch = br.value as LegSpec['branch'];
          refresh();
        };
        controls.push(br);
      }
    }
    return el('div', { className: 'pl-leg-controls' }, ...controls);
  }

  private legText(i: number): string {
    const sameBody = this.stops[i - 1].id === this.stops[i].id;
    return `Leg ${i}: ${nameOf(this.stops[i - 1].id)} → ${nameOf(this.stops[i].id)}, ${Math.round((this.time(i) - this.time(i - 1)) / DAY)} days (${sameBody ? 'one period' : 'Hohmann'} ${Math.round(this.legRef(i) / DAY)} d)`;
  }

  private syncBudget(): void {
    this.budgetOut.textContent = `${Number(this.budget.value).toFixed(1)} km/s`;
    this.settingsNote();
  }

  private settingsNote(): void {
    foldNote(this.settings, `${Number(this.budget.value).toFixed(1)} km/s, search ± ${this.searchDays} days`);
  }

  /** Move to the dates nearest to a plot's dot that are within the budget and flyable. */
  private snap(): void {
    const cap = Number(this.budget.value) * 1e3;
    const now = this.dotCost();
    if (now && now.flyable && now.total <= cap) {
      this.status.textContent = 'Already within the budget, with every flyby high enough.';
      return;
    }
    const plots = this.panels.flatMap((p) => (p.plot ? [p.plot] : []));
    if (!now || plots.some((p) => !p.grid || p.job)) {
      this.status.textContent = 'The plots are still being drawn: try again in a moment.';
      return;
    }
    const b = nearestWithinBudget(plots.map((p) => p.grid!), this.times, cap);
    if (!b) {
      this.status.textContent = 'No dates in these plots bring the chain within the budget with every flyby high enough. Try a wider zoom, Search dates, a bigger budget or another sequence.';
      return;
    }
    this.goTo(b.leg, this.panels[b.leg].plot!.grid!, b.cell);
    this.status.textContent = `Moved leg ${b.leg + 1} (${nameOf(this.stops[b.leg].id)} → ${nameOf(this.stops[b.leg + 1].id)}) to leave on ${fmtDay(this.time(b.leg))} and fly for ${Math.round((this.time(b.leg + 1) - this.time(b.leg)) / DAY)} days.`;
  }

  // -- Plots ------------------------------------------------------------------------

  /** The plan was edited: the report of what was applied is about an earlier one. */
  planChanged(plan: MissionPlan): void {
    this.useStale.check(plan);
  }

  /** The tab is shown: hold the ephemeris the plots need and draw them. */
  show(): void {
    this.visible = true;
    // A first result for the starting chain, unless that would cancel a job started in another tab.
    if (!this.last && !this.host.plannerBusy()) this.request();
    this.draw();
  }

  hide(): void {
    this.visible = false;
    clearTimeout(this.restTimer);
    this.cover?.release();
    this.coming?.release();
    this.cover = this.coming = null;
    this.dropJobs();
  }

  /** The legs' plots. */
  get plots(): PorkchopPlot[] {
    return this.panels.flatMap((p) => (p.plot ? [p.plot.view] : []));
  }

  /** Redraw on the next frame. */
  private draw(): void {
    if (this.timing.since === 0) this.timing.since = performance.now();
    if (this.queued || !this.visible) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      if (this.visible) this.frame();
    });
  }

  /** The chain at its dates (or others), from the page's ephemeris; null while that is loading or past its range. */
  private local(t: readonly number[] = this.times, remember = true): ChainResult | null {
    const end = t[t.length - 1];
    const slack = this.returnSlack();
    const held = !!this.cover && this.cover.ta <= Math.max(this.range.from, t[0] - slack) && this.cover.tb >= Math.min(this.range.to, end + slack);
    return held && t[0] >= this.range.from && end <= this.range.to ? this.solver.chain(this.spec, t, remember) : null;
  }

  private costOf(r: ChainResult): { total: number; flyable: boolean } {
    return { total: r.ok ? r.totalDv : NaN, flyable: r.ok && !r.flybys.some((f) => f.poweredBelowMin) };
  }

  private dotCost(r = this.local()): { total: number; flyable: boolean } | null {
    return r && this.costOf(r);
  }

  /** The chain in a line: what it costs, against the budget, and whether every flyby can be flown. */
  private summary(r: ChainResult | null, dot: { total: number; flyable: boolean }): void {
    const cap = Number(this.budget.value);
    const html = !r ? '<span>Loading planet positions…</span>' : !Number.isFinite(dot.total) ? '<b class="bad">No transfer for these dates</b>'
      : `<span>Whole chain</span> <b>${kms(dot.total)}</b> <span>${dot.total <= cap * 1e3 ? 'within' : 'over'} the ${cap.toFixed(1)} km/s budget${this.stops.length > 2 ? dot.flyable ? '' : ', <span class="warnc">a flyby is too low</span>' : ''}</span>`;
    if (this.sum.dataset.html !== html) this.sum.innerHTML = this.sum.dataset.html = html;
  }

  /** Solving a return date looks past it, and the half period of an elliptical orbit varies. */
  private returnSlack(): number {
    const t = this.times;
    return this.legs.reduce((a, l, k) => (l.resonance ? a + 0.3 * (t[k + 1] - t[k]) : a), 0);
  }

  /** Dates any plot can ask for: its own grid (`of`: plots' windows), then every later leg after its latest arrival. */
  private span(of: (k: number) => GridWindow = (k) => this.panels[k].plot!.win): { ta: number; tb: number } {
    const t = this.times;
    let ta = t[0];
    let tb = t[t.length - 1];
    this.panels.forEach((p, k) => {
      if (!p.plot) return;
      const w = of(k);
      const x1 = dayTime(w.x0 + (w.nx - 1) * w.sx);
      // Resonant legs before a plot start as much earlier than its axis as they take.
      const before = t[k] - t[stretchedLeg(resonantFlags(this.legs), k) + 1];
      ta = Math.min(ta, dayTime(w.x0) - before);
      tb = Math.max(tb, x1 + (w.y0 + (w.ny - 1) * w.sy) * DAY + (t[t.length - 1] - t[k + 1]));
    });
    const slack = this.returnSlack();
    return { ta: Math.max(this.range.from, ta - slack), tb: Math.min(this.range.to, tb + slack) };
  }

  /** True when the page holds the ephemeris for [ta, tb]; otherwise asks for it and draws again once it is there. */
  private covered(ta: number, tb: number): boolean {
    const holds = (c: Cover | null) => !!c && c.ta <= ta && c.tb >= tb;
    if (holds(this.cover)) return true;
    if (holds(this.coming)) return false;
    const within = (t: number) => Math.max(this.range.from, Math.min(this.range.to, t));
    const next: Cover = { ta: within(ta - COVER_MARGIN), tb: within(tb + COVER_MARGIN), release: () => {} };
    this.coming?.release();
    this.coming = next;
    const req = this.host.requireEphemeris(next.ta, next.tb, (missing, total) => {
      if (this.coming === next && missing > 0) this.setNote(`Loading planet positions: ${total - missing} of ${total}`);
    });
    next.release = req.release;
    const take = () => {
      this.cover?.release();
      this.cover = next;
      this.coming = null;
      this.dropJobs();
    };
    if (this.eph.coversRange(next.ta, next.tb)) {
      take();
      return true;
    }
    void req.ready.then(() => {
      if (this.coming !== next) return;
      take();
      this.setNote('');
      // Returns placed by their period alone get their exact dates now.
      if (this.settleReturns()) this.moved();
      this.draw();
    });
    return false;
  }

  /** Grids half computed may need dates no longer held: start them over. */
  private dropJobs(): void {
    for (const p of this.panels) if (p.plot) p.plot.job = null;
  }

  private setNote(text: string): void {
    for (const p of this.plots) p.note(text);
  }

  /** What leg k's grid depends on: everything but its own dot, so dragging in a plot leaves its picture alone. */
  private gridKey(k: number): string {
    const t = this.times;
    const w = this.panels[k].plot!.win;
    const fixed = k === 0 ? [] : t.slice(0, stretchedLeg(resonantFlags(this.legs), k) + 1);
    const tofs = t.slice(k + 2).map((x, i) => (this.legs[k + 1 + i].resonance ? 0 : x - t[k + 1 + i]));
    return JSON.stringify([this.spec, w, fixed, tofs]);
  }

  /**
   * Plots follow their dots. At the zoom set for all of them the dot is always in the plot. A plot zoomed by itself
   * may leave its dot behind (to look for other dates); once the dot moves, here or by another leg's change, the plot
   * goes to it. True while a plot is still on its way, or its grid waits for the wheel to come to rest.
   */
  private follow(now: number): boolean {
    let busy = false;
    this.panels.forEach(({ plot: p }, k) => {
      if (!p) return;
      const v = p.view;
      const dep = timeDay(this.time(k));
      const tof = (this.time(k + 1) - this.time(k)) / DAY;
      const seen = `${dep},${tof}`;
      const moved = k !== this.active && p.seen !== seen;
      if (k !== this.active) p.home = slideWindow(p.home, dep, tof, MIN_TOF_DAYS);
      if (moved) p.seen = seen;
      if (!v.zoomed) {
        v.setHome(windowView(p.home));
        p.win = p.home;
        p.goal = v.goal;
        busy ||= v.gliding;
        return;
      }
      if (moved) v.reveal({ x: dep, y: tof }, true);
      if (p.goal !== v.goal) {
        p.goal = v.goal;
        this.restAt = now + SETTLE_MS;
      }
      busy ||= v.gliding;
      const win = windowFor(v.goal!, p.win, MIN_TOF_DAYS);
      if (win === p.win) return;
      const { ta, tb } = this.span((q) => (q === k ? win : this.panels[q].plot!.win));
      if (now >= this.restAt || (this.cover && this.cover.ta <= ta && this.cover.tb >= tb)) p.win = win;
      else {
        busy = true;
        clearTimeout(this.restTimer);
        this.restTimer = setTimeout(() => this.draw(), this.restAt - now);
      }
    });
    return busy;
  }

  /** Leg k's grid as its plot draws it: made again only for another grid or other colors. */
  private picture(p: LegPlot, s: PlotStyle): PlotPicture | null {
    if (!p.grid) return null;
    const of = [p.grid, s.mode, s.budget, s.floor];
    if (!p.picture || of.some((v, i) => v !== p.picture!.of[i])) p.picture = { of, is: chainPicture(p.grid, s) };
    return p.picture.is;
  }

  private frame(): void {
    const t0 = performance.now();
    const zooming = this.follow(t0);
    const { ta, tb } = this.span();
    const ready = this.covered(ta, tb);
    let left = false;
    if (ready) {
      this.solver.trim();
      left = this.compute(t0 + FRAME_MS);
    }
    const res = this.local();
    const dot = this.dotCost(res) ?? { total: NaN, flyable: false };
    const grids = this.panels.flatMap((p) => (p.plot?.grid ? [p.plot.grid] : []));
    // One scale for all plots, held during a drag and until every plot is up to date.
    if ((this.active < 0 && !left) || this.floor === null) {
      const f = chainFloor(grids);
      if (f !== this.floor) {
        this.floor = f;
        this.renderKey();
      }
    }
    this.summary(res, dot);
    const style = { mode: this.mode, budget: Number(this.budget.value) * 1e3, floor: this.floor };
    this.panels.forEach((p, k) => {
      this.panelText(k, res);
      if (!p.plot) return;
      const { grid, view } = p.plot;
      const c = this.cheapest(p.plot, dot);
      p.plot.cheapest.disabled = c < 0;
      view.update({ picture: this.picture(p.plot, style), dot: this.legDot(k), mark: grid && c >= 0 ? cellAt(grid.win, c) : null });
    });
    this.legsBox.dataset.state = ready && !left && !zooming ? 'ready' : 'busy';
    const t1 = performance.now();
    keep(this.timing.frames, t1 - t0);
    if (left) this.draw();
    else if (ready && !zooming) {
      if (this.timing.since > 0) keep(this.timing.settled, t1 - this.timing.since);
      this.timing.since = 0;
    }
  }

  /**
   * Bring the grids up to date until `deadline`, each plot in turn. A grid being computed is finished even if the
   * chain has moved on meanwhile, so plots keep following a long drag. True when there is more to do.
   */
  private compute(deadline: number): boolean {
    const n = this.panels.length;
    for (let done = 0; done < n;) {
      const k = this.turn % n;
      const p = this.panels[k].plot;
      const key = p ? this.gridKey(k) : '';
      if (!p || (!p.job && p.key === key)) {
        this.turn++;
        done++;
        continue;
      }
      p.job ??= { key, run: new GridJob(this.solver, { seq: this.stops.map((s) => s.id), legs: this.legs.map((l) => ({ ...l })) }, this.times, k, p.win, this.eph.physics.gm, { minTof: MIN_TOF }) };
      if (!p.job.run.step(() => performance.now() >= deadline)) return true;
      // Its free-flyby line takes a few ms more: worked out here (and kept), in the next frame when this one is over.
      if (performance.now() >= deadline) return true;
      freeLine(p.job.run.grid);
      p.grid = p.job.run.grid;
      p.key = p.job.key;
      p.job = null;
      this.turn++;
      done = p.key === key ? done + 1 : 0;
      if (performance.now() >= deadline) return this.panels.some((q, i) => q.plot && (q.plot.job || q.plot.key !== this.gridKey(i)));
    }
    return false;
  }

  /** Leg k's dot: its place, and its dates as text under the plot and for screen readers. */
  private legDot(k: number): PlotDot {
    const p = this.panels[k].plot!;
    const date = fmtDay(this.time(k));
    const tof = (this.time(k + 1) - this.time(k)) / DAY;
    const days = Math.round(tof);
    p.dep.textContent = date;
    p.tof.textContent = `${days} days`;
    const [lo, hi] = p.view.goal!.y;
    return {
      x: timeDay(this.time(k)), y: tof,
      aria: { min: Math.min(days, Math.floor(lo)), max: Math.max(days, Math.ceil(hi)), now: days, text: `${k === 0 ? 'Departure' : 'Flyby date'} ${date}, flight time ${days} days` },
    };
  }

  /** What happens where leg k starts: the launch, or the flyby and whether it can be flown. */
  private panelText(k: number, r: ChainResult | null): void {
    const name = esc(nameOf(this.stops[k].id));
    const date = fmtDay(this.time(k));
    const note = r?.legs[k]?.note ?? 'No transfer for these dates';
    const past = this.time(this.stops.length - 1) > this.range.to || this.time(0) < this.range.from ? 'The plots cover 1950 to 2100: part of this chain is outside' : '';
    let html: string;
    if (k === 0) {
      html = `<b>Leave ${name}, ${date}</b><div>${!r ? past : Number.isFinite(r.c3) ? `C3 ${(r.c3 / 1e6).toFixed(1)} km²/s², ${kms(r.departureDv)} from the parking orbit` : `<span class="bad">${esc(note)}</span>`}</div>`;
    } else {
      const f = r?.flybys[k - 1];
      html = `<b>Fly by ${name}, ${date}</b>`;
      if (f && Number.isFinite(f.vInfInMag) && Number.isFinite(f.vInfOutMag)) {
        const v = verdict(f);
        const burn = v === 'powered' ? ` of ${f.periapsisDv < 10 ? f.periapsisDv.toFixed(1) : f.periapsisDv.toFixed(0)} m/s` : '';
        html += `<div style="color:${VERDICT_COLOR[v]}">${esc(VERDICT_TEXT[v])}${burn}</div>` +
          `<div>${f.rpPowered >= f.radius && f.rpPowered < FAR ? `Passes at ${esc(fromSurface(f.rpPowered - f.radius, f.body))}. ` : ''}v∞ ${(f.vInfInMag / 1e3).toFixed(2)} in, ${kms(f.vInfOutMag)} out</div>`;
      } else if (!r) html += `<div>${past}</div>`;
      else html += `<div class="bad">${esc(note)}</div>`;
    }
    const at = this.panels[k].at;
    if (at.dataset.html !== html) {
      at.innerHTML = html;
      at.dataset.html = html;
    }
  }

  private renderKey(): void {
    const chain = this.mode === 'chain';
    const lo = this.floor === null ? null : this.floor / 1e3;
    const item = (cls: string, text: string) => `<span><i class="pl-sw ${cls}"></i>${text}</span>`;
    this.key.innerHTML = `<span>${chain ? `Whole chain ${lo === null ? '' : lo.toFixed(1)}` : 'v∞ leaving: lowest in the plot'}<i class="pl-ramp"></i>${chain ? (lo === null ? 'km/s' : `${(lo + CHAIN_SPAN / 1e3).toFixed(1)} km/s or more`) : `${LEG_SPAN / 1e3} km/s more`}</span>` +
      item('in', 'Within budget and flyable') + item('low', 'A flyby is too low') + '<span><b class="pl-x">✕</b> Cheapest in this plot</span>' + item('arr', 'Same arrival date') +
      this.freeKey().map((text) => item('free', text)).join('');
  }

  /** What the free-flyby lines are, with several flybys also of which one in each plot. None: no plot has one. */
  private freeKey(): string[] {
    const legs = new Map<number, number[]>();
    this.legs.forEach((l, k) => {
      const s = l.resonance ? null : this.lineStop(k);
      if (s !== null) legs.set(s, [...(legs.get(s) ?? []), k + 1]);
    });
    if (legs.size === 0) return [];
    const of = this.stops.length > 3 ? [...legs].map(([s, ks]) => `${nameOf(this.stops[s].id)} in leg${ks.length > 1 ? 's' : ''} ${ks.join(' and ')}`).join(', ') : '';
    return [`Free flyby (no burn)${of && ` of ${of}`}; faint: too low`];
  }

  // -- Worker ---------------------------------------------------------------------

  /**
   * A worker job for the current settings. A search (windowDays) bounds each leg's flight time to its Hohmann time
   * ± the search range; a resonant leg's flight time is pinned to its current one (the worker derives the return).
   */
  private job(windowDays: number | null = null) {
    const tof: [number, number][] = this.legs.map((l, k) => {
      if (l.resonance) {
        const cur = this.time(k + 1) - this.time(k);
        return [cur, cur];
      }
      return tofRange(this.legRef(k + 1), windowDays ?? 0);
    });
    const W = windowDays ?? 0;
    return {
      job: { seq: this.stops.map((s) => s.id), times: this.times, windowDays, legs: this.legs.map((l) => ({ ...l })), tofWindows: windowDays !== null ? tof : undefined },
      // A leg's range is around its Hohmann time, which may be far from its flight time now: allow for both.
      span: tof.reduce((a, [, hi], k) => (windowDays === null ? a : a + Math.max(0, hi - (this.time(k + 1) - this.time(k)))), (W + 1) * DAY),
    };
  }

  /** Evaluate the current settings; coalesced so one job runs at a time and the latest settings win. */
  private request(loud = false): void {
    if (this.searching) return;
    // New settings: the last "Use this chain" report is about the old ones.
    if (!this.using) this.useStale.clear();
    // While a chain is being flown a chain job would cancel its planner job: hold the request until it ends.
    if (this.busy || this.using) {
      this.pending = { loud: loud || !!this.pending?.loud };
      return;
    }
    void this.runNow(loud);
  }

  private async runNow(loud: boolean): Promise<void> {
    this.busy = true;
    const { job, span } = this.job();
    try {
      const r = await this.host.runChain(job, span, !loud);
      // A result for a chain with other stops or legs than now is about to be replaced: do not show it as this one.
      if (r && JSON.stringify([this.stops.map((s) => s.id), this.legs]) === JSON.stringify([job.seq, job.legs])) {
        this.last = r;
        this.render(r);
      }
    } catch (e) {
      this.result.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.busy = false;
      if (!this.using) {
        const p = this.pending;
        this.pending = null;
        if (p && !this.searching) void this.runNow(p.loud);
      }
    }
  }

  private async search(): Promise<void> {
    const { job, span } = this.job(this.searchDays);
    this.status.textContent = 'Searching dates…';
    this.searching = true;
    this.pending = null;
    try {
      const r = await this.host.runChain(job, span, false);
      if (!r) return;
      this.remember();
      this.setTimes(r.times);
      this.last = r;
      this.resetWindows();
      this.syncDates();
      this.draw();
      this.render(r);
      this.status.textContent = `Search: ${r.evaluations.toLocaleString('en-US')} evaluations, ${r.ms.toFixed(0)} ms. The plots are centered on the found dates.`;
    } catch (e) {
      this.result.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.searching = false;
    }
  }

  private async useChain(): Promise<void> {
    const r = this.last;
    if (!r || this.using) return;
    this.using = true;
    this.useBtn.disabled = true;
    this.useStale.clear();
    try {
      await this.host.useChain({ seq: this.stops.map((s) => s.id), times: r.times, result: r.result, sides: r.sides }, this.useOut);
      this.useStale.of(this.host.plan());
    } catch (e) {
      this.useOut.dataset.state = 'failed';
      this.useOut.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.using = false;
      this.useBtn.disabled = !this.last?.result.ok;
      const p = this.pending;
      this.pending = null;
      if (p && !this.busy && !this.searching) void this.runNow(p.loud);
    }
  }

  // -- Output ---------------------------------------------------------------------

  private render(r: ChainMsg): void {
    const seq = this.stops.map((s) => s.id);
    if (r.result.legs.length !== seq.length - 1) return;
    const cap = Number(this.budget.value) * 1e3;
    const res = r.result;
    const map = chainSvg({ seq, names: seq.map(nameOf), times: r.times, states: res.states, result: res, muSun: SUN.gm });
    const cards = res.flybys.map((f, k) => {
      const v = verdict(f);
      const alt = Number.isFinite(f.rpPowered) ? fromSurface(f.rpPowered - f.radius, f.body) : '—';
      const title = `<div class="pl-card-title">Flyby ${k + 1}: ${esc(nameOf(f.body))}, ${fmtDay(f.t)}</div>`;
      if (!Number.isFinite(f.vInfInMag) || !Number.isFinite(f.vInfOutMag)) {
        return `<div class="pl-flyby-card" data-body="${esc(f.body)}" data-verdict="none">${title}<div class="pl-fail">No close-up: a leg next to this flyby has no solution (see the leg table).</div></div>`;
      }
      return `<div class="pl-flyby-card" data-body="${esc(f.body)}" data-verdict="${v}">` + title + flybySvg(f, muOf(f.body), nameOf(f.body)) +
        `<div class="pl-verdict" style="color:${VERDICT_COLOR[v]}">${esc(VERDICT_TEXT[v])}</div>` +
        `<dl class="pl-kv"><dt>Closest approach (altitude)</dt><dd>${esc(alt)}</dd>` +
        `<dt>Lowest safe altitude</dt><dd>${esc(fromSurface(f.minRadius - f.radius, f.body))}</dd>` +
        `<dt>Turn needed</dt><dd>${(f.turnAngle * DEG).toFixed(1)}°</dd>` +
        `<dt>Most turn a free flyby gives at the lowest safe altitude</dt><dd>${(maxTurnAt(f) * DEG).toFixed(1)}°</dd>` +
        `<dt>Speed mismatch (v∞ out − in)</dt><dd>${f.mismatch.toFixed(0)} m/s</dd>` +
        `<dt>Periapsis burn (powered flyby)</dt><dd>${f.periapsisDv.toFixed(0)} m/s</dd>` +
        `</dl>` +
        (res.legs[k + 1]?.resonant ? `<div class="hint pl-card-res">Sends the spacecraft on ${esc(res.legs[k + 1].resonant!.ratio === 'half' ? 'a half-period return' : `a ${res.legs[k + 1].resonant!.ratio} resonant orbit`)}: v∞ turned to pump ${(res.legs[k + 1].resonant!.pump * DEG).toFixed(1)}°, crank ${(res.legs[k + 1].resonant!.crank * DEG).toFixed(0)}°.</div>` : '') +
        `</div>`;
    }).join('');
    // Unchanged drawing (a scan or budget re-render of the same dates): keep the nodes, so the page does not
    // swap out what a reader (or a test) is looking at.
    const html = `<div class="pl-map-wrap">${map}</div>${cards ? `<div class="pl-cards">${cards}</div>` : ''}`;
    if (html !== this.visualHtml) {
      this.visual.innerHTML = html;
      this.visualHtml = html;
    }
    this.result.innerHTML = chainTable(seq, r.times, res, r.ms, r.evaluations, cap);
    const sides: ChainSide[] = res.flybys.map((f, i) => ({ body: f.body, next: res.flybys[i + 1]?.body ?? seq[seq.length - 1], theta: r.sides[i] }));
    this.host.setChainSides(sides);
    this.useBtn.disabled = this.using || !res.ok;
    if (sides.length) this.result.append(el('div', { className: 'hint', textContent: `Pass sides toward the next body (Refine, and “Aim for a flyby…” in the Burn window, offer them under Pass): ${sides.map((s) => `${nameOf(s.body)} ${s.theta.toFixed(1)}°`).join(', ')}.` }));
  }
}

/** Append a measurement, keeping the last 300. */
function keep(a: number[], v: number): void {
  a.push(v);
  if (a.length > 300) a.shift();
}

function maxTurnAt(f: ChainResult['flybys'][number]): number {
  const mu = muOf(f.body);
  return 2 * Math.asin(1 / (1 + (f.minRadius * f.vInfInMag * f.vInfInMag) / mu));
}

/** The leg table's Transfer cell: angle and type, revolutions and branch, or the resonance's numbers. */
function legKind(l: ChainResult['legs'][number]): string {
  if (l.note) return `<b class="bad">${esc(l.note)}</b>`;
  const res = l.resonant;
  if (res) {
    const what = res.ratio === 'half' ? 'Half-period return (π, far side)' : `${esc(res.ratio)} resonant return (${l.revs} rev${l.revs === 1 ? '' : 's'}, 2π)`;
    return `${what}<br><small>v∞ ${(res.vInf / 1e3).toFixed(2)} km/s held, pump ${(res.pump * DEG).toFixed(1)}°, crank ${(res.crank * DEG).toFixed(0)}°, spacecraft period ${(res.scPeriod / DAY).toFixed(1)} d (body ${(res.bodyPeriod / DAY).toFixed(1)} d); misses the body by ${Math.round(res.returnError / 1e3).toLocaleString('en-US')} km at the return (its real orbit is not a fixed ellipse)</small>`;
  }
  if (!Number.isFinite(l.transferAngle)) return '—';
  const revs = l.revs > 0 ? `${l.revs} rev${l.revs > 1 ? 's' : ''} + ` : '';
  const branch = l.revs > 0 ? `, ${l.branch} branch` : '';
  return `${revs}${(l.transferAngle * DEG).toFixed(0)}° (${l.transferAngle < Math.PI ? 'Type I' : 'Type II'}${l.retrograde ? ', retrograde' : ''}${branch})`;
}

function chainTable(seq: string[], times: number[], r: ChainResult, ms: number, evals: number, cap: number): string {
  const within = r.totalDv <= cap;
  const legRows = r.legs.map((l, i) => `<tr data-leg="${i + 1}"><td>Leg ${i + 1}</td><td>${esc(nameOf(l.from))} → ${esc(nameOf(l.to))}</td><td>${fmtDay(l.t0)} → ${fmtDay(l.t1)}</td><td>${Math.round((l.t1 - l.t0) / DAY)} d</td><td>${legKind(l)}</td></tr>`).join('');
  const burns = [`<tr><td>Departure burn from a parking orbit at 200 km altitude around ${esc(nameOf(seq[0]))}</td><td>${kms(r.departureDv)}</td></tr>`,
    ...r.flybys.map((f) => `<tr><td>Periapsis burn at ${esc(nameOf(f.body))}</td><td>${kms(Math.abs(f.mismatch))}</td></tr>`),
    `<tr><td>Arrival at ${esc(nameOf(seq[seq.length - 1]))} (flyby, no capture)</td><td>${kms(r.arrivalDv)}</td></tr>`,
    `<tr class="pl-total"><td><b>Total</b> (budget ${(cap / 1e3).toFixed(1)} km/s)</td><td><b class="${within ? '' : 'bad'}">${kms(r.totalDv)}</b> ${within ? 'within budget' : 'over budget'}</td></tr>`].join('');
  const rows = r.flybys.map((f) => {
    const flag = f.poweredBelowSurface ? '<b class="bad">below the surface</b>' : f.poweredBelowMin ? '<b class="warnc">below the minimum altitude</b>' : 'ok';
    return `<tr><td>${esc(nameOf(f.body))}<br><small>${fmtDay(f.t)}</small></td><td>${(f.vInfInMag / 1e3).toFixed(2)} / ${(f.vInfOutMag / 1e3).toFixed(2)} km/s</td><td>${f.mismatch.toFixed(0)} m/s</td><td>${(f.turnAngle * DEG).toFixed(1)}°</td><td>${Number.isFinite(f.rpPowered) ? esc(fromCenter(f.rpPowered, f.body)) : '—'}<br><small>ballistic ${Number.isFinite(f.rpBallistic) ? esc(fromCenter(f.rpBallistic, f.body)) : '—'}</small></td><td>${flag}</td></tr>`;
  }).join('');
  return `<div class="${r.ok ? 'pl-ok' : 'pl-fail'}">${seq.map(nameOf).map(esc).join(' → ')}: departure C3 ${(r.c3 / 1e6).toFixed(2)} km²/s², arrival v∞ ${kms(r.arrivalVInf)}, Δv estimate ${kms(r.totalDv)}. ${evals > 1 ? `${evals.toLocaleString('en-US')} evaluations, ` : ''}${ms.toFixed(0)} ms.</div>` +
    `<table class="pl-table pl-legs"><tr><th>Leg</th><th>Route</th><th>Dates</th><th>Flight time</th><th>Transfer</th></tr>${legRows}</table>` +
    `<table class="pl-table pl-burns"><tr><th>Burn</th><th>Δv</th></tr>${burns}</table>` +
    (rows ? `<table class="pl-table"><tr><th>Flyby</th><th>v∞ in / out</th><th>Mismatch</th><th>Turn</th><th>Required periapsis</th><th>Check</th></tr>${rows}</table>` : '<div class="hint">No intermediate flybys (a direct leg).</div>') +
    `<div class="hint">Dates: ${times.map((t) => fmtDay(t)).join(', ')}. Mismatch: |v∞ out| − |v∞ in|, which a ballistic flyby cannot provide (powered-flyby periapsis burn in the Δv estimate). Required periapsis from the powered-flyby model; minimum altitudes are the top of the atmosphere.</div>`;
}
