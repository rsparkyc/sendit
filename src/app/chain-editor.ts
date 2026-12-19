/**
 * The planner's Flyby chain tab: build a body sequence from chips (no typing)
 * and tune its dates on one porkchop plot per leg (departure date across,
 * flight time up, a draggable dot, and a slider per axis for the keyboard).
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
import { CHAIN_SPAN, chainFloor, LEG_SPAN, LegPlot, plotWindow, slideWindow, type ColorMode, type Zoom } from './chain-plot';
import { el, esc } from './dom';
import { chainSvg, flybySvg, legReference, MIN_TOF_DAYS, nextDate, semiMajorAxis, tofRange, verdict, VERDICT_COLOR, VERDICT_TEXT, type PickBody } from './flyby-view';
import { assetChunkRange, BODIES, BODY_DATA, type Ephemeris } from './physics';
import { ChainSolver, dayTime, GridJob, minStopDeparture, nearestWithinBudget, resonantFlags, retime, setDeparture, setFlightTime, stretchedLeg, timeDay, type ChainResult, type ChainSpec, type LegGrid, type LegSpec, type LegType, type Resonance, type ReturnTimes } from './planning-layer';
import type { FromPlanner } from './protocol';
import { calendarToTdb, DAY, tdbToCalendar } from './time';
import { fromCenter, fromSurface } from './units';
import type { ChainSide } from './planner-ui';

const DEG = 180 / Math.PI;
type ChainMsg = Extract<FromPlanner, { type: 'chain' }>;

interface Host {
  /** A planner job is running (starting another would cancel it). */
  plannerBusy(): boolean;
  /** Build and keep the ephemeris over [ta, tb] until released. */
  requireEphemeris(ta: number, tb: number, onProgress: (missing: number, total: number) => void): { ready: Promise<void>; release: () => void };
  runChain(job: { seq: string[]; times: number[]; windowDays: number | null; legs: LegSpec[]; tofWindows?: [number, number][] }, span: number, quiet: boolean): Promise<ChainMsg | null>;
  setChainSides(sides: ChainSide[]): void;
  useChain(chain: { seq: string[]; times: number[]; result: ChainResult; sides: number[] }, out: HTMLElement, opts: { trims: boolean }): Promise<void>;
}

const dayStr = (t: number) => {
  const c = tdbToCalendar(t);
  return `${c.year}-${String(c.month).padStart(2, '0')}-${String(c.day).padStart(2, '0')}`;
};
const parseDay = (s: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  return m ? calendarToTdb({ year: +m[1], month: +m[2], day: +m[3], hour: 0, minute: 0, second: 0 }) : null;
};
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
const MAX_UNDO = 100;
/** A flyby farther out than this hardly turns: its distance is not worth a line, m. */
const FAR = 1e9;
const kms = (v: number) => (Number.isFinite(v) ? `${(v / 1e3).toFixed(2)} km/s` : '—');

/** A stop: body and absolute encounter time (s TDB). */
interface Stop { id: string; t: number }

function btn(text: string, onClick: () => void, cls = '', title = ''): HTMLButtonElement {
  const b = el('button', { className: `btn pl-btn ${cls}`, textContent: text, type: 'button', title: title || text, ariaLabel: title || text });
  b.onclick = onClick;
  return b;
}

/** One leg's panel: its plot and sliders, or a resonant leg's lines (no plot). */
interface Panel {
  root: HTMLElement;
  at: HTMLElement;
  info: HTMLElement;
  plot: { view: LegPlot; read: HTMLElement; dep: HTMLInputElement; tof: HTMLInputElement; depOut: HTMLElement; tofOut: HTMLElement; cheapest: HTMLButtonElement; hover: number | null; key: string; job: { key: string; run: GridJob } | null } | null;
}

export class ChainEditor {
  readonly root: HTMLElement;
  readonly result = el('div', { className: 'pl-result' });
  private readonly visual = el('div', { className: 'pl-chain-visual' });
  private readonly list = el('div', { className: 'pl-stops' });
  private readonly status = el('div', { className: 'hint pl-chain-status', role: 'status' });
  private readonly budget = el('input', { type: 'range', className: 'pl-range', min: '1', max: '30', step: '0.1', value: '10', title: 'Δv budget, km/s' });
  private readonly budgetOut = el('span', { className: 'pl-budget-out' });
  private readonly win = el('input', { type: 'range', className: 'pl-range', min: '10', max: '365', step: '5', value: '60', title: 'Range Search dates covers, ± days (around the departure date, and around the Hohmann time for a leg)' });
  private readonly winOut = el('span', { className: 'pl-budget-out' });
  private readonly key = el('div', { className: 'pl-plot-key' });
  private readonly legsBox = el('div', { className: 'pl-legplots' });
  private readonly undoBtn = btn('Undo', () => this.undo(), '', 'Undo the last change to the chain');
  private stops: Stop[];
  private legs: LegSpec[];
  private last: ChainMsg | null = null;
  private busy = false;
  private pending: { loud: boolean } | null = null;
  private dates: HTMLInputElement[] = [];
  private panels: Panel[] = [];
  private mode: ColorMode = 'chain';
  private zoom: Zoom = 'closer';
  /** Bottom of the plots' shared color scale, m/s; held while something is being dragged. */
  private floor: number | null = null;
  /** The leg being dragged (its plot or a slider): its axes stay put until the release. */
  private active = -1;
  private history: { stops: Stop[]; legs: LegSpec[] }[] = [];
  private readonly solver: ChainSolver;
  /** Dates the plots cover (1950 to 2100): the ephemeris builds quickly only where the shipped checkpoints are. */
  private readonly range: { from: number; to: number };
  /** Ephemeris held for the plots. */
  private cover: { ta: number; tb: number; ready: boolean; release: () => void } | null = null;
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
  /** Add correction trims before each encounter (#171), solved against the flight as flown. */
  private readonly useTrims = el('input', { type: 'checkbox', checked: true, title: 'Add correction trims before each encounter' });
  private readonly useBox = el('div', { className: 'pl-apply' },
    el('div', { className: 'sub', textContent: 'Use this chain' }),
    el('p', { className: 'hint', textContent: 'Inserts the departure burn, refines it to the first flyby at the chain\'s closest-approach altitude and pass side, then adds a burn two days after each flyby, corrected toward the next stop. Every burn is flown with a small execution error, so with correction trims on, each leg also gets midcourse trims of the spacecraft (early, midcourse and a few days before the encounter), each solved against the flight as flown. A leg counts only if the flight as flown passes on target. The plan changes once, at the end; canceled, it stays as it was. A leg that fails stops the run, and the legs before it are applied.' }),
    el('label', { className: 'pl-check' }, this.useTrims, ' Add correction trims before each encounter'),
    el('div', { className: 'pl-row' }, this.useBtn),
    this.useOut);
  private using = false;
  /** Last HTML written to the drawing. */
  private visualHtml = '';

  constructor(private readonly host: Host, private readonly eph: Ephemeris) {
    const asset = assetChunkRange(eph.chunkSpan);
    this.range = { from: eph.chunkStart(asset.lo), to: eph.chunkStart(asset.hi + 1) - 1 };
    this.solver = new ChainSolver(eph.physics, BODY_DATA, this.range);
    const t0 = parseDay('2026-03-20')!;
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
    this.win.oninput = () => {
      this.winOut.textContent = `± ${this.win.value} days`;
    };
    this.winOut.textContent = `± ${this.win.value} days`;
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
      return { box: el('div', { className: 'pl-field pl-choice' }, el('span', { textContent: label }), el('div', { className: 'pl-row' }, ...bs)) };
    };
    const mode = choice<ColorMode>('Color shows', [['chain', 'Whole chain Δv'], ['leg', 'This leg only']], () => this.mode, (v) => {
      this.mode = v;
      this.renderKey();
      this.draw();
    });
    const zoom = choice<Zoom>('Zoom', [['wide', 'Wide'], ['closer', 'Closer'], ['close', 'Close']], () => this.zoom, (v) => {
      this.zoom = v;
      this.resetWindows();
      this.draw();
    });
    this.undoBtn.disabled = true;
    this.syncBudget();
    this.renderStops();
    this.renderKey();
    this.root = el('div', { className: 'pl-chain' },
      el('p', { className: 'blurb', textContent: 'Pick the bodies in order (departure, flybys, arrival), then drag the dot in a leg\'s plot or use the sliders under it. Up and down changes that leg\'s flight time, and later stops move along. Left and right moves the launch on the first leg; on a later leg it moves that flyby\'s date by making the leg before it longer or shorter. The dashed line marks the same arrival date.' }),
      this.list,
      chips,
      el('div', { className: 'pl-chain-bar' },
        el('label', { className: 'pl-field' }, el('span', { textContent: 'Δv budget (total of all burns)' }), el('div', { className: 'pl-slider-row' }, this.budget, this.budgetOut)),
        mode.box, zoom.box,
        el('label', { className: 'pl-field' }, el('span', { textContent: 'Search range (departure date, flight time around Hohmann)' }), el('div', { className: 'pl-slider-row' }, this.win, this.winOut)),
        el('div', { className: 'pl-row' },
          btn('Check these dates', () => this.request(true), 'primary'),
          btn('Search dates', () => void this.search(), '', 'Search dates: find the cheapest dates within the search range'),
          btn('Snap to budget', () => this.snap(), '', 'Snap to budget: move to the nearest dates within the Δv budget in any of the plots'),
          this.undoBtn)),
      this.status,
      this.key,
      this.legsBox,
      el('div', { className: 'pl-chain-out' }, this.visual, this.result, this.useBox),
      el('p', { className: 'pl-warn', textContent: 'Plausibility check only: planet-center to planet-center Lambert legs (zero or more complete revolutions), and resonant returns to the same body modeled on the v∞ sphere (two-body arcs; the return date follows from the body). Deep-space maneuvers are not considered; refine any chain in the Transfer and Target flyby tabs.' }));
    new ResizeObserver(() => this.draw()).observe(this.legsBox);
    this.useBox.style.display = 'none';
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
    t.forEach((x, i) => {
      this.stops[i].t = x;
    });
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
    this.setTimes(setFlightTime(this.times, resonantFlags(this.legs), i - 1, tof, MIN_TOF, this.returns()));
  }

  /** Leg i (1-based) leaves at t: the launch moves, or the leg before it is stretched (planning/chain-grid.ts). */
  private setDep(i: number, t: number): void {
    this.setTimes(setDeparture(this.times, resonantFlags(this.legs), i - 1, t, MIN_TOF, this.returns()));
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
    this.legs.splice(Math.max(0, i - 1), 1);
    if (i > 0 && i < this.stops.length) {
      // The merged leg starts at its Hohmann time; legs after it keep their flight times.
      tofs.splice(i - 1, 2, Math.max(30 * DAY, this.legRef(i)));
      for (let j = i; j < this.stops.length; j++) this.stops[j].t = this.stops[j - 1].t + tofs[j - 1];
    }
    this.changed();
  }

  /** A resonant leg needs the same body at both ends and an incoming leg; otherwise it goes back to a plain leg. */
  private dropBadResonances(): void {
    this.legs.forEach((l, k) => {
      if (l.resonance && !this.resonantAllowed(k + 1)) this.legs[k] = { type: 'auto' };
    });
  }

  /** Leg i (1-based) may be resonant. */
  private resonantAllowed(i: number): boolean {
    return i >= 2 && this.stops[i - 1].id === this.stops[i].id;
  }

  /** The sequence, a leg's settings or a typed date changed: rebuild the panels around the new dates. */
  private changed(): void {
    this.dropBadResonances();
    this.settleReturns();
    // The last result is for another chain: "Use this chain" waits for the next one.
    this.last = null;
    this.useBox.style.display = 'none';
    this.renderStops();
    this.request();
    this.draw();
  }

  /** Dates moved (a drag, a slider): update in place. */
  private moved(): void {
    this.syncDates();
    this.request();
    this.draw();
  }

  private renderStops(): void {
    const n = this.stops.length;
    this.dates = [];
    const rows: HTMLElement[] = [];
    this.stops.forEach((s, i) => {
      const sel = el('select', { className: 'pl-input', title: `Stop ${i + 1} body` });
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
      const date = el('input', { type: 'date', className: 'pl-input', title: `Stop ${i + 1} date`, value: dayStr(this.time(i)) });
      date.disabled = derived;
      date.onchange = () => {
        const t = parseDay(date.value);
        if (t === null) return;
        if (i > 0 && !(t - this.time(i - 1) >= MIN_TOF)) {
          date.value = dayStr(this.time(i));
          this.status.textContent = `Stop ${i + 1} must come at least ${MIN_TOF_DAYS} days after stop ${i}.`;
          return;
        }
        this.remember();
        if (i === 0) this.setDep(1, t);
        else this.setTof(i, t - this.time(i - 1));
        this.changed();
      };
      this.dates.push(date);
      const role = i === 0 ? 'Depart' : i === n - 1 ? 'Arrive' : 'Flyby';
      const rm = btn('✕', () => this.removeStop(i), 'pl-rm', `Remove stop ${i + 1}`);
      rm.disabled = n <= 2;
      rows.push(el('div', { className: 'pl-stop', dataset: { stop: String(i + 1) } },
        el('span', { className: 'pl-stop-n', textContent: `${i + 1}. ${role}` }), sel, rm,
        date));
    });
    this.list.replaceChildren(...rows);
    this.active = -1;
    this.panels = this.legs.map((_, k) => this.legPanel(k + 1));
    this.legsBox.replaceChildren(...this.panels.map((p) => p.root));
    this.resetWindows();
    this.syncDates();
  }

  /** Center every plot on its dot at the current zoom. */
  private resetWindows(): void {
    this.panels.forEach((p, k) => {
      if (p.plot) p.plot.view.win = plotWindow(timeDay(this.time(k)), (this.time(k + 1) - this.time(k)) / DAY, this.legRef(k + 1) / DAY, this.zoom, MIN_TOF_DAYS);
    });
  }

  /** Leg i's panel (1-based): what happens where it starts, its settings, and its plot with a slider per axis. */
  private legPanel(i: number): Panel {
    const at = el('div', { className: 'pl-leg-at' });
    const info = el('div', { className: 'pl-leg-info' });
    const head = el('div', { className: 'pl-leg-head' }, el('div', { className: 'pl-card-title', textContent: `Leg ${i}: ${nameOf(this.stops[i - 1].id)} to ${nameOf(this.stops[i].id)}` }));
    const root = el('div', { className: 'pl-legplot-card', dataset: { leg: String(i), kind: this.legs[i - 1].resonance ? 'resonant' : 'plot' } }, head, at, this.legControls(i));
    if (this.legs[i - 1].resonance) {
      root.append(info, el('div', { className: 'hint', textContent: 'No plot: the resonance sets this leg\'s flight time, so it cannot be made longer or shorter. Move its flyby date with the leg before it. Moving the flyby after it moves this whole leg, and the leg before it changes length.' }));
      return { root, at, info, plot: null };
    }
    const k = i - 1;
    const read = el('div', { className: 'pl-leg-read' });
    const cheapest = btn('Go to cheapest', () => {
      const v = this.panels[k].plot!.view;
      const c = v.cheapest();
      if (c >= 0) this.goTo(k, v.grid!, c);
    }, '', `Go to the cheapest flyable dates in the plot of leg ${i}`);
    head.append(cheapest);
    let begun = false;
    const begin = () => {
      if (begun) return;
      begun = true;
      this.remember();
      this.active = k;
    };
    const end = () => {
      begun = false;
      this.active = -1;
      this.draw();
    };
    const view = new LegPlot(i, plotWindow(0, 100, 100, this.zoom, MIN_TOF_DAYS), {
      start: begin,
      move: (dep, tof) => this.place(k, dep, tof),
      end,
      hover: (c) => {
        this.panels[k].plot!.hover = c;
        this.readout(k);
      },
    });
    const slider = (label: string, title: string, set: (days: number) => void) => {
      const s = el('input', { type: 'range', className: 'pl-range', step: '1', title, ariaLabel: title });
      const out = el('span', { className: 'pl-leg-out' });
      s.oninput = () => {
        begin();
        set(Number(s.value));
      };
      s.onchange = end;
      root.append(el('div', { className: 'pl-leg-slider' }, el('span', { textContent: label }), s, out));
      return { s, out };
    };
    root.append(view.canvas, read);
    // A slider moves by whole days from where the dot is, so a time of day found by a search is kept.
    const dep = slider(i === 1 ? 'Departure' : 'Flyby date', i === 1 ? 'Departure date slider' : `Leg ${i} flyby date slider`, (v) => this.place(k, this.time(k) + (v - Math.round(timeDay(this.time(k)))) * DAY, null));
    const tof = slider('Flight time', `Leg ${i} flight time slider`, (v) => {
      const now = this.time(k + 1) - this.time(k);
      this.place(k, null, now + (v - Math.round(now / DAY)) * DAY);
    });
    root.append(info);
    return { root, at, info, plot: { view, read, dep: dep.s, depOut: dep.out, tof: tof.s, tofOut: tof.out, cheapest, hover: null, key: '', job: null } };
  }

  /** Move leg k's (0-based) dot; null leaves that axis alone. */
  private place(k: number, dep: number | null, tof: number | null): void {
    if (dep !== null && dep !== this.time(k)) this.setDep(k + 1, dep);
    if (tof !== null && tof !== this.time(k + 1) - this.time(k)) this.setTof(k + 1, tof);
    this.moved();
  }

  /** Put leg k's dot on a cell of its grid. */
  private goTo(k: number, g: LegGrid, c: number): void {
    this.remember();
    const i = c % g.win.nx;
    this.place(k, dayTime(g.win.x0 + i * g.win.sx), (g.win.y0 + ((c - i) / g.win.nx) * g.win.sy) * DAY);
  }

  private syncDates(): void {
    this.dates.forEach((d, j) => {
      d.value = dayStr(this.time(j));
    });
    this.panels.forEach((p, k) => {
      p.info.textContent = this.legText(k + 1);
    });
  }

  /** Leg i's settings (1-based): way round, revolutions and branch, or resonance and crank. */
  private legControls(i: number): HTMLElement {
    const leg = this.legs[i - 1];
    const refresh = () => this.changed();
    const way = el('select', { className: 'pl-input', title: `Leg ${i} way round` });
    const ways: [string, string][] = [['auto', 'Prograde (auto)'], ['short', 'Short way, Type I (< 180°)'], ['long', 'Long way, Type II (> 180°)']];
    if (this.resonantAllowed(i)) ways.push(['resonant', 'Resonant return (same body)']);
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
      const ratio = el('select', { className: 'pl-input', title: `Leg ${i} resonance` });
      for (const r of RATIOS) ratio.append(el('option', { value: r, textContent: r === 'half' ? 'Half a period (far side)' : `${r} (${r.split(':')[0]} body periods, ${r.split(':')[1]} spacecraft rev${r.split(':')[1] === '1' ? '' : 's'})` }));
      ratio.value = ratioOf(leg.resonance);
      ratio.onchange = () => {
        this.remember();
        leg.resonance = resonanceOf(ratio.value);
        refresh();
      };
      controls.push(ratio);
      if (leg.resonance === 'half') {
        const side = el('select', { className: 'pl-input', title: `Leg ${i} out of plane side` });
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
      const revs = el('select', { className: 'pl-input', title: `Leg ${i} revolutions` });
      for (let k = 0; k <= MAX_REVS; k++) revs.append(el('option', { value: String(k), textContent: k === 0 ? '0 revolutions' : `${k} full revolution${k > 1 ? 's' : ''}` }));
      revs.value = String(leg.revs ?? 0);
      revs.onchange = () => {
        this.remember();
        leg.revs = Number(revs.value);
        refresh();
      };
      controls.push(revs);
      if ((leg.revs ?? 0) > 0) {
        const br = el('select', { className: 'pl-input', title: `Leg ${i} branch` });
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
    if (!now || plots.some((p) => !p.view.grid || p.job)) {
      this.status.textContent = 'The plots are still being drawn: try again in a moment.';
      return;
    }
    const b = nearestWithinBudget(plots.map((p) => p.view.grid!), this.times, cap);
    if (!b) {
      this.status.textContent = 'No dates in these plots bring the chain within the budget with every flyby high enough. Try a wider zoom, Search dates, a bigger budget or another sequence.';
      return;
    }
    this.goTo(b.leg, this.panels[b.leg].plot!.view.grid!, b.cell);
    this.status.textContent = `Moved leg ${b.leg + 1} (${nameOf(this.stops[b.leg].id)} → ${nameOf(this.stops[b.leg + 1].id)}) to leave on ${dayStr(this.time(b.leg))} and fly for ${Math.round((this.time(b.leg + 1) - this.time(b.leg)) / DAY)} days.`;
  }

  // -- Plots ------------------------------------------------------------------------

  /** The tab is shown: hold the ephemeris the plots need and draw them. */
  show(): void {
    this.visible = true;
    // A first result for the starting chain, unless that would cancel a job started in another tab.
    if (!this.last && !this.host.plannerBusy()) this.request();
    this.draw();
  }

  hide(): void {
    this.visible = false;
    this.cover?.release();
    this.cover = null;
    this.dropJobs();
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

  /** The chain at its dates, from the page's ephemeris; null while that is loading or past its range. */
  private local(): ChainResult | null {
    const t = this.times;
    return this.cover?.ready && t[0] >= this.range.from && t[t.length - 1] <= this.range.to ? this.solver.chain(this.spec, t) : null;
  }

  private dotCost(r = this.local()): { total: number; flyable: boolean } | null {
    return r && { total: r.ok ? r.totalDv : NaN, flyable: r.ok && !r.flybys.some((f) => f.poweredBelowMin) };
  }

  /** Dates any plot can ask for: its own axes, then every later leg after its latest arrival. */
  private span(): { ta: number; tb: number } {
    const t = this.times;
    let ta = t[0];
    let tb = t[t.length - 1];
    this.panels.forEach((p, k) => {
      if (!p.plot) return;
      const w = p.plot.view.win;
      const x1 = dayTime(w.x0 + (w.nx - 1) * w.sx);
      // Resonant legs before a plot start as much earlier than its axis as they take.
      const before = t[k] - t[stretchedLeg(resonantFlags(this.legs), k) + 1];
      ta = Math.min(ta, dayTime(w.x0) - before);
      tb = Math.max(tb, x1 + (w.y0 + (w.ny - 1) * w.sy) * DAY + (t[t.length - 1] - t[k + 1]));
    });
    // Solving a return date looks past it, and the half period of an elliptical orbit varies.
    const slack = this.legs.reduce((a, l, k) => (l.resonance ? a + 0.3 * (t[k + 1] - t[k]) : a), 0);
    return { ta: Math.max(this.range.from, ta - slack), tb: Math.min(this.range.to, tb + slack) };
  }

  /** True when the page holds the ephemeris for [ta, tb]; otherwise asks for it and draws again once it is there. */
  private covered(ta: number, tb: number): boolean {
    const c = this.cover;
    if (c && c.ta <= ta && c.tb >= tb) return c.ready;
    const within = (t: number) => Math.max(this.range.from, Math.min(this.range.to, t));
    const next = { ta: within(ta - COVER_MARGIN), tb: within(tb + COVER_MARGIN), ready: false, release: () => {} };
    const req = this.host.requireEphemeris(next.ta, next.tb, (missing, total) => {
      if (this.cover === next && missing > 0) this.setNote(`Loading planet positions: ${total - missing} of ${total}`);
    });
    next.release = req.release;
    c?.release();
    this.cover = next;
    this.dropJobs();
    if (this.eph.coversRange(next.ta, next.tb)) next.ready = true;
    else {
      void req.ready.then(() => {
        if (this.cover !== next) return;
        next.ready = true;
        this.setNote('');
        // Returns placed by their period alone get their exact dates now.
        if (this.settleReturns()) this.moved();
        this.draw();
      });
    }
    return next.ready;
  }

  /** Grids half computed may need dates no longer held: start them over. */
  private dropJobs(): void {
    for (const p of this.panels) if (p.plot) p.plot.job = null;
  }

  private setNote(text: string): void {
    for (const p of this.panels) if (p.plot) p.plot.read.textContent = text || 'Drag the dot, or point anywhere to read values.';
  }

  /** What leg k's grid depends on: everything but its own dot, so dragging in a plot leaves its picture alone. */
  private gridKey(k: number): string {
    const t = this.times;
    const w = this.panels[k].plot!.view.win;
    const fixed = k === 0 ? [] : t.slice(0, stretchedLeg(resonantFlags(this.legs), k) + 1);
    const tofs = t.slice(k + 2).map((x, i) => (this.legs[k + 1 + i].resonance ? 0 : x - t[k + 1 + i]));
    return JSON.stringify([this.spec, w, fixed, tofs]);
  }

  private frame(): void {
    const t0 = performance.now();
    this.panels.forEach((p, k) => {
      if (p.plot && k !== this.active) p.plot.view.win = slideWindow(p.plot.view.win, timeDay(this.time(k)), (this.time(k + 1) - this.time(k)) / DAY, MIN_TOF_DAYS);
    });
    const { ta, tb } = this.span();
    const ready = this.covered(ta, tb);
    let left = false;
    if (ready) {
      this.solver.trim();
      left = this.compute(t0 + FRAME_MS);
    }
    const res = this.local();
    const dot = this.dotCost(res) ?? { total: NaN, flyable: false };
    const grids = this.panels.flatMap((p) => (p.plot?.view.grid ? [p.plot.view.grid] : []));
    // One scale for all plots, held during a drag and until every plot is up to date.
    if ((this.active < 0 && !left) || this.floor === null) {
      const f = chainFloor(grids);
      if (f !== this.floor) {
        this.floor = f;
        this.renderKey();
      }
    }
    const style = { mode: this.mode, budget: Number(this.budget.value) * 1e3, floor: this.floor };
    this.panels.forEach((p, k) => {
      this.panelText(k, res);
      if (!p.plot) return;
      p.plot.view.draw({ dep: this.time(k), tof: this.time(k + 1) - this.time(k), ...dot }, style);
      p.plot.cheapest.disabled = p.plot.view.cheapest() < 0;
      this.syncSliders(k);
      if (ready) this.readout(k);
    });
    this.legsBox.dataset.state = ready && !left ? 'ready' : 'busy';
    const t1 = performance.now();
    keep(this.timing.frames, t1 - t0);
    if (left) this.draw();
    else if (ready) {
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
      p.job ??= { key, run: new GridJob(this.solver, { seq: this.stops.map((s) => s.id), legs: this.legs.map((l) => ({ ...l })) }, this.times, k, p.view.win, this.eph.physics.gm, { minTof: MIN_TOF }) };
      if (!p.job.run.step(() => performance.now() >= deadline)) return true;
      p.view.grid = p.job.run.grid;
      p.key = p.job.key;
      p.job = null;
      this.turn++;
      done = p.key === key ? done + 1 : 0;
      if (performance.now() >= deadline) return this.panels.some((q, i) => q.plot && (q.plot.job || q.plot.key !== this.gridKey(i)));
    }
    return false;
  }

  private syncSliders(k: number): void {
    const p = this.panels[k].plot!;
    const w = p.view.win;
    const t = this.times;
    const set = (s: HTMLInputElement, lo: number, hi: number, v: number, text: string, out: HTMLElement) => {
      s.min = String(lo);
      s.max = String(hi);
      s.value = String(v);
      s.setAttribute('aria-valuetext', text);
      out.textContent = text;
    };
    const first = this.cover?.ready ? timeDay(minStopDeparture(t, resonantFlags(this.legs), k, MIN_TOF, this.returns())) : -Infinity;
    const tof = Math.round((t[k + 1] - t[k]) / DAY);
    set(p.dep, Math.max(w.x0, Math.ceil(first)), w.x0 + (w.nx - 1) * w.sx, Math.round(timeDay(t[k])), dayStr(t[k]), p.depOut);
    set(p.tof, w.y0, w.y0 + (w.ny - 1) * w.sy, tof, `${tof} days`, p.tofOut);
  }

  /** What happens where leg k starts: the launch, or the flyby and whether it can be flown. */
  private panelText(k: number, r: ChainResult | null): void {
    const name = esc(nameOf(this.stops[k].id));
    const date = dayStr(this.time(k));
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

  /** The values under the pointer in leg k's plot. */
  private readout(k: number): void {
    const p = this.panels[k].plot!;
    const g = p.view.grid;
    const c = p.hover === null ? -1 : p.view.gridCell(p.hover);
    if (!g || c < 0) {
      if (g) p.read.textContent = 'Drag the dot, or point anywhere to read values.';
      return;
    }
    const i = c % g.win.nx;
    const x = dayTime(g.win.x0 + i * g.win.sx);
    const days = g.win.y0 + ((c - i) / g.win.nx) * g.win.sy;
    const total = Number.isFinite(g.total[c]) ? `chain ${kms(g.total[c])}${g.low[c] ? ', a flyby is too low' : ''}` : 'no chain for these dates';
    p.read.textContent = `Leave ${dayStr(x)}, ${days} days, arrive ${dayStr(x + days * DAY)}: ${total}${this.mode === 'leg' && Number.isFinite(g.vOut[c]) ? `; leaves at v∞ ${kms(g.vOut[c])}` : ''}`;
  }

  private renderKey(): void {
    const chain = this.mode === 'chain';
    const lo = this.floor === null ? null : this.floor / 1e3;
    const item = (cls: string, text: string) => `<span><i class="pl-sw ${cls}"></i>${text}</span>`;
    this.key.innerHTML = `<span>${chain ? `Whole chain ${lo === null ? '' : lo.toFixed(1)}` : 'v∞ leaving: lowest in the plot'}<i class="pl-ramp"></i>${chain ? (lo === null ? 'km/s' : `${(lo + CHAIN_SPAN / 1e3).toFixed(1)} km/s or more`) : `${LEG_SPAN / 1e3} km/s more`}</span>` +
      item('in', 'Within budget and flyable') + item('low', 'A flyby is too low') + '<span><b class="pl-x">✕</b> Cheapest in this plot</span>' + item('arr', 'Same arrival date') +
      (chain ? '' : item('match', 'v∞ in equals v∞ out: a free flyby if the turn fits'));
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
    if (!this.using) this.useOut.replaceChildren();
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
    const { job, span } = this.job(Number(this.win.value));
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
    try {
      await this.host.useChain({ seq: this.stops.map((s) => s.id), times: r.times, result: r.result, sides: r.sides }, this.useOut, { trims: this.useTrims.checked });
    } catch (e) {
      this.useOut.dataset.state = 'failed';
      this.useOut.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.using = false;
      this.useBtn.disabled = false;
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
      const title = `<div class="pl-card-title">Flyby ${k + 1}: ${esc(nameOf(f.body))}, ${dayStr(f.t)}</div>`;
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
    this.useBox.style.display = res.ok ? '' : 'none';
    if (sides.length) this.result.append(el('div', { className: 'hint', textContent: `Pass sides toward the next body (Refine and Target flyby offer them under Pass): ${sides.map((s) => `${nameOf(s.body)} ${s.theta.toFixed(1)}°`).join(', ')}.` }));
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
  const legRows = r.legs.map((l, i) => `<tr data-leg="${i + 1}"><td>Leg ${i + 1}</td><td>${esc(nameOf(l.from))} → ${esc(nameOf(l.to))}</td><td>${dayStr(l.t0)} → ${dayStr(l.t1)}</td><td>${Math.round((l.t1 - l.t0) / DAY)} d</td><td>${legKind(l)}</td></tr>`).join('');
  const burns = [`<tr><td>Departure burn from a parking orbit at 200 km altitude around ${esc(nameOf(seq[0]))}</td><td>${kms(r.departureDv)}</td></tr>`,
    ...r.flybys.map((f) => `<tr><td>Periapsis burn at ${esc(nameOf(f.body))}</td><td>${kms(Math.abs(f.mismatch))}</td></tr>`),
    `<tr><td>Arrival at ${esc(nameOf(seq[seq.length - 1]))} (flyby, no capture)</td><td>${kms(r.arrivalDv)}</td></tr>`,
    `<tr class="pl-total"><td><b>Total</b> (budget ${(cap / 1e3).toFixed(1)} km/s)</td><td><b class="${within ? '' : 'bad'}">${kms(r.totalDv)}</b> ${within ? 'within budget' : 'over budget'}</td></tr>`].join('');
  const rows = r.flybys.map((f) => {
    const flag = f.poweredBelowSurface ? '<b class="bad">below the surface</b>' : f.poweredBelowMin ? '<b class="warnc">below the minimum altitude</b>' : 'ok';
    return `<tr><td>${esc(nameOf(f.body))}<br><small>${dayStr(f.t)}</small></td><td>${(f.vInfInMag / 1e3).toFixed(2)} / ${(f.vInfOutMag / 1e3).toFixed(2)} km/s</td><td>${f.mismatch.toFixed(0)} m/s</td><td>${(f.turnAngle * DEG).toFixed(1)}°</td><td>${Number.isFinite(f.rpPowered) ? esc(fromCenter(f.rpPowered, f.body)) : '—'}<br><small>ballistic ${Number.isFinite(f.rpBallistic) ? esc(fromCenter(f.rpBallistic, f.body)) : '—'}</small></td><td>${flag}</td></tr>`;
  }).join('');
  return `<div class="${r.ok ? 'pl-ok' : 'pl-fail'}">${seq.map(nameOf).map(esc).join(' → ')}: departure C3 ${(r.c3 / 1e6).toFixed(2)} km²/s², arrival v∞ ${kms(r.arrivalVInf)}, Δv estimate ${kms(r.totalDv)}. ${evals > 1 ? `${evals.toLocaleString('en-US')} evaluations, ` : ''}${ms.toFixed(0)} ms.</div>` +
    `<table class="pl-table pl-legs"><tr><th>Leg</th><th>Route</th><th>Dates</th><th>Flight time</th><th>Transfer</th></tr>${legRows}</table>` +
    `<table class="pl-table pl-burns"><tr><th>Burn</th><th>Δv</th></tr>${burns}</table>` +
    (rows ? `<table class="pl-table"><tr><th>Flyby</th><th>v∞ in / out</th><th>Mismatch</th><th>Turn</th><th>Required periapsis</th><th>Check</th></tr>${rows}</table>` : '<div class="hint">No intermediate flybys (a direct leg).</div>') +
    `<div class="hint">Dates: ${times.map(dayStr).join(', ')}. Mismatch: |v∞ out| − |v∞ in|, which a ballistic flyby cannot provide (powered-flyby periapsis burn in the Δv estimate). Required periapsis from the powered-flyby model; minimum altitudes are the top of the atmosphere.</div>`;
}
