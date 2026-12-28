/**
 * The planner: a window over the map (layout.ts addWindow), which stays live
 * around it, with three tabs:
 *  - Transfer: porkchop heatmap with contours (porkchop-plot.ts), and a chosen
 *    transfer that stays chosen; from it, launch timing and
 *    azimuth into a plane containing the departure asymptote, an inserted
 *    departure node, and refinement by the corrector.
 *  - Flyby chain: plausibility check of a body sequence, flown by "Use this chain".
 *  - Correct course: the next correction, from what is known of the flight now (course-ui.ts).
 * The corrector (corrector.ts) also serves the Burn window's "Aim for a flyby…" (aim-tool.ts), planner open or not.
 * Everything it changes in the plan is an ordinary node (editor.replacePlan);
 * every closest approach it reports is measured in the scoring replay.
 *
 * Each tab is a scrolling part (what to look at first, the rest below or
 * folded away) over a footer that always shows: the numbers chosen and the
 * button that puts them in the plan. The plan can change under an open
 * planner: results say when they are for an earlier version of it (Stale), and
 * the burn being refined is followed to its new place (nodes.ts followBurn).
 *
 * Keys: fields and the window's own buttons keep theirs; every other shortcut
 * acts on the map, as it does from a docked panel. Escape leaves a field
 * first, then closes the window.
 */
import type { ChunkPool } from './chunk-pool';
import { el, esc, fillBodySelect, formatMet } from './dom';
import { addNode, addSeparation, followBurn } from './nodes';
import type { FeatureWindow, Layout } from './layout';
import { DAY_SLACK, dayAt, dayStart, fmtDay, fmtTime, otherTime, parseTime, plannerDate, timeMode, onTimeMode, setTimeMode, nextTimeMode, TIME_MODE_LABEL, setTimeEpoch } from './timefmt';
import type { Editor } from './editor';
import { findSite, geocentricLatitudeDeg, launchSite, type MissionPlan } from './mission-layer';
import { launchOf, missionById, siteRemoved, withLaunch, withLaunchRule } from './missions';
import { chainLegSteps, correctionTime, CORRECTION_GUESS_DV, declinationDeg, type ChainLegStep } from './chain-apply';
import type { ChainResult } from './planning-layer';
import { dvMagnitude, nodePrecision, nodesOf, removeNode } from './nodes';
import { assetChunkRange, BODIES, type Ephemeris } from './physics';
import { bodyRadius, convertText, distanceMode, fromCenter, fromSurface, onDistanceMode } from './units';
import { Canceled, PlannerClient } from './planner-client';
import { NumberField } from './number-field';
import { button, dayField, field2, fold, foldNote, FlybyDistance, pane, PassSidePicker, Progress, Stale, type ChainSide } from './planner-widgets';
import { CoursePane } from './course-ui';
import { Corrector } from './corrector';
import { AimTool } from './aim-tool';
import { withAim, type Aim } from './aims';
import { argMin, nearestSample, porkchopRequest, QUANTITIES, transferAt, transferPicture, transferType, vInfVector, type Grid, type Quantity, type Transfer } from './porkchop-view';
import { PLOT_HELP, PLOT_KEY, PorkchopPlot, type Landing, type PlotDot, type Preview } from './porkchop-plot';
import { inView, snapStep, WheelTurn, type AxisLimits, type PlotLimits, type PlotPoint, type PlotView, type Span } from './plot-zoom';
import type { FromPlanner, StageReport } from './protocol';
import { bestEstimate } from './ahead';
import { planningLevels } from './tracking';
import { nowT } from './flight';
import type { AppState, Store } from './store';
import { DAY, JULIAN_YEAR } from './time';
import { earliestDeparture, missionDeadline, suggestDates, transferBodies } from './porkchop-dates';
import { ChainEditor } from './chain-editor';
import type { ArrivalOrbit, LegSpec, Route, RoutePlanet, RouteQuery } from './planning-layer';
import { orbitText, type CaptureOrbit } from './capture-orbit';
import { defaultInclination, flownTolerance, launchOpportunities, type LaunchOpportunity } from './transfer';

const DEG = 180 / Math.PI;
/** Planner dates stay absolute, with MET alongside (timefmt.ts plannerDate). */
const fmtDate = (t: number) => plannerDate(t);
/** Smallest zoom: ranges of this many days on both axes. */
const ZOOM_FLOOR_DAYS = 4;
/** Widest range the wheel zooms out to on an axis: this long, or this many times the range the player set if that is more. */
const ZOOM_WIDEST = 6 * JULIAN_YEAR;
const ZOOM_WIDEST_TIMES = 2;
/** The wheel has come to rest: time to load what the range on screen still needs, ms. */
const SETTLE_MS = 150;
/** Transfers computed along each axis. */
const CELLS = 160;
/** Cells an arrow key moves the chosen transfer, alone and with Shift. */
const KEY_CELLS = [1, 10] as const;

/** All dates on a plot's axes, departures and arrivals. */
const rangeSpan = ({ x, y }: PlotView): Span => [Math.min(x[0], y[0]), Math.max(x[1], y[1])];
const flightDays = (t: { dep: number; arr: number }) => `${((t.arr - t.dep) / DAY).toFixed(0)} d`;

function stageTable(stages: StageReport[]): string {
  if (!stages.length) return '';
  return `<table class="pl-table"><tr><th>Stage</th><th>Result</th><th>B-plane miss</th><th>Time</th></tr>${stages
    .map((s) => `<tr><td>${esc(s.label)}</td><td>${s.converged ? 'converged' : '<b class="bad">not converged</b>'}</td><td>${Number.isFinite(s.miss) ? `${(s.miss / 1e3).toFixed(2)} km` : '—'}</td><td>${s.ms.toFixed(0)} ms</td></tr>`)
    .join('')}</table>`;
}

// ---------------------------------------------------------------------------

export class PlannerWindow {
  private readonly win: FeatureWindow;
  private shown = 'transfer';
  private readonly client: PlannerClient;
  private readonly tabs = new Map<string, { btn: HTMLButtonElement; pane: HTMLElement }>();
  private readonly progress: Progress;
  // Transfer tab.
  private readonly depSel = el('select', { className: 'ui-input', title: 'Departure body' });
  private readonly arrSel = el('select', { className: 'ui-input', title: 'Arrival body' });
  // Filled from the mission when the planner opens (suggestDates).
  private readonly depFrom = dayField('Depart from', 'Earliest departure', dayAt(2026, 9, 1), () => this.syncDates());
  private readonly depTo = dayField('to', 'Latest departure', dayAt(2026, 12, 31), () => this.syncDates());
  private readonly arrFrom = dayField('Arrive from', 'Earliest arrival', dayAt(2027, 6, 1), () => this.syncDates());
  private readonly arrTo = dayField('to', 'Latest arrival', dayAt(2027, 11, 1), () => this.syncDates());
  private readonly qSel = el('select', { className: 'ui-input', title: 'Quantity shown' });
  private readonly chart: PorkchopPlot;
  private readonly usage = el('div', { className: 'hint pl-usage' });
  /** The transfers computed. The plot may be showing other dates already, until those are. */
  private grid: Grid | null = null;
  /** The transfer chosen: it stays chosen, with its own dates and values, however the plot is zoomed. */
  private chosen: Transfer | null = null;
  /** The one chosen before the drag under way. */
  private before: Transfer | null = null;
  private readonly readout = el('div', { className: 'pl-readout' });
  private readonly status = el('div', { className: 'pl-status' });
  private readonly insertBtn = button('Insert departure burn', () => void this.insertDeparture(), 'primary');
  /** What inserting does to the launch, or why it cannot. */
  private readonly launchNote = el('div', { className: 'hint pl-launchnote' });
  private readonly launchFold = fold('Launch');
  private readonly datesFold = fold('Dates');
  private readonly refineBox = el('div', { className: 'pl-refine' });
  private readonly incIn: NumberField = new NumberField({
    label: 'Inclination', name: 'Parking orbit inclination, deg', buttons: 'Parking orbit inclination', unit: '°', digits: [1, 2], step: 0,
    limits: () => [0, 180],
    set: (v) => {
      this.incIn.setValue(v);
      this.proposeLaunch();
    },
  });
  private readonly opsBox = el('div', { className: 'pl-ops' });
  private readonly altIn = new FlybyDistance(500, () => this.departure?.body ?? this.arrSel.value);
  private readonly side = new PassSidePicker();
  private readonly result = el('div', { className: 'pl-result' });
  private readonly stale = new Stale(this.result);
  private chosenOp: LaunchOpportunity | null = null;
  /** The axes the plot was last computed for. */
  private computed: PlotView | null = null;
  /** Dates zooming stays within, set with a new chart (dateLimits). */
  private dates: Span = [-Infinity, Infinity];
  /** The plot being computed for a zoom; `loading`: waiting for planet positions first. */
  private zoomJob: { range: PlotView; loading: boolean } | null = null;
  private settle: ReturnType<typeof setTimeout> | undefined;
  private readonly computeBtn = button('Compute', () => void this.compute(), 'primary');
  private readonly minBtn = button('Select minimum', () => this.pickMin());
  private readonly refineBtn = button('Refine', () => void this.refine(), 'primary');
  private departure: { index: number; tArr: number; body: string } | null = null;
  /** Mission, liftoff and start the transfer dates were last suggested for (re-suggested on open when it changes). */
  private suggestedFor = '';
  /** Refine's corrector, and the Burn window's tool that uses it on a burn still ahead. */
  private readonly corrector: Corrector;
  readonly aim: AimTool;
  // Chain tab.
  private readonly chainUi: ChainEditor;
  // Correct course tab.
  readonly course: CoursePane;

  constructor(private readonly store: Store<AppState>, private readonly editor: Editor, private readonly eph: Ephemeris, private readonly pool: ChunkPool, layout: Layout, /** Have the map show a burn just put in the plan. */ readonly showBurn: (i: number) => void) {
    this.client = new PlannerClient(eph, pool, (plan) => planningLevels(plan, bestEstimate(store.get())));
    this.chainUi = new ChainEditor(this, eph);
    this.corrector = new Corrector(store, editor, {
      showBurn: (i) => this.showBurn(i),
      stageTable,
      correctCourse: (a) => {
        if (!this.isOpen) this.open('course');
        this.course.aimAt(a);
        this.tab('course');
      },
    });
    this.aim = new AimTool(store, this.corrector, this.client);
    this.course = new CoursePane(store, editor, {
      run: (job, ta, tb) => this.job(() => this.client.run(job, ta, tb, this.onProgress)),
      within: (p) => this.corrector.within(p),
      refusal: (p) => this.corrector.refusal(p),
      showBurn: (i) => this.showBurn(i),
      close: () => this.close(),
    });
    this.progress = new Progress(() => this.client.cancel());
    this.chart = new PorkchopPlot({
      name: 'transfer',
      label: 'Porkchop plot of the transfer: departure date across, arrival date up.',
      dotLabel: `Chosen transfer: left and right arrows change the departure date, up and down the arrival date, a cell of the plot at a time, ${KEY_CELLS[1]} cells with Shift`,
      x: { title: 'Departure date', kind: 'date' },
      y: { title: 'Arrival date', kind: 'date' },
      empty: 'Choose the bodies, then Compute.',
      limits: () => this.zoomLimits(),
      snap: (p) => this.snapTransfer(p),
      preview: (p) => this.preview(p),
      begin: () => { this.before = this.chosen; },
      place: (p) => {
        const t = this.transferOn(p);
        if (!t) return;
        this.chosen = t;
        this.showChosen();
      },
      end: (canceled) => {
        if (canceled) {
          this.chosen = this.before;
          this.showChosen();
        } else this.selected();
      },
      key: (dx, dy, big) => this.nudge(dx, dy, KEY_CELLS[big ? 1 : 0]),
      moved: () => {
        if (!this.chart.goal) return;
        this.setInputs(this.chart.goal);
        this.syncDot();
        this.refresh();
      },
    });
    fillBodySelect(this.depSel, (i) => BODIES[i].id);
    fillBodySelect(this.arrSel, (i) => BODIES[i].id);
    this.depSel.value = 'earth';
    this.arrSel.value = 'mars';
    for (const q of QUANTITIES) this.qSel.append(el('option', { value: q.id, textContent: `${q.label} (${q.unit})` }));
    this.qSel.onchange = () => this.syncPicture();
    // Other bodies, other timescales: new dates for the pair.
    for (const sel of [this.depSel, this.arrSel]) sel.addEventListener('change', () => { this.resetChart(); this.suggestDates(false); });

    const tabs = el('div', { className: 'pl-tabs', role: 'tablist' });
    const body = el('div', { className: 'pl-body' });
    const root = el('div', { className: 'pl-root' }, tabs, this.progress.root, body);
    const addTab = (id: string, label: string, pane: HTMLElement) => {
      const btn = el('button', { className: 'pl-tab', type: 'button', textContent: label });
      btn.onclick = () => this.tab(id);
      btn.setAttribute('role', 'tab');
      tabs.append(btn);
      pane.classList.add('pl-pane');
      body.append(pane);
      this.tabs.set(id, { btn, pane });
    };
    addTab('transfer', 'Transfer', this.transferPane());
    addTab('chain', 'Flyby chain', this.chainPane());
    addTab('course', 'Correct course', this.course.root);
    // A button pressed with the mouse gives the focus back to the window, so Space still means play; one reached with
    // the keyboard keeps its own Space and Enter.
    root.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button, summary');
      if (e.detail > 0 && b && !b.matches('.pl-grip') && b.contains(document.activeElement)) this.win.root.focus({ preventScroll: true });
    });
    root.addEventListener('keydown', (e) => {
      if ((e.key === ' ' || e.key === 'Enter') && (e.target as HTMLElement).closest('button, summary')) e.stopPropagation();
    });
    root.addEventListener('wheel', (e) => this.onWheel(e), { capture: true, passive: false });
    this.win = layout.addWindow('planner', 'Planner', root, {
      size: { w: 460, h: 740 },
      min: { w: 340, h: 300 },
      escape: (e) => this.escape(e),
      closed: () => this.chainUi.hide(),
    });
    this.win.root.classList.add('planner');
    store.subscribe((s, p) => this.changed(s, p));
    this.computeBtn.ariaLabel = 'Compute porkchop';
    this.showReadout();
    this.syncUse();
    this.tab('transfer');
  }

  /** The wheel anywhere in the window: scrolls it, or with Ctrl or ⌘ (or a pinch) zooms the plot under the pointer. */
  private readonly wheelTurn = new WheelTurn();
  private onWheel(e: WheelEvent): void {
    const plot = [this.chart, ...this.chainUi.plots].find((p) => p.view && p.root.contains(e.target as Node));
    const use = this.wheelTurn.use(e, !!plot);
    if (use === 'scroll') {
      if (this.wheelTurn.began) plot?.hint();
      return;
    }
    e.preventDefault();
    if (use === 'zoom') plot!.wheel(e);
  }

  /** The planner worker's Rust core counts (PlannerClient.core). */
  get coreStats(): PlannerClient['core'] {
    return this.client.core;
  }

  get isOpen(): boolean {
    return this.win.isOpen;
  }

  /** Tests only (window.sendit.setExact): plan with flights without burn execution errors. */
  setExact(on: boolean): void {
    this.client.setExact(on);
  }

  open(tab = 'transfer', node: number | null = null): void {
    const was = this.isOpen;
    this.win.open();
    if (this.datesKey() !== this.suggestedFor) this.suggestDates(true);
    if (!was) this.proposeLaunch(); // (Asked for again while open, e.g. on another tab: the launch chosen stays.)
    if (tab === 'course') this.course.reset(node);
    this.tab(tab);
    this.chart.draw();
  }

  /** Where the window is on screen, while open. */
  rect(): DOMRect | null {
    return this.isOpen ? this.win.root.getBoundingClientRect() : null;
  }

  close(): void {
    this.win.close();
  }

  /** What the suggested dates depend on. */
  private datesKey(): string {
    const { missionId, plan } = this.store.get();
    return `${missionId}|${plan.epoch}|${plan.start.kind === 'state' ? plan.start.center : 'launch'}`;
  }

  /** Escape in the window: a drag on a plot is given up, a text field is left, else the window closes. */
  private escape(e: KeyboardEvent): void {
    e.stopPropagation(); // not also the map's Escape (clear the selection)
    if ([this.chart, ...this.chainUi.plots].some((p) => p.cancel())) return;
    if ((e.target as HTMLElement).matches('input:not([type="range"], [type="checkbox"])')) this.win.root.focus({ preventScroll: true });
    else this.close();
  }

  /** The plan or the clock changed: keep what is shown true, whoever changed it. */
  private changed(s: AppState, p: AppState): void {
    if (s.missionId !== p.missionId) {
      this.resetChart();
      if (this.isOpen) this.suggestDates(true);
    } else if (s.plan !== p.plan) {
      const at = this.departure && followBurn(p.plan.burns, s.plan.burns, this.departure.index);
      if (this.departure) this.departure = at === null ? null : { ...this.departure, index: at };
      this.stale.check(s.plan);
      this.chainUi.planChanged(s.plan);
      if (this.isOpen) this.syncUse();
    }
    this.course.changed(s, p, this.isOpen && this.shown === 'course');
    if (!this.isOpen) return;
    // The launch proposed follows the site, and whether the flight has begun. (Its own liftoff time does not matter.)
    const site = (x: AppState) => `${x.missionId}|${launchOf(x.plan)?.site ?? x.plan.start.kind}|${x.now !== null}`;
    if (site(s) !== site(p)) this.proposeLaunch();
  }

  private tab(id: string): void {
    this.shown = id;
    for (const [k, t] of this.tabs) {
      t.pane.style.display = k === id ? '' : 'none';
      t.btn.setAttribute('aria-selected', String(k === id));
    }
    if (id === 'transfer') this.chart.draw();
    if (id === 'course') this.course.show();
    if (id === 'chain' && this.isOpen) this.chainUi.show();
    else this.chainUi.hide();
  }

  private async job<T>(f: () => Promise<T>): Promise<T | null> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof Canceled) {
        this.status.textContent = 'Canceled.';
        return null;
      }
      throw e;
    } finally {
      this.progress.hide();
    }
  }

  private onProgress = (label: string, done: number, total: number) => this.progress.show(label, done, total);

  // -- Transfer -------------------------------------------------------------

  private transferPane(): HTMLElement {
    const main = el('div', { className: 'pl-main' },
      el('div', { className: 'pl-route' },
        el('label', {}, el('span', { textContent: 'From' }), this.depSel),
        el('label', {}, el('span', { textContent: 'to' }), this.arrSel),
        this.computeBtn),
      this.chart.root,
      this.usage,
      el('div', { className: 'pl-row pl-quantity' }, this.qSel, this.minBtn),
      this.status);
    this.datesFold.append(
      el('div', { className: 'pl-days' }, ...[this.depFrom, this.depTo, this.arrFrom, this.arrTo].map((f) => f.root)),
      el('div', { className: 'pl-row' }, button('Suggest dates', () => this.suggestDates(true))));
    this.launchFold.append(el('div', { className: 'pl-days' }, this.incIn.root), this.opsBox);
    const legend = fold('Reading the plot', el('div', { className: 'hint' }, 'Each point is a transfer: leave on the date across, arrive on the date up. Dark is low (better); white lines join equal values of the quantity shown; faded cells are above the color range. The white dot is the transfer chosen. The orange dashed line is a 180° transfer: Type I below it, Type II above. '), el('div', { className: 'hint' }, `${PLOT_HELP} New dates are computed as you go; the transfer you chose stays chosen.`));
    this.refineBox.append(
      this.altIn.root, field2('Pass', this.side.select), this.side.angleField, this.refineBtn);
    return pane('pl-transfer', [main, el('div', { className: 'pl-side' }, this.datesFold, this.launchFold, legend)],
      [el('div', { className: 'pl-use' }, this.readout, this.launchNote, this.insertBtn, this.refineBox, this.result)]);
  }

  /** Other bodies or another mission: the chart, and what was chosen on it, no longer apply. */
  private resetChart(): void {
    if (this.zoomJob) this.client.cancel();
    this.dropZoomJob();
    this.departure = null;
    this.setGrid(null);
    this.chosen = null;
    this.chart.setHome(null);
    this.syncDot();
    this.stale.clear();
    this.showReadout();
    this.syncUse();
  }

  /** The footer's buttons follow the selection and what of it is in the plan. */
  private syncUse(): void {
    const sel = this.chosen !== null;
    const inPlan = this.departure !== null;
    this.minBtn.disabled = !this.grid;
    this.launchFold.hidden = !sel;
    this.launchNote.hidden = !sel || inPlan;
    this.insertBtn.hidden = inPlan;
    this.insertBtn.disabled = !sel || this.launchNote.classList.contains('pl-fail');
    this.refineBox.hidden = !inPlan;
  }

  /** The dates in one line, for when they are folded away. */
  private syncDates(): void {
    const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const my = (t: number) => fmtDay(t).replace(/^(\d+)-(\d+).*/, (_, y, m) => `${M[Number(m) - 1]} ${y}`);
    const range = (a: number, b: number) => (my(a) === my(b) ? my(a) : `${my(a)} – ${my(b)}`);
    foldNote(this.datesFold, `${range(this.depFrom.value, this.depTo.value)}, arrive ${range(this.arrFrom.value, this.arrTo.value)}`);
  }

  /** The dates on the axes as whole days in the fields: Compute takes what they show. */
  private setInputs({ x, y }: PlotView): void {
    [this.depFrom, this.depTo, this.arrFrom, this.arrTo].forEach((f, i) => f.setValue(dayStart([...x, ...y][i])));
    this.syncDates();
  }

  /**
   * Fill the date ranges from the mission profile and the current time
   * (porkchop-dates.ts): departures from liftoff, or from the view time when
   * that is on a later date and still inside the mission, around the next window, with
   * arrivals by the mission's time limit. `fromMission` also sets the bodies.
   */
  private suggestDates(fromMission: boolean): void {
    const s = this.store.get();
    this.suggestedFor = this.datesKey();
    const def = missionById(s.missionId)?.def ?? null;
    if (fromMission) {
      const tb = transferBodies(BODIES, def, s.plan);
      if (tb.departure) this.depSel.value = tb.departure;
      if (tb.arrival) this.arrSel.value = tb.arrival;
    }
    const deadline = missionDeadline(def, s.plan.epoch);
    const { t: earliest, fromView: fromNow } = earliestDeparture(s.plan.epoch, Math.max(s.t, nowT(s)), deadline);
    const sug = suggestDates(BODIES, this.depSel.value, this.arrSel.value, earliest, deadline);
    if (!sug) {
      this.status.textContent = 'No suggested dates: the porkchop is Sun-centered, so choose two different planets (or their moons).';
      return;
    }
    const [a, b, c, d] = sug.range;
    // (Until the midnight after it, unless it is one.)
    const end = (t: number) => t + DAY - DAY_SLACK - 1;
    this.setInputs({ x: [a, end(b)], y: [c, end(d)] });
    const name = (id: string) => BODIES.find((x) => x.id === id)?.name ?? id;
    const from = fromNow ? 'the current time' : 'liftoff';
    this.status.textContent = sug.window !== null
      ? `Dates suggested from ${from}${Number.isFinite(deadline) ? ' and the mission time limit' : ''}: the best ${name(this.depSel.value)} → ${name(this.arrSel.value)} window departs around ${fmtDay(sug.window)} (about ${Math.round(sug.tof / DAY)} d flight, two-body estimate). Compute to see it.`
      : `No ${name(this.depSel.value)} → ${name(this.arrSel.value)} transfer arrives within the mission time limit; dates start at ${from}.`;
  }

  private dropZoomJob(): void {
    clearTimeout(this.settle);
    this.zoomJob = null;
    this.computed = null;
    this.chart.note('');
  }

  /**
   * How far zooming goes. Dates: from liftoff, as the suggested dates do (from the clock, once the flight has
   * begun), to the mission's time limit, where the shipped ephemeris reaches (1950 to 2100). A player who set
   * departures before liftoff means to move it, so then there is no such start. What is on screen, and the range the
   * player set, are never outside.
   */
  private dateLimits(set: PlotView): Span {
    const s = this.store.get();
    const asset = assetChunkRange(this.eph.chunkSpan);
    const from = this.eph.chunkStart(asset.lo), to = this.eph.chunkStart(asset.hi + 1) - 1;
    const start = nowT(s);
    return [s.now === null && set.x[0] < dayStart(start) - DAY_SLACK ? from : Math.max(from, start), Math.min(to, missionDeadline(missionById(s.missionId)?.def ?? null, s.plan.epoch))];
  }

  private zoomLimits(): PlotLimits {
    const s = this.store.get();
    const now = this.chart.goal!;
    const set = this.chart.home!;
    const from = s.now === null ? this.dates[0] : Math.max(this.dates[0], nowT(s));
    const axis = (i: 'x' | 'y'): AxisLimits => ({
      lo: Math.min(from, set[i][0], now[i][0]),
      hi: Math.max(this.dates[1], set[i][1], now[i][1]),
      min: ZOOM_FLOOR_DAYS * DAY,
      max: Math.max(ZOOM_WIDEST, ZOOM_WIDEST_TIMES * (set[i][1] - set[i][0])),
    });
    return { x: axis('x'), y: axis('y') };
  }

  /**
   * Compute the range on screen, unless the plot already is of it. One at a time: a plot on its way is let finish (it
   * is right for its own dates, and quick), and the latest range follows. Planet positions that are not there yet are
   * only asked for once the wheel has come to rest (`settled`), and another planner job is never cut short for this.
   */
  private refresh(settled = false): void {
    clearTimeout(this.settle);
    const r = this.chart.goal;
    const own = this.zoomJob;
    if (!r || this.chart.frozen || r === this.computed || r === own?.range || (own && !own.loading)) return;
    const [ta, tb] = rangeSpan(r);
    if ((own || !this.client.busy) && (settled || this.eph.coversRange(ta, tb))) void this.recompute(r);
    else this.settle = setTimeout(() => this.refresh(true), SETTLE_MS);
  }

  private async recompute(r: PlotView): Promise<void> {
    const [ta, tb] = rangeSpan(r);
    const job = (this.zoomJob = { range: r, loading: !this.eph.coversRange(ta, tb) });
    const t0 = performance.now();
    const got = await this.client.run({ type: 'porkchop', req: porkchopRequest(this.depSel.value, this.arrSel.value, ...r.x, ...r.y, CELLS, CELLS) }, ta, tb, (_label, done, total) => {
      if (this.zoomJob !== job) return;
      job.loading &&= !this.eph.coversRange(ta, tb);
      this.chart.note(job.loading ? `Loading planet positions: ${done} of ${total}` : '');
    }).catch((e: Error) => {
      if (e instanceof Canceled) return null;
      if (this.zoomJob === job) {
        this.computed = r; // not again for the same dates
        this.status.textContent = e.message;
      }
      return null;
    });
    if (this.zoomJob !== job) return;
    this.zoomJob = null;
    this.chart.note('');
    if (got) {
      this.setGrid(got.grid);
      this.computed = r;
      if (r === this.chart.goal) this.report(got, performance.now() - t0, true);
    }
    this.refresh();
  }

  /** What was computed, in a line. */
  private report(r: Extract<FromPlanner, { type: 'porkchop' }>, ms: number, zoomed: boolean): void {
    const g = r.grid;
    const k = argMin(g.c3);
    const cellH = (g.depTimes[1] - g.depTimes[0]) / 3600;
    this.status.textContent = `${g.nDep} × ${g.nArr} transfers in ${r.ms.toFixed(0)} ms (${ms.toFixed(0)} ms including ephemeris).` + (k >= 0 ? ` Minimum C3 ${(g.c3[k] / 1e6).toFixed(2)} km²/s², departing ${fmtDay(g.depTimes[k % g.nDep])}.` : ' No solutions.') + (zoomed ? ` Cells ${cellH < 24 ? `${cellH.toFixed(1)} h` : `${(cellH / 24).toFixed(2)} d`} apart.` : '');
  }

  /** Compute the porkchop over the inputs' dates: a new chart, with nothing chosen and no zoom to go back from. */
  private async compute(): Promise<void> {
    const a = this.depFrom.value, b = this.depTo.value, c = this.arrFrom.value, d = this.arrTo.value;
    if (!(b > a) || !(d > c)) {
      this.status.textContent = 'Give both date ranges, each ending after it starts.';
      return;
    }
    if (this.depSel.value === this.arrSel.value) {
      this.status.textContent = 'Choose two different bodies.';
      return;
    }
    const dep = this.depSel.value, arr = this.arrSel.value;
    const t0 = performance.now();
    this.status.textContent = 'Computing…';
    const range: PlotView = { x: [a, b], y: [c, d] };
    this.chart.frozen = true;
    this.zoomJob = null;
    this.chart.note('');
    // The client pins ephemeris coverage for the dates and waits for it without blocking the page.
    const r = await this.job(() => this.client.run({ type: 'porkchop', req: porkchopRequest(dep, arr, ...range.x, ...range.y, CELLS, CELLS) }, ...rangeSpan(range), this.onProgress)).finally(() => { this.chart.frozen = false; });
    if (!r || this.depSel.value !== dep || this.arrSel.value !== arr) return this.refresh();
    this.dropZoomJob();
    this.computed = range;
    this.dates = this.dateLimits(range);
    this.departure = null;
    this.chosen = null;
    this.stale.clear();
    this.setGrid(r.grid);
    this.chart.setHome(range);
    this.syncDot();
    this.report(r, performance.now() - t0, false);
    this.showReadout();
    this.syncUse();
  }

  private pickMin(): void {
    const g = this.grid;
    if (!g) return;
    const k = argMin(g[this.qSel.value as Quantity]);
    if (k >= 0) this.choose(k);
  }

  private setGrid(g: Grid | null): void {
    this.grid = g;
    this.usage.textContent = g ? `Click the plot to choose a transfer. Drag a box, or ${PLOT_KEY} + scroll, to zoom.` : '';
    this.syncPicture();
  }

  private syncPicture(): void {
    this.chart.update({ picture: this.grid && transferPicture(this.grid, this.qSel.value as Quantity) });
  }

  /**
   * The transfer at a place on the plot. The chosen one is itself there, whatever cells the grid has by now: they can
   * be other dates than when it was chosen, or not reach it. Null where nothing is computed.
   */
  private transferOn(p: PlotPoint): Transfer | null {
    const c = this.chosen, g = this.grid;
    if (c && p.x === c.dep && p.y === c.arr) return c;
    if (!g) return null;
    const i = nearestSample(g.depTimes, p.x), j = nearestSample(g.arrTimes, p.y);
    return i < 0 || j < 0 ? null : transferAt(g, j * g.nDep + i);
  }

  /** The transfer nearest to a point of the plot, of those computed that are on it. */
  private snapTransfer(p: PlotPoint): Landing | null {
    const g = this.grid;
    const v = this.chart.view;
    if (!g || !v) return null;
    const axis = (ts: Float64Array, at: number, [lo, hi]: Span): number => {
      const n = ts.length - 1;
      const t = snapStep(at, ts[0], (ts[n] - ts[0]) / n, lo, hi);
      return Number.isNaN(t) ? -1 : nearestSample(ts, t);
    };
    const i = axis(g.depTimes, p.x, v.x), j = axis(g.arrTimes, p.y, v.y);
    return i < 0 || j < 0 ? null : { x: g.depTimes[i], y: g.arrTimes[j], ok: Number.isFinite(g.c3[j * g.nDep + i]) };
  }

  private preview(p: Landing): Preview | null {
    const t = this.transferOn(p);
    if (!t) return null;
    const title = `${fmtDay(t.dep)} → ${fmtDay(t.arr)}`;
    if (!p.ok) return { title, rows: ['No transfer'] };
    return {
      title,
      rows: [`${flightDays(t)}, Type ${transferType(t.theta)}`, ...(this.qSel.value === 'vInfArr' ? [`Arrival v∞ ${(t.vInfArr / 1e3).toFixed(2)} km/s`] : []),
        `C3 ${(t.c3 / 1e6).toFixed(1)} km²/s², Δv ${(t.dvTotal / 1e3).toFixed(2)} km/s`],
    };
  }

  /** An arrow key: the next cell from the chosen transfer. A zoomed plot comes along. */
  private nudge(dx: number, dy: number, cells: number): void {
    const g = this.grid;
    const t = this.chosen;
    if (!g || !t || !this.chart.goal) return;
    const at = { x: t.dep, y: t.arr };
    // Out of view, or its cells are still being computed: go there first.
    if (!inView(this.chart.goal, at) || nearestSample(g.depTimes, t.dep) < 0 || nearestSample(g.arrTimes, t.arr) < 0) return this.chart.reveal(at);
    const next = (ts: Float64Array, v: number, d: number) => Math.max(0, Math.min(ts.length - 1, nearestSample(ts, v) + d * cells));
    const k = next(g.arrTimes, t.arr, dy) * g.nDep + next(g.depTimes, t.dep, dx);
    if (Number.isFinite(g.c3[k])) this.choose(k);
    if (this.chart.zoomed) this.chart.reveal({ x: this.chosen!.dep, y: this.chosen!.arr });
  }

  /** Choose a cell of the grid. */
  private choose(k: number): void {
    this.chosen = transferAt(this.grid!, k);
    this.selected();
  }

  private showChosen(): void {
    this.syncDot();
    this.showReadout();
  }

  private syncDot(): void {
    this.chart.update({ dot: this.dot() });
  }

  private dot(): PlotDot | null {
    const t = this.chosen;
    const v = this.chart.goal;
    if (!t || !v) return null;
    const days = Math.round((t.arr - t.dep) / DAY);
    const range = [Math.floor((v.y[0] - v.x[1]) / DAY), Math.ceil((v.y[1] - v.x[0]) / DAY)];
    return { x: t.dep, y: t.arr, aria: { min: Math.min(days, Math.max(0, range[0])), max: Math.max(days, range[1]), now: days, text: `Departure ${fmtDay(t.dep)}, arrival ${fmtDay(t.arr)}, flight time ${days} days` } };
  }

  private showReadout(): void {
    const t = this.chosen;
    if (!t) {
      this.readout.innerHTML = '<div class="hint">No transfer chosen yet.</div>';
      return;
    }
    const stat = (name: string, v: string, unit: string, tip = '') => `<div class="pl-stat"${tip ? ` title="${tip}"` : ''}><span>${name}</span><b>${v}</b> <small>${unit}</small></div>`;
    this.readout.innerHTML =
      `<div class="pl-chosen"><span class="sr-only">Selected transfer </span><b>${fmtDay(t.dep)} → ${fmtDay(t.arr)}</b> <span>${flightDays(t)}, Type ${transferType(t.theta)}</span></div><div class="pl-stats">` +
      stat('C3', (t.c3 / 1e6).toFixed(2), 'km²/s²', 'Departure energy') +
      stat('Total Δv', (t.dvTotal / 1e3).toFixed(2), 'km/s', 'From a parking orbit at 200 km altitude') +
      stat('Arrival v∞', (t.vInfArr / 1e3).toFixed(2), 'km/s') +
      stat('DLA / RLA', `${(t.dla * DEG).toFixed(1)} / ${(t.rla * DEG).toFixed(1)}`, '°', 'Declination and right ascension of the departure asymptote') + '</div>';
  }

  /** A transfer was chosen: what follows from it. */
  private selected(): void {
    this.showChosen();
    const t = this.chosen;
    if (!t) return;
    this.departure = null;
    this.stale.clear();
    const plan = this.store.get().plan;
    const inc = this.lowestInclination(plan, t.dla * DEG);
    if (inc !== null) this.incIn.setValue(inc);
    this.proposeLaunch();
  }

  /** The least inclined parking orbit the plan's site reaches that holds a departure of this declination, deg. */
  private lowestInclination(plan: MissionPlan, dlaDeg: number): number | null {
    const l = launchOf(plan);
    const site = l && findSite(l.site);
    return site ? Number(defaultInclination(geocentricLatitudeDeg(site), dlaDeg).toFixed(1)) : null;
  }

  private selection(): { tDep: number; tArr: number; vInf: [number, number, number]; dep: string; arr: string } | null {
    const t = this.chosen;
    return t && { tDep: t.dep, tArr: t.arr, vInf: vInfVector(t), dep: this.depSel.value, arr: this.arrSel.value };
  }

  /** Launch timing and azimuth into a plane containing the departure asymptote, with the alternatives. */
  private proposeLaunch(): void {
    this.opsBox.replaceChildren();
    this.chosenOp = null;
    const sel = this.selection();
    if (sel) this.launchChoices(sel);
    this.syncUse();
  }

  private launchChoices(sel: { tDep: number; vInf: [number, number, number]; dep: string }): void {
    const s = this.store.get();
    const l = launchOf(s.plan);
    /** `note`: what goes with the insert button; `why`: the longer story, folded away. */
    const say = (note: string, why: string, bad = false) => {
      this.launchNote.textContent = note;
      this.launchNote.className = bad ? 'pl-fail pl-launchnote' : 'hint pl-launchnote';
      foldNote(this.launchFold, bad ? 'none fits' : this.chosenOp ? fmtDate(this.chosenOp.t) : 'stays as it is');
      if (why) this.opsBox.append(el('div', { className: 'hint', textContent: why }));
    };
    this.incIn.root.style.display = l ? '' : 'none';
    if (!l) return say(`The burn goes on the plan's orbit near ${fmtDate(sel.tDep)}.`, `The plan starts from a free orbit at ${fmtDate(s.plan.epoch)}. For a parking orbit that contains the departure asymptote, switch the start to a launch.`);
    if (s.now !== null) return say('The burn goes on the current orbit.', 'The flight has begun, so its launch cannot change.');
    if (sel.dep !== 'earth') return say('The burn goes on the plan\'s current orbit.', 'Launches are from Earth, and this transfer departs elsewhere.');
    if (!findSite(l.site)) return say(siteRemoved(l.site), '', true);
    // (Not set yet: the plan had no site it knew when the transfer was chosen.)
    if (!Number.isFinite(this.incIn.value)) this.incIn.setValue(this.lowestInclination(s.plan, this.chosen!.dla * DEG) ?? 0);
    const inc = this.incIn.value;
    const ops = launchOpportunities(l.site, sel.vInf, sel.tDep, inc, sel.tDep - 2 * DAY, sel.tDep + DAY);
    if (ops.length === 0) {
      this.launchFold.open = true;
      return say(`No launch from ${launchSite(l.site).name} reaches a ${inc.toFixed(1)}° plane containing this asymptote (declination ${(this.chosen!.dla * DEG).toFixed(1)}°). Raise the inclination.`, '', true);
    }
    const inTime = (o: LaunchOpportunity) => o.t < sel.tDep - 3 * 3600;
    this.chosenOp = ops.filter((o) => o.allowed && inTime(o)).at(-1) ?? null;
    const note = () => {
      if (this.chosenOp) say(`Moves liftoff to ${fmtDate(this.chosenOp.t)}.`, '');
      else say('No launch fits before this departure: choose one under Launch.', '', true);
    };
    const list = el('div', { className: 'pl-oplist', role: 'radiogroup', ariaLabel: 'Launch opportunities' });
    for (const o of ops) {
      const chosen = o === this.chosenOp;
      const b = el('button', {
        type: 'button',
        className: `pl-op${chosen ? ' chosen' : ''}${o.allowed ? '' : ' blocked'}`,
        disabled: !o.allowed,
        innerHTML: `<b>${esc(fmtDate(o.t))}</b> <span>azimuth ${o.azimuthDeg.toFixed(2)}°</span> <span>${o.allowed ? (inTime(o) ? `${((sel.tDep - o.t) / 3600).toFixed(1)} h before departure` : 'too late for this departure') : 'outside the range-safety corridor'}</span>`,
      });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(chosen));
      b.onclick = () => {
        this.chosenOp = o;
        for (const x of list.children) {
          x.classList.toggle('chosen', x === b);
          x.setAttribute('aria-checked', String(x === b));
        }
        note();
        this.syncUse();
      };
      list.append(b);
    }
    this.opsBox.append(el('div', { className: 'hint', textContent: `Liftoffs from ${launchSite(l.site).name} into a ${inc.toFixed(1)}° parking orbit whose plane contains the departure asymptote (two planes, each crossed once a day). Proposed: the last allowed one before departure.` }), list);
    note();
  }

  private async insertDeparture(): Promise<void> {
    const sel = this.selection();
    if (!sel) return;
    const l = launchOf(this.store.get().plan);
    if (l && sel.dep === 'earth' && this.store.get().now === null) {
      if (!this.chosenOp) {
        this.stale.show('<div class="pl-fail">Choose a launch opportunity first.</div>');
        return;
      }
      this.editor.setLaunch({ ...l, time: this.chosenOp.t, azimuthDeg: this.chosenOp.azimuthDeg });
    }
    const plan = this.store.get().plan;
    const r = await this.job(() => this.client.run({ type: 'departure', plan, departure: sel.dep, vInf: sel.vInf, tDep: sel.tDep, tArr: sel.tArr }, plan.epoch, sel.tArr + 30 * DAY, this.onProgress)).catch((e: Error) => {
      this.result.innerHTML = `<div class="pl-fail">${esc(e.message)}</div>`;
      return null;
    });
    if (!r) return;
    // (The map is live while this runs.)
    if (this.store.get().plan !== plan) return this.stale.show('<div class="pl-fail">Not inserted: the plan changed while the burn was being worked out. Insert it again.</div>');
    const planned = this.corrector.within(r.plan);
    const refused = this.corrector.refusal(planned);
    if (refused) {
      this.result.innerHTML = `<div class="pl-fail">The departure burn was not inserted: the plan would not be valid (${esc(refused)}).</div>`;
      return;
    }
    this.editor.replacePlan(planned, r.index);
    this.departure = { index: r.index, tArr: sel.tArr, body: sel.arr };
    this.suggestedFor = this.datesKey(); // moving the liftoff is this transfer's own doing: keep its dates
    this.syncUse();
    this.showBurn(r.index);
    this.result.innerHTML = `<div class="pl-ok">Inserted burn #${r.index + 1}: ${r.dv.toFixed(0)} m/s at ${esc(fmtDate(r.tImpulse))}${l ? `, after liftoff ${esc(fmtDate(this.store.get().plan.epoch))}` : ''}. Flown as it is, it misses by millions of km: Refine aims it.</div>` + (r.warning ? `<div class="pl-fail">${esc(r.warning)}</div>` : '');
    if (r.split) this.corrector.offerSplit(this.stale, this.corrector.within(r.split.plan), () => { this.departure = { index: r.split!.first, tArr: sel.tArr, body: sel.arr }; this.syncUse(); });
    this.stale.of(this.store.get().plan);
  }

  private async refine(): Promise<void> {
    const d = this.departure;
    if (!d) {
      this.stale.show('<div class="pl-fail">Insert the departure burn first.</div>');
      return;
    }
    await this.corrector.correct(d.index, { body: d.body, altitude: this.altIn.metersAlt(), theta: this.side.theta(), tArr: d.tArr }, this.stale, (job, ta, tb) => this.job(() => this.client.run(job, ta, tb, this.onProgress)));
  }

  // -- Chain ----------------------------------------------------------------

  private chainPane(): HTMLElement {
    return this.chainUi.root;
  }

  /** For ChainEditor: whether a planner job is running. */
  plannerBusy(): boolean {
    return this.client.busy;
  }

  /** For ChainEditor: the plan as it is now. */
  plan(): MissionPlan {
    return this.store.get().plan;
  }

  /** For ChainEditor: hold the page's ephemeris over a span, for its plots. */
  requireEphemeris(ta: number, tb: number, onProgress: (missing: number, total: number) => void): { ready: Promise<void>; release: () => void } {
    return this.pool.require(ta, tb, onProgress);
  }

  /** The chain plots' drawing times, ms (window.sendit, for measuring). */
  get chainTiming(): ChainEditor['timing'] {
    return this.chainUi.timing;
  }

  /** For ChainEditor: run a chain job in the worker (null when canceled). */
  async runChain(job: { seq: string[]; times: number[]; windowDays: number | null; legs: LegSpec[]; tofWindows?: [number, number][]; arrivalOrbit: ArrivalOrbit; thorough?: boolean }, span: number, quiet: boolean): Promise<Extract<FromPlanner, { type: 'chain' }> | null> {
    const ta = Math.min(...job.times) - span;
    const tb = Math.max(...job.times) + span;
    if (quiet) return this.client.run({ type: 'chain', ...job }, ta, tb, () => undefined).catch((e: Error) => (e instanceof Canceled ? null : Promise.reject(e)));
    return this.job(() => this.client.run({ type: 'chain', ...job }, ta, tb, this.onProgress));
  }

  /** For ChainEditor: planet sequences worth a date search (null when canceled). It needs no planet positions: `t` is any date held. */
  async findRoutes(job: { planets: RoutePlanet[]; query: RouteQuery }, t: number): Promise<Route[] | null> {
    return this.client.run({ type: 'routes', ...job }, t, t, () => undefined).then((r) => r.routes, (e: Error) => (e instanceof Canceled ? null : Promise.reject(e)));
  }

  /** For ChainEditor: offer each flyby's turn toward the next body as a pass side in Refine and in the Burn window's Aim for a flyby. */
  setChainSides(sides: ChainSide[]): void {
    this.side.setChain(sides);
    this.aim.setChain(sides);
  }

  /**
   * For ChainEditor: "Use this chain" (#161). Flies the chain's steps on a working copy of the plan (departure
   * burn, then the corrector per leg, a correction burn after each flyby, and a capture burn if it ends in one) and applies the result once, at the
   * end, through editor.replacePlan. A leg that fails stops the run; the legs before it are applied. Canceled,
   * an error, or a plan edited while it ran: nothing is applied and the plan is unchanged.
   * Reports into `out` (data-state: running, done, failed, canceled).
   */
  async useChain(chain: { seq: string[]; times: number[]; result: ChainResult; sides: number[]; capture: CaptureOrbit | null }, out: HTMLElement): Promise<void> {
    const name = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;
    const steps = chainLegSteps(chain.seq, chain.times, chain.result, chain.sides, chain.capture?.periapsis);
    const rows: string[] = [];
    const show = (state: string, tail = '') => {
      out.dataset.state = state;
      out.innerHTML = (rows.length ? `<table class="pl-table pl-apply-legs"><tr><th>Leg</th><th>Result</th></tr>${rows.join('')}</table>` : '') + tail;
    };
    const legRow = (s: ChainLegStep, ok: boolean, text: string) => rows.push(`<tr data-leg="${s.leg}" data-ok="${ok}"><td>Leg ${s.leg}<br><small>${esc(name(s.from))} → ${esc(name(s.body))}</small></td><td>${ok ? '' : '<b class="bad">failed</b>: '}${text}</td></tr>`);
    if ('error' in steps) return show('failed', `<div class="pl-fail">This chain cannot be used: ${esc(steps.error)}.</div>`);
    const start = this.store.get().plan;
    const missionId = this.store.get().missionId;
    const tDep = chain.times[0];
    const late = start.burns.findIndex((b) => start.epoch + b.start + b.duration >= tDep - 2 * 3600);
    if (late >= 0) return show('failed', `<div class="pl-fail">The plan already has burn #${late + 1} at or after the departure (${esc(fmtDate(tDep))}); remove it (and any later burns) first.</div>`);
    let work = start;
    let applied = 0;
    /** The departure burn: the one to look at, and to fly, first. */
    let first: number | null = null;
    let aims: readonly Aim[] = [];
    /** Stop: apply what succeeded (unless canceled or the plan changed), then report. */
    const finish = (state: 'done' | 'failed' | 'canceled', note: string) => {
      let tail = note;
      if (state === 'canceled') tail += '<div class="hint">Canceled; the plan is unchanged.</div>';
      else if (applied === 0) tail += '<div class="hint">Nothing was applied; the plan is unchanged.</div>';
      else if (this.store.get().plan !== start) tail += '<div class="pl-fail">Not applied: the plan changed while the chain was being flown.</div>';
      else {
        this.editor.replacePlan(work, first, aims);
        if (first !== null) this.showBurn(first);
        tail += `<div class="pl-ok">Applied ${applied === steps.length ? 'every leg' : `legs 1 to ${applied}`} as ordinary nodes. Play to the departure burn and fire it. When tracking has found out how it went, use Correct course: it remembers the passes of this chain.</div>`;
      }
      show(state, tail);
    };
    const run = <T>(f: () => Promise<T>): Promise<T | null | Error> => this.job(f).catch((e: Error) => e);
    show('running', '<div class="hint">Flying the chain: leg 1, departure burn…</div>');

    // Leg 1: launch (proposed opportunity) and departure burn.
    const vInf = chain.result.departureVInf;
    const l = launchOf(work);
    if (l && chain.seq[0] === 'earth' && this.store.get().now === null) {
      const site = findSite(l.site);
      if (!site) {
        legRow(steps[0], false, esc(siteRemoved(l.site)));
        return finish('failed', '');
      }
      const lat = geocentricLatitudeDeg(site);
      const inc = defaultInclination(lat, declinationDeg(vInf));
      const ops = launchOpportunities(l.site, vInf, tDep, inc, tDep - 2 * DAY, tDep + DAY).filter((o) => o.allowed && o.t < tDep - 3 * 3600);
      const op = ops.at(-1);
      if (!op) {
        legRow(steps[0], false, `no allowed launch from ${esc(site.name)} reaches a ${inc.toFixed(1)}° plane containing this departure.`);
        return finish('failed', '');
      }
      work = withLaunchRule(missionById(missionId), withLaunch(work, { ...l, time: op.t, azimuthDeg: op.azimuthDeg }));
    }
    const plan0 = work;
    const dep = await run(() => this.client.run({ type: 'departure', plan: plan0, departure: chain.seq[0], vInf: [vInf[0], vInf[1], vInf[2]], tDep, tArr: chain.times[1] }, plan0.epoch, chain.times[1] + 30 * DAY, this.onProgress));
    if (dep === null) return finish('canceled', '');
    if (dep instanceof Error) {
      legRow(steps[0], false, `departure burn: ${esc(dep.message)}`);
      return finish('failed', '');
    }
    work = this.corrector.within(dep.plan);
    const why0 = this.corrector.refusal(work);
    if (why0 || nodesOf(work)[dep.index]?.short) {
      legRow(steps[0], false, `departure burn: ${esc(why0 ? `the plan would not be valid (${why0})` : dep.warning ?? 'the stage runs dry')}.`);
      return finish('failed', '');
    }
    first = dep.index;
    let burn = dep.index;
    let prev: number | null = null;
    for (const s of steps) {
      const legBase = work;
      if (s.leg > 1) {
        // A correction burn shortly after the previous flyby (in the stage then active), sized by the corrector.
        const t = correctionTime(prev!, s.tArr) - work.epoch;
        const longer = { ...work, duration: Math.max(work.duration, s.tArr + 2 * DAY - work.epoch) };
        const a = addNode(longer, { t, dv: [CORRECTION_GUESS_DV, 0, 0], frame: { kind: 'orbital', body: 'sun' }, engine: 0 });
        work = a.plan;
        burn = a.index;
      }
      show('running', `<div class="hint">Flying the chain: leg ${s.leg} of ${steps.length}, correcting toward ${esc(name(s.body))}…</div>`);
      const before = work;
      const b = burn;
      const end = Math.max(before.epoch + before.duration, s.tArr + 30 * DAY);
      // (A leg that fails leaves the plan as it was before it, without the burn it began with.)
      const dropLeg = () => { work = legBase; };
      const r = await run(() => this.client.run({ type: 'correct', plan: before, missionId, burn: b, target: { body: s.body, altitude: s.altitude, theta: s.theta, tArr: s.tArr } }, before.epoch, end, this.onProgress));
      if (r === null) return finish('canceled', '');
      if (r instanceof Error) {
        legRow(s, false, esc(r.message));
        dropLeg();
        return finish('failed', '');
      }
      const next = r.ok && r.plan ? this.corrector.within(r.plan) : null;
      const why = next ? this.corrector.refusal(next) : null;
      const info = next ? nodesOf(next)[b] : undefined;
      if (!r.ok || !next || !r.measured || why || info?.short) {
        const text = !r.ok ? convertText(r.message, s.body) : why ? `the plan would not be valid (${why})` : info?.short ? 'the stage runs dry before completing the burn' : `the replay shows no approach to ${name(s.body)}`;
        legRow(s, false, esc(text));
        dropLeg();
        return finish('failed', '');
      }
      work = next;
      const meas = r.measured;
      if (s.leg === 1) {
        // Drop a lower stage a day after the departure, so the spacecraft's own small engine fires what follows.
        const db = work.burns[dep.index];
        if (db && nodesOf(work)[dep.index].stage < (work.lowerStages?.length ?? 0)) {
          const sep = addSeparation(work, db.start + db.duration + Math.min(DAY, 0.1 * (s.tArr - work.epoch - db.start)));
          if (!('error' in sep) && !this.corrector.refusal(sep.plan)) work = sep.plan;
        }
      }
      // Less than the engine can do accurately is no burn: the player's corrections cover it.
      const tiny = s.leg > 1 && dvMagnitude(info!.node.dv) < 2 * nodePrecision(next, info!).along;
      if (tiny) work = removeNode(work, b);
      const text = `closest approach <b>${esc(fromSurface(meas.altitude, s.body))}</b> (asked ${esc(fromSurface(s.altitude, s.body))}) at ${esc(fmtDate(meas.t))}; ${tiny ? 'no burn needed' : `burn #${b + 1} ${dvMagnitude(info!.node.dv).toFixed(1)} m/s`}${meas.impact ? '; <b class="bad">enters the atmosphere or impacts</b>' : ''}`;
      if (!r.onTarget) {
        legRow(s, false, `${text}: not on target`);
        dropLeg();
        return finish('failed', '');
      }
      aims = withAim(aims, { body: s.body, altitude: s.altitude, theta: r.side, t: meas.t });
      prev = meas.t;
      legRow(s, true, text);
      applied = s.leg;
    }
    if (!chain.capture) return finish('done', '');

    // The capture, on the flight just worked out. Without it the legs still make a plan.
    const orbit = chain.capture;
    const { body } = steps[steps.length - 1];
    const captureRow = (ok: boolean, text: string) => rows.push(`<tr data-leg="capture" data-ok="${ok}"><td>Capture<br><small>at ${esc(name(body))}</small></td><td>${ok ? '' : '<b class="bad">failed</b>: '}${text}</td></tr>`);
    show('running', `<div class="hint">Flying the chain: the capture burn at ${esc(name(body))}…</div>`);
    const base = work;
    const c = await run(() => this.client.run({ type: 'capture', plan: base, missionId, body, tPeri: prev!, ...orbit }, base.epoch, base.epoch + base.duration + 30 * DAY, this.onProgress));
    if (c === null) return finish('canceled', '');
    const next = !(c instanceof Error) && c.plan ? this.corrector.within(c.plan) : null;
    const why = c instanceof Error ? c.message : !next ? c.message : this.corrector.refusal(next);
    if (c instanceof Error || !next || !c.orbit || why) {
      captureRow(false, `${esc(why ?? 'no burn found')}.`);
      return finish('failed', `<div class="pl-fail">The capture burn is not in the plan: as it is, the ship flies past ${esc(name(body))}. Ask for a looser orbit (a higher apoapsis) or use a stage that can do it.</div>`);
    }
    work = next;
    const strays = Math.abs(c.orbit.periapsis - orbit.periapsis) > flownTolerance(orbit.periapsis) || Math.abs(c.orbit.apoapsis - orbit.apoapsis) > 0.05 * orbit.apoapsis;
    captureRow(true, `burn #${c.index + 1} ${c.dv.toFixed(0)} m/s, ${Math.max(1, Math.round(c.duration / 60))} min; then in orbit, <b>${esc(orbitText(body, c.orbit))}</b> (asked ${esc(orbitText(body, orbit))})${strays ? '; <b class="bad">so large an orbit is soon pulled out of shape</b>: correct it at the apoapsis' : ''}`);
    finish('done', '<div class="hint">The capture burn is worked out for the flight as planned. Correct course moves it along with the closest approach; look at its size once more before you fire it.</div>');
  }
}
