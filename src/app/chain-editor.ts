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
 * The last stop is flown by, or captured into an orbit (capture-orbit.ts): the choice is the chain's, so it goes with
 * whichever stop is last.
 *
 * While the player has not changed the chain it is the flight that is open, where that passes other bodies (flight-chain.ts): its stops on
 * their dates, and the legs it flew. A chain of the player's own stays, and the flight's is offered beside it.
 *
 * Two evaluations run on every change:
 *  - the plots, the drawings (chain-views.ts: the top-down map pinned over
 *    the tab, and in each leg's row the pass at both its ends) and the tables
 *    (chain-results.ts: beside the map where there is room), on the page
 *    from the ephemeris chunks it holds, a few milliseconds per frame (a leg
 *    once solved is remembered, so a drag mostly reuses them);
 *  - the chain itself in the planner worker, coalesced so only one job runs at
 *    a time and the latest settings win: "Use this chain" and the pass sides
 *    offered elsewhere come from it. (Not for a chain that began as the flight's: it can be a century long, and the worker would
 *    need planet positions for all of it. The page's own answer, which is the same, does.)
 *
 * Everything goes around one body: the Sun, unless another system is given (system-view.ts, planning/system.ts). The plots' axes
 * and all steps count in that system's ticks, which are days about the Sun.
 *
 * The budget is a single total of the burns (departure + the flybys' periapsis
 * burns + arrival, "Whole chain" in the tab): the chain's Δv is one sum, and a
 * total trades naturally between burns. The plots outline the dates within it, and
 * "Snap to budget" moves to the nearest.
 */
import type { KeptTour } from './kept-tour';
import { cellAt, CHAIN_SPAN, chainFloor, chainPicture, cheapestInView, LEG_SPAN, NX, plotWindow, slideWindow, windowFor, windowView, type ColorMode, type PlotStyle, type Zoom } from './chain-plot';
import { PLOT_HELP, PLOT_KEY, PorkchopPlot, type Landing, type PlotAxes, type PlotDot, type Preview } from './porkchop-plot';
import { freeLine, snapToFree } from './free-flyby';
import { snapStep, type PlotLimits, type PlotPoint, type PlotView } from './plot-zoom';
import type { PlotPicture } from './porkchop-view';
import { button, el, esc, noteHtml, slider, sliderRow, tabStrip, type TabStrip } from './dom';
import { ChainMap, PassView } from './chain-views';
import { leftForCapture, remedyButton, type Remedy } from './chain-remedy';
import { arrivalOrbit, captureAt, captureFault, defaultCapture, orbitText, shapeOf, type CaptureOrbit, type CaptureShape } from './capture-orbit';
import { ChainResults } from './chain-results';
import { askedLeg, legSpeeds, PassMap, type Answer, type Asked } from './pass-map';
import { Explorer, longTime, type NoDates } from './explore-map';
import { keptText } from './explored-text';
import type { LegChoice } from './leg-choice';
import type { DatesJob, FoundDates, RouteDates } from './route-dates';
import { RouteList } from './route-list';
import { sandboxSpheres } from './core-ascent';
import { bodyColor, legReference, MIN_TOF_DAYS, nextDate, planeOf, verdict, type ChainPicture, type PickBody } from './flyby-view';
import { assetChunkRange, BODIES, BODY_DATA, type Ephemeris } from './physics';
import { systemView, type SystemView } from './system-view';
import { aimMiss, ChainSolver, dayTime, dropBadResonances, flightTimes, flungTime, flyable, GridJob, lapsOn, lineFlyby, memberOf, moveStop, nearestWithinBudget, resonantAllowed, resonantFlags, retime, setDeparture, setFlightTime, stretchedLeg, timeDay, turnSide, type ArrivalOrbit, type ChainResult, type ChainSpec, type DateSearch, type GridWindow, type LegAim, type LegGrid, type LegSpec, type LegType, type Orbit, type Resonance, type ReturnTimes, type RoutePlan, type TourAim } from './planning-layer';
import type { FromPlanner } from './protocol';
import { fmtDv } from './numfmt';
import { MapRoom } from './map-room';
import { stopDrag } from './stop-drag';
import { NumberField } from './number-field';
import { flightChain, flightStops, headStarts, type FlightChain, type FlightStops } from './flight-chain';
import { openingChain } from './opening-chain';
import { loadingOf, setByFlight, setDated, settledStops, type DatedStop, type KnownReturns } from './return-dates';
import type { ChainThere } from './moon-editor';
import { chainArrival, hasTour, looseCapture, moonsTooSmall, type FoundArrival } from './moon-view';
import { DAY, JULIAN_YEAR } from './time';
import { TimeField } from './time-field';
import { DAY_SLACK, dayAt, dayStart, fmtDay } from './timefmt';
import { fromSurface, onDistanceMode } from './units';
import { busyLine, FlybyDistance, fold, foldNote, pane, Stale, type ChainSide } from './planner-widgets';
import { LIMITS, type MissionPlan, type ReplayResult } from './mission-layer';

const DEG = 180 / Math.PI;
type ChainMsg = Extract<FromPlanner, { type: 'chain' }>;

/** What the worker is asked: the chain at its dates, or (search) the best dates for it. */
export interface ChainJob { central: string; seq: string[]; times: number[]; windowDays: null; legs: LegSpec[]; arrivalOrbit: ArrivalOrbit; headStart?: number[]; search?: DateSearch }

/** What would fly a chain that fell short, and how to put its ship in place (null: nothing was flown). */
type Offers = { remedies: readonly Remedy[]; ready(r: Remedy): void } | null;

interface Host {
  /** A planner job is running (starting another would cancel it). */
  plannerBusy(): boolean;
  /** Build and keep the ephemeris over [ta, tb] until released. */
  requireEphemeris(ta: number, tb: number, onProgress: (missing: number, total: number) => void): { ready: Promise<void>; release: () => void };
  /** `over`: the dates planet positions are needed for. */
  runChain(job: ChainJob, over: [number, number], quiet: boolean): Promise<ChainMsg | null>;
  /** The searches for routes and their dates, apart from the planner's jobs. */
  readonly routeDates: Pick<RouteDates, 'find' | 'dates' | 'stop'>;
  plan(): MissionPlan;
  /** When the mission's time is up, s TDB (none: Infinity). */
  deadline(): number;
  setChainSides(sides: ChainSide[]): void;
  /** `ok`: every leg of it is in the plan now. `offer`: with the ships that would fly it, when it fell short. */
  useChain(chain: { central: string; seq: string[]; times: number[]; result: ChainResult; sides: number[]; capture: CaptureOrbit | null; finely: boolean; offer: boolean }, out: HTMLElement): Promise<{ ok: boolean; offers: Offers }>;
  /** Where the plan's flight comes to a body with moons worth a flyby. */
  arrival(): FoundArrival | null;
  /** The plan's flight, as far as it is known now; null while it is being worked out. */
  flight(): { plan: MissionPlan; result: ReplayResult } | null;
  begun(): boolean;
  /** The tour of moons in the plan. */
  tour(): KeptTour | null;
  /** Go on there with its moons (moon-editor.ts). */
  openMoons(body: string, chain: ChainThere | null): void;
}

/** What happens at the last stop. `moons`: it goes on with flybys of the moons there, from the largest orbit a capture begins on. */
type Arrival = CaptureOrbit & { moons?: true };

const nameOf = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;
/** Radius of a body's sphere of influence, m (none known: no limit). */
const soiOf = (id: string) => sandboxSpheres()?.find((s) => s.body === id)?.radius ?? Infinity;
const muOf = (id: string) => BODIES.find((b) => b.id === id)?.gm ?? 0;
/** Resonance choices for a same-body leg: m body periods to n spacecraft revolutions, or a half-period return. */
const RATIOS = ['1:1', '2:1', '3:1', '3:2', '4:3', '5:3', '5:4', '6:5', '1:2', '2:3', '3:4', '4:5', '5:6', 'half'] as const;
const resonanceOf = (v: string): Resonance => (v === 'half' ? 'half' : { m: Number(v.split(':')[0]), n: Number(v.split(':')[1]) });
const ratioOf = (r: Resonance): string => (r === 'half' ? 'half' : `${r.m}:${r.n}`);
/** The same, as the map of where a pass can go marks them (a half-period return leaves on no orbit of its own there). */
const RETURNS = RATIOS.flatMap((v) => (v === 'half' ? [] : [resonanceOf(v) as Exclude<Resonance, 'half'>]));
const MAX_REVS = 5;
/** Time the plots may take in one frame, ms; what is left continues in the next. */
const FRAME_MS = 10;
/** Ephemeris kept around the dates the plots need, s, so that a drag seldom waits for more, in ticks. */
const COVER_MARGIN = 200;
/** Near enough to the v∞ asked for, both planets together, m/s (times the system's `speed`). */
const NEAR = 1e3;
/** When nothing there can be flown, or comes near the v∞ asked for, it looks this much farther once: as far as the usual range at least, and this multiple. */
const FARTHER = 2;
/** Zooming a plot: narrowest range (cells are whole ticks) and widest, ticks, and how long the axes rest before planet positions are loaded for them, ms. */
const NARROWEST = 21;
const WIDEST = 24 * (NX - 1);
const SETTLE_MS = 150;
/** Ticks an arrow key moves a dot, alone and with Shift. */
const KEY_DAYS = [1, 10] as const;
const MAX_UNDO = 100;
/**
 * The tab's size, px, from which the results are beside the map: wide enough for their widest table (the legs) and a
 * map of a useful size, and higher than where the map scrolls with the rest (planner.css, the lowest windows).
 */
const BESIDE_W = 980;
const BESIDE_H = 380;
/** Steps of a stop's date closer together than this, ms, are one change to undo (as history.ts has it for the plan). */
const BURST_MS = 1500;
const USE = 'Use this chain: insert the departure burn and a corrected burn per leg';
const kms = (v: number) => (Number.isFinite(v) ? `${(v / 1e3).toFixed(2)} km/s` : '—');

/** A stop: body and absolute encounter time (s TDB), and how that was come by while planet positions load (return-dates.ts). */
interface Stop extends DatedStop {
  id: string;
  /**
   * The dot was snapped to a free flyby of this stop: `by` s of the flight time to stop `at` (0: of the launch date) are
   * not whole days because of that. They go again when a dot of this flyby leaves the line.
   */
  free?: { at: number; by: number };
  /** What the body's pull saves the ship there, s, from the flight the chain was made of (planning/flyby.ts ChainOptions.headStart). */
  early?: number;
}

/** The flight that is open, as a chain. */
interface Flown {
  of: { plan: MissionPlan; result: ReplayResult };
  stops: FlightStops;
  /** Once the positions of its planets are there. */
  chain: FlightChain | null;
  /** Its stops' times as the chain has them: returns to a planet are on its own dates, within hours. */
  at: number[];
}
/** The same flight still when its passes moved by less than this, s (a better estimate of it, a correction). */
const SAME_PASS = 600;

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
function btn(text: string, onClick: (e: MouseEvent) => void, cls = '', title = ''): HTMLButtonElement {
  return button(text, onClick, cls, { title: title || text, ariaLabel: title || text });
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

/** What the panel at the top left shows: the chain from above, suggested routes, or where the next pass can go. */
type InPlace = 'map' | 'routes' | 'where';

/** One leg's panel: its plot, or a resonant leg's lines (no plot), and the passes at its ends. */
interface Panel {
  root: HTMLElement;
  info: HTMLElement;
  plot: LegPlot | null;
}

export class ChainEditor {
  readonly root: HTMLElement;
  private readonly results: ChainResults;
  /** What stays over the part that scrolls: the map, and beside it, in a wide window, the results. */
  private readonly strip = el('div', { className: 'pl-strip' });
  /** The tabs of the three views in one place. */
  private readonly views: TabStrip<InPlace>;
  private readonly map = new ChainMap((on) => this.enlarge('map', on));
  /** The views that are enlarged, each by its own button: what one is for says nothing of the other, and the routes, a list, never are. */
  private readonly large = new Set<InPlace>();
  /** The map, what scrolls under it, and the results. (Not there yet while the tab is put together.) */
  private readonly room?: MapRoom;
  private readonly where: PassMap;
  private readonly explorer: Explorer;
  /** The dates being looked for are for what was explored. */
  private findingExplored: object | null = null;
  private readonly routes: RouteList;
  /** The flybys' close-ups, by stop (0-based), and where leg 1 starts: the launch. */
  private passes = new Map<number, PassView>();
  private readonly launch = el('div', { className: 'pl-launch-at' });
  private readonly list = el('div', { className: 'pl-stops' });
  private readonly status = el('div', { className: 'hint pl-chain-status', role: 'status' });
  private readonly budget = slider({ title: 'Δv budget, km/s' });
  private readonly budgetOut = el('span', { className: 'pl-budget-out' });
  /** How far either way of the departure Search dates looks, in `view.range`'s unit: years about the Sun. */
  private searchYears: number;
  private readonly win: NumberField;
  /** The departures searches found, the last first, and those they looked around: pressed again, also after an Undo, a search looks at the same dates. */
  private searched: { found: number; around: number }[] = [];
  /** How the top-down map looks at the system: about the Sun as it does by itself. */
  private readonly look: Partial<ChainPicture>;
  /** The leg planned on the map of orbits, with the v∞ asked for; or the orbits explored that the chain came of. */
  private asked: Asked | null = null;
  /** The dates the last search gave. */
  private foundTimes: readonly number[] = [];
  /** The chain is still the one the tab opened with, or the flight's shown by itself. */
  private untouched = true;
  /** The flight that is open, if it passes other bodies. */
  private flown: Flown | null = null;
  /** The chain is the flight's, and waits for the planets' positions around its stops (`near`) to have its legs. */
  private fitting = false;
  private near: { of: Flown; ready: boolean; release: () => void } | null = null;
  /** The page is to work out the chain itself, without the worker. */
  private answering = false;
  private readonly key = el('div', { className: 'pl-plot-key' });
  private readonly legsBox = el('div', { className: 'pl-legplots' });
  private readonly undoBtn = btn('Undo', () => this.undo(), '', 'Undo the last change to the chain');
  private stops: Stop[];
  private legs: LegSpec[];
  /** The orbit to capture into at the last stop; null flies by. */
  private capture: Arrival | null = null;
  private readonly arrival = el('select', { className: 'ui-input', title: 'At the last stop' },
    el('option', { value: 'flyby', textContent: 'Fly by' }), el('option', { value: 'circular', textContent: 'Capture: circular' }), el('option', { value: 'ellipse', textContent: 'Capture: ellipse' }));
  private readonly periapsis = this.captureEnd('periapsis', 'Periapsis');
  private readonly apoapsis = this.captureEnd('apoapsis', 'Apoapsis');
  /** On to the moons there, when that is the choice; and the choice itself, only where there are such moons. */
  private readonly moonsBtn = btn('Plan the tour…', () => this.toMoons(), '', 'Plan the tour of its moons');
  private readonly moonsOption = el('option', { value: 'moons' });
  /** The plan arrives at a planet with such moons already. */
  private readonly offer = el('div', { className: 'pl-tour-offer', hidden: true });
  /** What the capture takes and what the ship will have left for it. */
  private readonly captureCost = el('div', { className: 'hint pl-capture-cost', hidden: true });
  /** On the last stop's card. */
  private readonly captureBox = el('div', { className: 'pl-capture' }, this.arrival, this.moonsBtn, el('div', { className: 'pl-capture-fields' }, this.periapsis.root, this.apoapsis.root), this.captureCost);
  /** Under the last stop's pickers: after as much as a grip takes. */
  private readonly captureRow = el('div', { className: 'pl-capture-row' }, el('div', { className: 'ui-btn icon grip pl-grip-room', ariaHidden: 'true' }, el('span', { textContent: '⠿' }), el('span', { className: 'pl-grip-name' })), this.captureBox);
  private last: ChainMsg | null = null;
  private busy = false;
  private pending: { loud: boolean } | null = null;
  private dates: TimeField[] = [];
  /** A stop's date or an altitude of the capture is being held or dragged; the one last stepped, and when. */
  private holding = false;
  private stepped: { what: number | string; at: number } | null = null;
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
  private history: { stops: Stop[]; legs: LegSpec[]; capture: Arrival | null; asked: Asked | null }[] = [];
  private readonly solver: ChainSolver;
  /** Dates the plots cover: where the shipped checkpoints are, as chunks of positions build quickly only there. */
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
  /** `playerSet` as the search under way has it. */
  private searchedSet: number[] = [];
  /** The search under way; another takes its place. */
  private finding: object | null = null;
  /** Shortest flight time of a leg, s. */
  private readonly minTof: number;
  /** "Use this chain" (#161): shown once a check succeeds; its per-leg report below. */
  private readonly useOut = el('div', { className: 'pl-apply-out', role: 'status' });
  private readonly useBtn = btn('Use this chain', () => void this.useChain(), 'primary', USE);
  private readonly useStale = new Stale(this.useOut);
  /** For the buttons of the last report. */
  private offers: Offers = null;
  /** The chain's cost and whether its flybys can be flown, in the footer. */
  private readonly sum = el('div', { className: 'pl-chain-sum' });
  private readonly settings = fold('Budget, colors and search');
  private using = false;

  /** `view`: the system the chain is in. */
  constructor(private readonly host: Host, private readonly eph: Ephemeris, private readonly view: SystemView = systemView()) {
    const { speed, noun, range, about, system } = view;
    this.results = new ChainResults(view);
    this.look = system.root ? {} : { plane: planeOf(system.pole), color: bodyColor(view.central), bar: null };
    this.explorer = new Explorer({ view, ratios: RETURNS, find: (plan) => this.findExplored(plan), outlasts: (plan) => this.outlasts(plan), drop: () => this.dropExplored() });
    this.where = new PassMap({
      view,
      ratios: RETURNS,
      explore: this.explorer,
      add: (stop, ratio, crank) => this.addReturn(stop, ratio, crank),
      go: (stop, id) => this.addNext(stop, id),
      plan: (leg, orbit) => this.planLeg(leg, orbit),
      enlarge: (on) => this.enlarge('where', on),
    });
    this.routes = new RouteList({
      view,
      ratios: RETURNS,
      find: (query) => this.host.routeDates.find(this.view.routeBodies.map(({ name: _, ...p }) => p), query),
      dates: (routes, got) => this.host.routeDates.dates(routes.map((r) => this.datesJob(r)), got),
      stop: () => this.host.routeDates.stop(),
      by: (to) => this.searchedBy(this.routeStart(), to),
      leaving: () => {
        const { from, to } = this.departures(this.searchYears, this.routeStart());
        return `${this.view.date(from)} to ${this.view.date(to)}`;
      },
      use: (route, found) => this.useRoute(route, found),
    });
    this.views = tabStrip('View', {
      map: { text: 'Chain', title: 'The chain from above', panel: this.map.root },
      routes: { text: 'Routes', title: 'Whole sequences of flybys that could get there with a small launch', panel: this.routes.root },
      where: { text: 'Tisserand Graph', title: `Every ${view.noun}’s lines of equal v∞, and which orbits the next pass can give`, panel: this.where.root },
    }, (what) => this.inPlace(what), 'pl-view-tabs');
    this.win = new NumberField({
      label: 'Search range ±', name: `Search range, ${view.range.unit} either way`, unit: view.range.unit, digits: [1, 1], step: 0,
      limits: () => [view.range.least, view.range.most],
      set: (v) => {
        this.searchYears = Math.round(v * 10) / 10;
        this.win.setValue(this.searchYears);
        this.settingsNote();
        this.draw();
      },
    });
    this.minTof = MIN_TOF_DAYS * view.tick;
    this.searchYears = range.usual;
    [this.budget.min, this.budget.max, this.budget.step, this.budget.value] = [1, 30, 0.1, 10].map((v) => String(Number((v * speed).toPrecision(3))));
    const asset = assetChunkRange(eph.chunkSpan);
    this.range = { from: eph.chunkStart(asset.lo), to: Math.min(eph.chunkStart(asset.hi + 1) - 1, LIMITS.latest) };
    this.solver = new ChainSolver(eph.physics, BODY_DATA, this.range, view.central);
    this.stops = this.opening();
    this.legs = [{ type: 'auto' }, { type: 'auto' }];
    this.useOut.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('[data-remedy]');
      if (b) this.take(Number(b.dataset.remedy));
    });
    this.arrival.onchange = () => this.setCapture(this.arrival.value === 'flyby' ? null : this.arrival.value === 'moons' ? { ...looseCapture(this.lastId), moons: true } : defaultCapture(this.lastId, this.arrival.value as CaptureShape, soiOf(this.lastId)));
    // (After the fields have changed what they show themselves.)
    onDistanceMode(() => {
      this.syncCapture();
      this.draw();
    });
    const chips = el('div', { className: 'pl-chips', role: 'group', ariaLabel: 'Add a stop' },
      el('span', { className: 'pl-chips-label', textContent: 'Add a stop:' }),
      ...view.picks.map((b) => {
        const c = btn(b.name, () => this.addStop(b.id), 'pl-chip', `Add ${b.name} to the end of the chain`);
        return c;
      }));
    this.budget.oninput = () => {
      this.syncBudget();
      this.draw();
    };
    this.win.setValue(this.searchYears);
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
      el('label', { className: 'pl-field' }, el('span', { textContent: 'Δv budget (whole chain)' }), sliderRow(this.budget, this.budgetOut)),
      el('div', { className: 'pl-row' }, mode.box, zoom.box),
      el('div', { className: 'pl-days' }, this.win.root, el('div', { className: 'hint', textContent: `Either way of the departure date (not before the mission starts, if the chain leaves after that). Flight times are tried from a third of each leg’s Hohmann time (less once a heavy ${noun} can have flung the ship) to two and a half times it.` })),
      el('div', { className: 'pl-row' },
        btn('Check these dates', () => this.request(true)),
        btn('Snap to budget', () => this.snap(), '', 'Snap to budget: move to the nearest dates within the Δv budget in any of the plots')));
    this.root = pane('pl-chain', [
      this.list,
      chips,
      this.offer,
      this.settings,
      this.key,
      el('div', { className: 'hint', textContent: `Click a plot or drag its dot to set the dates; it snaps to the pink line, where the flyby needs no burn. Drag a box, or ${PLOT_KEY} + scroll, to zoom: the plots, and the map.` }),
      this.legsBox,
      this.results.root,
      fold('How this works',
        el('div', { className: 'hint', textContent: `Pick the bodies in order (departure, flybys, arrival); drag a stop by its ⠿ handle to move it. Then move the dot in each leg's plot. Up and down changes that leg's flight time, and later stops move along. Left and right moves the launch on the first leg; on a later leg it moves that flyby's date by making the leg before it longer or shorter. The dashed line marks the same arrival date. The pink line marks free flybys: speed in and out of the flyby are the same, so it needs no burn. Close to the line the dot snaps onto it, to a part of a day, so you can slide along it and choose by altitude or departure cost; the arrow keys go by whole days. The line is about the flyby its leg leaves from (in leg 1, the one it goes to). Where it is faint the flyby would be too low. ${PLOT_HELP} A plot zoomed away from its dot comes back to it when the dot moves. The Zoom buttons under “Budget, colors and search” set all plots at once.` }),
        el('div', { className: 'hint', textContent: `“Search dates” looks at every departure in the search range, and at flight times from a third of each leg’s Hohmann time (less once a heavy ${noun} can have flung the ship) to ${view.range.unit === 'years' ? 'two years' : view.long(730 * view.tick)} or more beyond it, in steps of ${view.tick === DAY ? 'days, or weeks for the farthest planets,' : 'part of an orbit,'} and then works out the best exactly. It finds the least burns with every flyby high enough. The crank angle of a resonant return is searched too. When nothing in the range can be flown, or nothing comes near the v∞ asked for on the map, it looks farther once, and says so. In a mission with a time limit the last arrival is within it. It never makes a chain that can be flown worse.` }),
        el('div', { className: 'hint', textContent: `The “Tisserand Graph” tab over the map shows every orbit about ${about} as a point: how close to ${about} it comes across, how far out it goes up. Each ${noun} has lines in its color: all orbits on one line meet that ${noun} at the same v∞, the number on it, in km/s. The ${noun}s this chain can use are clear, the others faint. Where the lines of two ${noun}s cross, one orbit meets both, at those two speeds. Click there, or anywhere else: under the map you choose which leg that orbit is to be, and “Plan this leg” puts it in the chain and looks for the dates that come closest to those speeds. What was asked and what was found are then shown together. The numbered points are the legs of this chain as flown; point at one to read what it is. The graph zooms as the plots do: drag to draw a box, scroll with ${PLOT_KEY} held, or pinch; drag with ${PLOT_KEY} or Shift held to move along. Closer in there are more lines.` }),
        el('div', { className: 'hint', textContent: `A pass keeps v∞ and turns it, so it can only move the orbit along one line, drawn thick as far as one pass at the lowest safe altitude gets; more passes of the same ${noun} go farther along it. Leaving the first stop, the line is what the launch can give, in any direction. White dots are orbits that come back to that ${noun} (3:4 is 3 of its years, 4 times around for you), where the next pass can take over: click one to add it. Diamonds are the other ${noun}s the line reaches, each where it meets that ${noun} slowest; a dark one takes more than one pass. Click one to go there next. All of this takes the ${noun}s’ orbits as circles in one plane and knows no dates, so real speeds differ${memberOf(system, 'mercury') ? ', most at Mercury, whose orbit is stretched and tilted' : ''}. The search and the plots use the real ${noun}s.${view.bodies.some((b) => !b.lines) ? ` A ${noun} that hardly turns a ship, or whose orbit is far out of the others’ plane, has no lines.` : ''}` }),
        el('div', { className: 'hint', textContent: `“Explore” on the Tisserand Graph is for trying things out: no destination, no dates, and this chain stays as it is. Pick a ${noun} and click an orbit that meets it to leave on; then click on from each ${noun} you reach: a white dot, a diamond, or anywhere on the thick line. The numbered points are your steps; click one, or a ${noun} in the row below, to go back and try another way. A ${noun} you passed before has its diamonds where it really is by then; a hollow one says how far off it is. “Find dates” looks for real dates for your steps and makes them the chain, as one Undo step. “Explore” again brings back the chain.` }),
        el('div', { className: 'hint', textContent: `The “Routes” tab over the map looks for whole sequences and their dates: from the first stop to a ${noun} you choose, with a limit on the departure v∞ and on the number of flybys. It follows the same lines from ${noun} to ${noun}, turning no more at each pass than the lowest safe altitude allows, with ${noun}s on circles in one plane. It does know that a ${noun} passed twice must have come around in time, but not where the ${noun}s are on any date: a route is a candidate, not a trajectory. The best have a small launch and a slow arrival, take less time, and need fewer ${noun}s in the right place. So each is then searched for dates, as “Search dates” does, around the chain’s departure (or after the mission starts, if that is later), and the list goes by what those dates take: every number in it is of real dates. Click one to make it the chain on those dates. Another departure date, search range or capture searches them all again; if nothing good comes up, change those. Tours that need a burn between ${noun}s are not found.` }),
        el('div', { className: 'hint', textContent: '“Use this chain” inserts the burns the design needs and nothing else: the departure burn, refined to the first flyby at the chain\'s closest-approach altitude and pass side, then for each later leg the smallest burn that gives its next pass, at the time after the flyby when it takes the least (or at the flyby, where the chain has a burn), and with a capture the burn into its orbit at the last closest approach. No burn goes exactly as planned, so you will need corrections on the way: plan them one at a time as you fly, with Correct course. A leg that fails stops there; the legs before it are kept.' }),
        el('div', { className: 'hint', textContent: `Plausibility check only: ${noun}-center to ${noun}-center Lambert legs (zero or more complete revolutions), and resonant returns to the same body modeled on the v∞ sphere (two-body arcs; the return date follows from the body). Deep-space maneuvers are not considered; refine any chain with Refine in the Transfer tab, and with “Aim for a flyby…” on a burn in the Burns window.` })),
    ], [this.useOut, busyLine(this.sum, this.status),
      el('div', { className: 'pl-row' }, this.useBtn,
        btn('Search dates', () => void this.search(), '', 'Search dates: find the cheapest dates within the search range that let every flyby be high enough'),
        this.undoBtn)]);
    // The map stays over what scrolls (or, in a very low window, scrolls with it: planner.css).
    const body = this.root.firstElementChild!;
    const main = el('div', { className: 'pl-chain-main' });
    body.replaceWith(main);
    this.strip.append(el('div', { className: 'pl-views' }, this.views.root, this.map.root, this.routes.root, this.where.root));
    this.views.show('map');
    main.append(this.strip, body);
    this.room = new MapRoom({ root: this.root, strip: this.strip, found: this.results.root, beside: this.strip, before: this.results.root.nextElementSibling!, least: { w: BESIDE_W, h: BESIDE_H } });
    this.useBtn.disabled = true;
  }

  // -- Sequence -------------------------------------------------------------------

  private time(i: number): number {
    return this.stops[i].t;
  }

  private get spec(): ChainSpec {
    const headStart = this.ofFlight ? { headStart: this.stops.map((s) => s.early ?? 0) } : {};
    return { seq: this.stops.map((s) => s.id), legs: this.legs, arrivalOrbit: arrivalOrbit(this.lastId, this.capture), ...headStart };
  }

  /** It was made of a flight, whatever was changed since (until a search finds other dates). */
  private get ofFlight(): boolean {
    return this.stops.some((s) => s.early !== undefined);
  }

  private get lastId(): string {
    return this.stops[this.stops.length - 1].id;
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
      const days = (own(t, s.free.at) - own(was, s.free.at)) / this.view.tick;
      if (Math.abs(days - Math.round(days)) * this.view.tick > 1e-3) delete s.free;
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

  private periodOf(id: string): number {
    return memberOf(this.view.system, id)!.period;
  }

  /**
   * Resonant legs' return dates: solved from the ephemeris, or a whole period (half) while that is still loading. One placed by its period
   * goes on by it until `settle` puts it right, or a change made meanwhile would move what follows by the difference.
   */
  private returns(settle = false): KnownReturns {
    const solved = this.solver.returns(this.spec);
    const length = (leg: number) => {
      const r = this.legs[leg].resonance;
      return (r === 'half' ? 0.5 : r?.m ?? 1) * this.periodOf(this.stops[leg].id);
    };
    const or = (leg: number, f: () => number, guess: number, ta: number, tb: number) => {
      const known = (settle || this.stops[leg + 1].guessed === undefined) && this.eph.coversRange(ta, tb);
      const t = known ? f() : NaN;
      return Number.isNaN(t) ? guess : t;
    };
    return {
      after: (leg, t) => or(leg, () => solved.after(leg, t), t + length(leg), t, t + 1.2 * length(leg)),
      before: (leg, t) => or(leg, () => solved.before(leg, t), t - length(leg), t - 1.2 * length(leg), t),
      exact: (leg, t) => this.eph.coversRange(t, t + 1.2 * length(leg)),
      length,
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
    if (dep !== null && !same(dep, t[k])) t = setDeparture(t, resonant, k, dep, this.minTof, this.returns());
    if (tof !== null && !same(tof, t[k + 1] - t[k])) t = setFlightTime(t, resonant, k, tof, this.minTof, this.returns());
    return t;
  }

  /**
   * Put every resonant return on its date as far as planet positions are there (return-dates.ts: later stops keep their flight times, or
   * the dates they were given while it was a guess). True if a stop moved.
   */
  private settleReturns(): boolean {
    const now = settledStops(this.stops, this.legs, this.returns(true), this.minTof);
    const moved = now.some((x, i) => Math.abs(x.t - this.stops[i].t) > 1);
    const flight = this.isFlight();
    // (That is no change of the player's: a search under way goes on.)
    const searched = moved && this.searching && this.asSearched();
    if (moved) this.setTimes(now.map((x) => x.t));
    this.setLoading(now);
    if (flight) this.flown!.at = this.times;
    if (searched) this.searchedSet = this.playerSet();
    if (moved && this.active >= 0) this.rest = this.whole(this.active);
    return moved;
  }

  /** How each stop's date was come by while positions load: as in `of`. */
  private setLoading(of: readonly DatedStop[]): void {
    this.stops.forEach((s, i) => {
      delete s.guessed;
      delete s.dated;
      Object.assign(s, loadingOf(of[i]));
    });
  }

  /**
   * Before a date or a dot is moved: what the returns are now, guessed or exact. (Dates that were found can be exact while the page has no
   * positions for them: a date typed then would be off by what the guess is.)
   */
  private settleFirst(): void {
    if (this.settleReturns()) this.syncDates();
  }

  /** What a player sets: the departure and the flight times, not when a return ends (that is worked out once its planet's positions are there). */
  private playerSet(): number[] {
    return this.times.flatMap((t, i, all) => (i === 0 ? [t] : this.legs[i - 1].resonance ? [] : [t - all[i - 1]]));
  }

  /** They are as they were when the search under way began. */
  private asSearched(): boolean {
    const now = this.playerSet();
    return now.length === this.searchedSet.length && now.every((t, i) => Math.abs(t - this.searchedSet[i]) < 1);
  }

  /** Leg i's (1-based) reference flight time: Hohmann between its bodies (one period for the same body), s. */
  private legRef(i: number): number {
    return legReference(this.pick(this.stops[i - 1].id), this.pick(this.stops[i].id), this.view.mu, this.view.tick);
  }

  /** Reset leg i (1-based) to its reference flight time, later stops following. */
  private resetLeg(i: number): void {
    if (i < 1 || i >= this.stops.length) return;
    setByFlight(this.stops, i);
    this.setTof(i, Math.max(30 * this.view.tick, this.legRef(i)));
  }

  /** Keep the chain as it is now for Undo; call before changing it. */
  private remember(): void {
    this.untouched = false;
    if (this.fitting) this.stopFitting();
    this.history.push({ stops: this.stops.map((s) => ({ ...s })), legs: this.legs.map((l) => ({ ...l })), capture: this.capture, asked: this.asked });
    if (this.history.length > MAX_UNDO) {
      this.history.shift();
      this.forgot = true;
    }
    this.undoBtn.disabled = false;
  }

  /** Undo does not go back to the chain the tab opened with any more. */
  private forgot = false;

  /** Before a change of `what`: the steps of one burst, or of one hold, are one change to undo. */
  private rememberRun(what: number | string, step: boolean): void {
    const now = performance.now();
    if (!(step && this.stepped?.what === what && (this.holding || now - this.stepped.at < BURST_MS))) this.remember();
    this.stepped = step ? { what, at: now } : null;
  }

  private undo(): void {
    const now = JSON.stringify([this.stops, this.legs, this.capture]);
    let h = this.history.pop();
    // A drag that ended where it began changed nothing: go further back.
    while (h && JSON.stringify([h.stops, h.legs, h.capture]) === now) h = this.history.pop();
    this.undoBtn.disabled = this.history.length === 0;
    if (!h) return;
    this.stepped = null; // (a step after this is a change of its own)
    this.stops = h.stops;
    this.legs = h.legs;
    this.capture = h.capture;
    this.fitting = false;
    if (this.history.length === 0 && !this.forgot) this.untouched = true;
    if (this.untouched && this.flown && !this.isFlight()) return this.showFlight();
    this.changed(h.asked);
  }

  /** Move stop i (0-based) to another place: one Undo step, and the grip keeps the focus for the next arrow key. */
  private move(i: number, to: number): void {
    const was = { seq: this.stops.map((s) => s.id), times: this.times, legs: this.legs };
    const c = moveStop(was, i, to, (a, b) => this.next(0, a, b));
    if (c !== was) {
      this.remember();
      const old = this.stops;
      const now = old.slice();
      now.splice(to, 0, ...now.splice(i, 1));
      this.stops = c.seq.map((id, k) => ({ id, t: c.times[k], ...loadingOf(now[k]), ...(now[k].early === undefined ? {} : { early: now[k].early }) }));
      // (A leg between other stops than before has a flight time of its own.)
      now.forEach((s, k) => {
        if (k > 0 && old.indexOf(s) !== old.indexOf(now[k - 1]) + 1) setByFlight(this.stops, k);
      });
      this.legs = c.legs;
      this.changed();
    }
    this.grips[to].focus();
    this.status.textContent = `${nameOf(was.seq[i])} is now stop ${to + 1} of ${this.stops.length}.`;
  }

  private pick(id: string): PickBody {
    return this.view.picks.find((b) => b.id === id) ?? this.view.picks[0];
  }

  /** A date to begin with for getting from one body, left at t, to the next. */
  private next(t: number, from: string, to: string): number {
    return nextDate(t, this.pick(from), this.pick(to), this.view.mu, this.view.tick);
  }

  /** Leg k's (0-based) dot for the stops' times. */
  private dotAt(t: readonly number[], k: number): PlotPoint {
    return { x: this.day(t[k]), y: (t[k + 1] - t[k]) / this.view.tick };
  }

  /** A time on the plots' axes, and the time there: days about the Sun, ticks elsewhere. */
  private day(t: number): number {
    return timeDay(t, this.view.tick);
  }
  private readonly at = (day: number): number => dayTime(day, this.view.tick);

  /** The start of the day (or tick) t is in. */
  private startOf(t: number): number {
    return this.view.tick < DAY ? this.at(Math.floor(this.day(t))) : dayStart(t);
  }

  /** `searchYears`, or as many, in seconds; and in whole ticks. */
  private rangeOf(n: number): number {
    return n * this.view.range.size * this.view.tick;
  }

  private defaultDate(i: number, id: string): number {
    const prev = this.stops[i - 1];
    return this.next(this.time(i - 1), prev.id, id);
  }

  private addStop(id: string): void {
    this.remember();
    this.stops.push({ id, t: this.defaultDate(this.stops.length, id) });
    this.legs.push({ type: 'auto' });
    this.changed();
    this.status.textContent = `Added ${nameOf(id)} on a guessed date: Search dates finds dates that work.`;
  }

  /** Another pass of stop i's planet (0-based) after it, on a resonant return; what came after it follows with its flight times. */
  private addReturn(i: number, ratio: Exclude<Resonance, 'half'>, crank: number): void {
    this.remember();
    const { id, t } = this.stops[i];
    this.legs.splice(i, 0, { resonance: ratio, crank });
    // (About how long it takes: `changed` finds the date.)
    const later = ratio.m * this.periodOf(id);
    for (const s of this.stops.slice(i + 1)) {
      s.t += later;
      delete s.free;
    }
    this.stops.splice(i + 1, 0, { id, t: t + later });
    this.changed();
    this.where.look(i + 1);
    void this.search(`Added another pass of ${nameOf(id)} as stop ${i + 2}, ${ratioOf(ratio)}.`);
  }

  /** Go to another planet from stop i (0-based), and from there to the stop after it now; what comes later keeps its flight times. */
  private addNext(i: number, id: string): void {
    this.remember();
    const [here, after] = [this.stops[i], this.stops[i + 1]];
    const t = this.next(here.t, here.id, id);
    const later = this.next(t, id, after.id) - after.t;
    for (const s of this.stops.slice(i + 1)) {
      s.t += later;
      delete s.free;
    }
    this.legs.splice(i, 1, { type: 'auto' }, { type: 'auto' });
    this.stops.splice(i + 1, 0, { id, t });
    this.changed();
    this.where.look(i + 1);
    void this.search(`Added ${nameOf(id)} as stop ${i + 2}.`);
  }

  /** A leg chosen on the map of orbits: its stops in the chain, as one Undo step, and then the dates that come closest to its v∞. */
  private planLeg(c: LegChoice, orbit: Orbit): void {
    this.remember();
    const kept = this.stops.slice(0, c.keep);
    const rest = this.stops.slice(c.rest);
    const stops = kept.slice();
    const legs = this.legs.slice(0, c.keep - 1);
    const next = (id: string) => this.next(stops[stops.length - 1].t, stops[stops.length - 1].id, id);
    for (const id of c.add) {
      stops.push({ id, t: next(id) });
      legs.push({ type: 'auto' });
    }
    if (rest.length) {
      const later = next(rest[0].id) - rest[0].t;
      legs.push({ type: 'auto' }, ...this.legs.slice(c.rest));
      stops.push(...rest.map(({ id, t }) => ({ id, t: t + later })));
    }
    this.stops = stops;
    this.legs = legs;
    this.changed({ aim: { leg: c.leg, out: c.out, in: c.in }, orbit });
    this.where.look(c.leg);
    void this.search(c.add.length ? `Added ${c.add.map(nameOf).join(' and ')}.` : `Leg ${c.leg + 1} is asked for.`);
  }

  /**
   * A suggested route becomes the chain, on the dates found for it: one Undo step. Without them they are looked for,
   * around the departure the list goes by.
   */
  private useRoute(r: RoutePlan, found: FoundDates | null): void {
    this.remember();
    const around = this.routeStart();
    const { seq, times, legs } = this.routeChain(r, around);
    const now = found ?? { times, legs };
    this.stops = seq.map((id, i) => ({ id, t: now.times[i] }));
    this.legs = now.legs.map((l) => ({ ...l }));
    const said = `The chain is now ${seq.map(nameOf).join(', ')}.`;
    if (!found) {
      this.changed();
      this.where.look(null);
      void this.search(said);
      return;
    }
    // (A search under way was for the chain before.)
    this.finding = {};
    this.searching = false;
    this.searched.unshift({ found: found.times[0], around });
    this.foundTimes = found.times;
    this.changed(r.orbits ? { explored: r.orbits } : null, found);
    this.where.look(null);
    this.status.dataset.search = 'done';
    this.status.textContent = [said, this.foundText(found, seq, null, found.at > 0), r.orbits && keptText(this.view.look, r, found, this.view.mu)].filter(Boolean).join(' ');
  }

  /**
   * Dates for a tour explored on the Tisserand Graph, found as a route's are: the chain is not touched until there are some, and
   * then it is that tour, as one Undo step. Dates on which every leg keeps near the orbit picked for it come first, also those farther away; only when
   * there are none, the cheapest. Null then; else why there are none.
   */
  private async findExplored(plan: RoutePlan): Promise<NoDates | null> {
    const mine = (this.findingExplored = {});
    const say = (state: string, text: string) => {
      this.status.dataset.search = state;
      this.status.textContent = text;
    };
    // (The list of routes has the same workers: it goes on when it is looked at again.)
    this.routes.pause();
    const job = this.datesJob(plan);
    const ranges = this.searchRanges().length;
    const { from, to, until } = this.departures(this.searchYears, this.routeStart());
    const leaving = `leaving from ${this.view.date(from)} to ${this.view.date(to)}`;
    // (How long it takes at the least, as the search has it. Planet positions end some day.)
    const least = job.tries[0].search.tof.reduce((a, [lo], i) => {
      const r = job.legs[i].resonance;
      return a + (r ? (r === 'half' ? 0.5 : r.m) * this.periodOf(job.seq[i]) : lo);
    }, 0);
    const end = this.range.to;
    if (from + least > end) {
      say('none', `As explored it takes ${longTime(this.view, plan.legs.reduce((a, l) => a + l.tof, 0))}, and even the fastest flights the search tries would end after ${this.view.noun} positions do, on ${this.view.date(end)}. Your chain is as it was, and so is what you explored: go back a step, or leave earlier.`);
      this.findingExplored = null;
      return { tooLong: true };
    }
    const late = this.outlasts(plan) ? ` As explored it ends after ${this.view.noun} positions do, on ${this.view.date(end)}: only faster ways could be tried.` : '';
    say('busy', `Looking for dates for ${plan.stops.map(nameOf).join(', ')}, ${leaving}…`);
    let found: FoundDates | null = null;
    try {
      const all = await this.host.routeDates.dates([job], (_, f) => {
        found = f;
      });
      if (this.findingExplored !== mine) return { stopped: true };
      if (!all || !found) {
        say('stopped', 'The search was stopped: press Find dates to look again.');
        return { stopped: true };
      }
    } catch (e) {
      if (this.findingExplored === mine) say('failed', `The search failed: ${(e as Error).message}`);
      this.host.routeDates.stop();
      return {};
    } finally {
      if (this.findingExplored === mine) this.findingExplored = null;
    }
    // (The ranges were gone through once for dates near the orbits, and again for any.)
    const last: FoundDates = found;
    const got = { ...last, at: last.at % ranges };
    if (got.flyable) {
      this.useRoute(plan, got);
      return null;
    }
    const why = this.whyNone(got.result, until);
    say('none', `No dates found where every flyby is high enough, ${leaving}${ranges > 1 ? ' and farther' : ''}${why}${late} Your chain is as it was, and so is what you explored: change a step, or the search range.`);
    return {};
  }

  /** When a tour explored would end, leaving on the date its dates are looked for around, if planet positions end before that (`last`). */
  private outlasts(plan: RoutePlan): { at: number; last: number } | null {
    const at = this.routeChain(plan, this.routeStart()).times.at(-1)!;
    return at > this.range.to ? { at, last: this.range.to } : null;
  }

  private dropExplored(): void {
    if (!this.findingExplored) return;
    this.findingExplored = null;
    this.host.routeDates.stop();
    this.status.textContent = '';
    delete this.status.dataset.search;
  }

  /** Where the dates of routes are looked for: around the departure there is, or if that is before the mission starts, from its start on. */
  private routeStart(): number {
    const { epoch } = this.host.plan();
    const around = this.around();
    return around < epoch ? this.startOf(epoch) + Math.round(this.searchYears * this.view.range.size) * this.view.tick : around;
  }

  /** A route as a chain that leaves at t, on the flight times it was found with. */
  private routeChain(r: RoutePlan, t: number): { seq: string[]; times: number[]; legs: LegSpec[] } {
    return {
      seq: [...r.stops],
      times: r.stops.map((_, i) => (i === 0 ? t : (t += Math.round(r.legs[i - 1].tof / this.view.tick) * this.view.tick))),
      legs: r.legs.map((l): LegSpec => (l.resonance ? { resonance: { ...l.resonance }, crank: l.crank } : { type: 'auto', ...(l.revs ? { revs: l.revs } : {}) })),
    };
  }

  /** The search for a route's dates: the one “Search dates” would do for it as the chain. For a tour explored, first for dates that keep near its orbits. */
  private datesJob(r: RoutePlan): DatesJob {
    const around = this.routeStart();
    const chain = this.routeChain(r, around);
    const to = r.stops[r.stops.length - 1];
    const of = { central: this.view.central, windowDays: null, ...chain, arrivalOrbit: arrivalOrbit(to, this.captureFor(to)) };
    return {
      central: of.central, seq: of.seq, legs: of.legs, arrivalOrbit: of.arrivalOrbit,
      tries: (r.orbits ? [this.tourAim(r, r.orbits), null] : [null]).flatMap((aim) => this.searchRanges().map((years) => {
        const { job, over } = this.searchJob(years, around, { ...of }, aim);
        return { search: job.search!, over };
      })),
    };
  }

  /** The orbits of a tour explored, and how often each leg may go around on its own before it goes on. (From the launch it need not: that can be later.) */
  private tourAim({ stops, legs }: RoutePlan, orbits: readonly Orbit[]): TourAim {
    return { orbits, laps: legs.map(({ resonance, revs }, i) => (resonance || !i ? revs : Math.max(revs, lapsOn(orbits[i], Math.max(this.periodOf(stops[i]), this.periodOf(stops[i + 1])), this.view.mu)))) };
  }

  /** The capture there would be with this last stop. */
  private captureFor(id: string): Arrival | null {
    // (By its moons, the capture is only a loose orbit to begin the tour from.)
    if (this.capture?.moons) return hasTour(id) ? { ...looseCapture(id), moons: true } : null;
    return this.capture && captureAt(id, this.capture, soiOf(id));
  }

  /** What is in the map's place now: the top-down map, suggested routes, or where the next pass can go. */
  private inPlace(what: InPlace): void {
    this.strip.classList.toggle('where', what !== 'map');
    this.room?.enlarge(this.large.has(what));
    this.draw();
  }

  /** The view in the map's place, which is `what`, as large as the tab, or no longer. */
  private enlarge(what: InPlace, on: boolean): void {
    if (on) this.large.add(what);
    else this.large.delete(what);
    this.room?.enlarge(on);
    this.draw();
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
      setByFlight(this.stops, i);
      tofs.splice(i - 1, 2, Math.max(30 * this.view.tick, this.legRef(i)));
      for (let j = i; j < this.stops.length; j++) this.stops[j].t = this.stops[j - 1].t + tofs[j - 1];
    }
    this.changed();
  }

  // -- The last stop --------------------------------------------------------------

  /** The field for one end of the capture orbit. */
  private captureEnd(end: keyof CaptureOrbit, name: string): FlybyDistance {
    const to = (alt: number): CaptureOrbit => ({ ...this.capture!, [end]: alt, ...(end === 'periapsis' && shapeOf(this.capture!) === 'circular' ? { apoapsis: alt } : {}) });
    return new FlybyDistance(NaN, () => this.lastId, {
      name,
      lowest: () => captureFault(this.lastId, { periapsis: -Infinity, apoapsis: 0 }, soiOf(this.lastId))!.limit,
      lowestIs: () => `the lowest safe altitude at ${nameOf(this.lastId)}`,
      refuse: (alt, dir) => this.captureRefused(to(alt), end, dir !== 0),
      set: (alt, dir) => this.setCapture(to(alt), dir ? end : null),
      gesture: (open) => this.holds(open),
    });
  }

  private readonly holds = (open: boolean): void => {
    this.holding = open;
    this.stepped = null;
  };

  /** Why the orbit cannot be this, with one end just set; null: it can. */
  private captureRefused(c: CaptureOrbit, set: keyof CaptureOrbit, step: boolean): string | null {
    const id = this.lastId, limit = (alt: number) => fromSurface(alt, id);
    // (Stepped to a circle, the field would be gone from under the pointer.)
    if (step && shapeOf(c) === 'circular' && shapeOf(this.capture!) !== 'circular') return `${limit(c.periapsis)} is the ${set === 'periapsis' ? 'apoapsis' : 'periapsis'}. For a circle, choose “Capture: circular”.`;
    const fault = captureFault(id, c, soiOf(id));
    if (!fault) return null;
    return fault.what === 'low' ? `The lowest safe altitude at ${nameOf(id)} is ${limit(fault.limit)}.`
      : fault.what === 'far' ? `${nameOf(id)}’s sphere of influence ends at ${limit(fault.limit)}: the orbit must stay inside it.`
        : set === 'periapsis' ? `The periapsis cannot be above the apoapsis, ${limit(c.apoapsis)}.` : `The apoapsis cannot be below the periapsis, ${limit(c.periapsis)}.`;
  }

  /** Capture into an orbit at the last stop, or fly by. The stops and plots stay as they are; what the chain costs changes. `stepped`: the end that was, one of a run. */
  private setCapture(c: Arrival | null, stepped: keyof CaptureOrbit | null = null): void {
    if (JSON.stringify(c) !== JSON.stringify(this.capture)) {
      this.rememberRun(stepped ?? 'capture', !!stepped);
      this.capture = c;
      this.last = null;
      this.useBtn.disabled = true;
      this.request();
      this.draw();
    }
    this.syncCapture();
  }

  private syncCapture(): void {
    const c = this.capture;
    // (Bodies whose moons are all too small say so; those without any have nothing to say.)
    const small = moonsTooSmall().includes(this.lastId);
    if (this.view.system.root && (small || hasTour(this.lastId))) {
      this.moonsOption.disabled = small;
      this.moonsOption.textContent = small ? 'Its moons are too small for flybys' : 'Capture with its moons';
      if (!this.moonsOption.parentElement) this.arrival.append(this.moonsOption);
    } else this.moonsOption.remove();
    const moons = !!c?.moons;
    this.arrival.value = c ? (moons ? 'moons' : shapeOf(c)) : 'flyby';
    this.moonsBtn.hidden = !moons;
    const circular = !!c && shapeOf(c) === 'circular';
    this.periapsis.rename(circular ? 'Orbit' : 'Periapsis');
    this.periapsis.root.hidden = !c || moons;
    this.apoapsis.root.hidden = !c || circular || moons;
    if (c) {
      this.periapsis.show(c.periapsis);
      this.apoapsis.show(c.apoapsis);
    }
  }

  /** On with the moons of the last stop: from the chain as it is. */
  private toMoons(): void {
    const r = this.last?.result;
    const at = r && chainArrival(r);
    if (!at) {
      this.status.textContent = 'The chain has to reach its last stop first: Search dates finds dates that work.';
      return;
    }
    this.host.openMoons(this.lastId, { ...at, fly: async (out) => (await this.fly(out)) === true });
  }

  /** The plan or its flight changed: what it passes, and whether it arrives where there are moons to go on with. */
  arrivalChanged(): void {
    if (this.visible) this.reopen();
    this.arrives = this.view.system.root ? { a: this.host.arrival(), kept: this.host.tour() } : { a: null, kept: null };
    this.syncOffer();
  }
  private arrives: { a: FoundArrival | null; kept: KeptTour | null } = { a: null, kept: null };

  /** What the flight has for the chain: itself, when the chain is another, and the moons where it arrives. */
  private syncOffer(): void {
    const { a, kept } = this.arrives;
    const f = this.flown && !this.untouched && !this.likeFlight() ? this.flown.stops.stops : null;
    const passes = f && f.length - (f[0].altitude === null ? 1 : 0);
    const key = [a && !kept ? `${a.body} ${this.view.date(a.t)}` : '', kept?.body ?? '', passes ?? ''].join('|');
    if ((this.offer.dataset.at ?? '||') === key) return;
    this.offer.dataset.at = key;
    this.offer.hidden = !a && !kept && !f;
    this.offer.replaceChildren(
      ...(f ? [el('span', { textContent: `Your flight passes ${passes === 1 ? `one ${this.view.noun}` : `${this.view.noun}s ${passes} times`}.` }), btn('Show your flight', () => this.takeFlight(), 'small', 'Show your flight as the chain, in place of this one (Undo brings it back)')] : []),
      ...(kept ? [el('span', { textContent: `Your plan goes on at ${nameOf(kept.body)} by its moons.` }), btn('Open the tour…', () => this.host.openMoons(kept.body, null), 'small')]
        : a ? [el('span', { textContent: `Your plan reaches ${nameOf(a.body)} on ${this.view.date(a.t)}.` }), btn('Capture with its moons…', () => this.host.openMoons(a.body, null), 'small')] : []));
  }

  // -- The flight that is open -------------------------------------------------------

  /** Look at the flight as it is known now. True when it passes others than before, or at other times. */
  private lookAtFlight(): boolean {
    const now = this.view.system.root ? this.host.flight() : null;
    if (!now || now.result === this.seenFlight) return false;
    this.seenFlight = now.result;
    const stops = flightStops(now.result, now.plan, this.view.system);
    const was = this.flown?.stops;
    if (!stops && !was) return false;
    const same = (x: FlightStops, y: FlightStops) => x.stops.length === y.stops.length && JSON.stringify(x.capture) === JSON.stringify(y.capture) && x.stops.every((s, i) => s.id === y.stops[i].id && Math.abs(s.t - y.stops[i].t) < SAME_PASS);
    if (stops && was && same(stops, was)) return false;
    this.flown = stops && { of: now, stops, chain: null, at: stops.stops.map((s) => s.t) };
    return true;
  }
  private seenFlight: ReplayResult | null = null;

  /** The chain is the flight's, as it was shown. */
  private isFlight(): boolean {
    const f = this.flown;
    return !!f?.chain && !this.fitting && this.stops.length === f.at.length && this.stops.every((s, i) => s.id === f.chain!.seq[i] && s.early !== undefined && Math.abs(s.t - f.at[i]) < 1)
      && JSON.stringify(this.legs) === JSON.stringify(f.chain.legs) && JSON.stringify(this.capture) === JSON.stringify(f.chain.capture);
  }

  /** It goes by the same bodies within a day or two of the flight (it may be what the flight was made with). */
  private likeFlight(): boolean {
    const f = this.flown!.stops.stops;
    return f.length === this.stops.length && f.every((s, i) => s.id === this.stops[i].id && Math.abs(s.t - this.stops[i].t) < 2 * this.view.tick);
  }

  /** The flight in place of the player's chain, as one Undo step. */
  private takeFlight(): void {
    this.remember();
    this.showFlight();
  }

  /** The flight becomes the chain: its stops at once, its legs as soon as the positions of their planets are there. */
  private showFlight(): void {
    const f = this.flown!;
    this.fitting = true;
    const early = headStarts(f.stops, this.view.system);
    this.stops = f.stops.stops.map(({ id, t }, i) => ({ id, t, early: early[i] }));
    this.legs = this.stops.slice(1).map(() => ({ type: 'auto' }));
    this.capture = f.stops.capture;
    // (A search under way was for the chain before.)
    this.finding = {};
    this.searching = false;
    this.pending = null;
    this.changed();
  }

  /** The chain was changed before its legs were there: it is the player's now, with plain legs. */
  private stopFitting(): void {
    this.fitting = false;
    this.near?.release();
    this.near = null;
  }

  /** The flight's legs, now if the positions are there; else they are asked for first, before those for the plots. True when it has them. */
  private fit(): boolean {
    const f = this.flown!;
    if (this.near?.of !== f) {
      this.near?.release();
      const near: NonNullable<typeof this.near> = { of: f, ready: false, release: () => {} };
      this.near = near;
      const pins = this.nearStops(f.stops).map(([ta, tb]) => this.host.requireEphemeris(ta, tb, () => {}));
      near.release = () => pins.forEach((p) => p.release());
      near.ready = this.nearStops(f.stops).every(([ta, tb]) => this.eph.coversRange(ta, tb));
      if (!near.ready) void Promise.all(pins.map((p) => p.ready)).then(() => {
        near.ready = true;
        if (this.near === near) this.draw();
      });
    }
    if (!this.near!.ready) return false;
    f.chain ??= flightChain(this.eph.physics, f.stops, f.of.result, f.of.plan, this.view.system);
    this.fitting = false;
    this.legs = f.chain.legs.map((l) => ({ ...l }));
    f.at = f.stops.stops.map((s) => s.t);
    // A return to a planet is on the date that planet is back, hours from the flown one; what follows stays on its own.
    const { length } = this.returns();
    const first = this.legs.findIndex((l) => l.resonance);
    this.stops.forEach((s, i) => {
      if (this.legs[i - 1]?.resonance) s.guessed = length(i - 1);
      if (first >= 0 && i > first + 1) s.dated = true;
    });
    this.changed();
    return true;
  }

  /** The times positions are needed for around a flight's stops: all of a return to the same body, whose date is looked for. */
  private nearStops(f: FlightStops): [number, number][] {
    const early = headStarts(f, this.view.system);
    const within = (t: number) => Math.max(this.range.from, Math.min(this.range.to, t));
    return f.stops.map((s, i): [number, number] => {
      const next = f.stops[i + 1];
      const room = early[i] + 2 * this.view.tick;
      return [within(s.t - room), within(next?.id === s.id ? s.t + 1.4 * (next.t - s.t) : s.t + room)];
    });
  }

  /** The chain as the flight flew it: without the legs that are no single arc, and what follows from them. */
  private asFlown(r: ChainResult): ChainResult {
    const gaps = this.isFlight() ? this.flown!.chain!.gaps : [];
    if (!gaps.some((g) => g)) return r;
    const none = [NaN, NaN, NaN] as [number, number, number];
    const n = r.legs.length;
    return {
      ...r, ok: false, totalDv: NaN, cost: Infinity,
      legs: r.legs.map((l, i) => (gaps[i] ? { ...l, v1: none, v2: none, note: gaps[i] } : l)),
      flybys: r.flybys.map((f, i) => (gaps[i] || gaps[i + 1] ? { ...f, vInfIn: none, vInfOut: none, vInfInMag: NaN, vInfOutMag: NaN, rpPowered: NaN, periapsisDv: NaN, mismatch: NaN, poweredBelowMin: false, poweredBelowSurface: false } : f)),
      ...(gaps[0] ? { departureVInf: none, c3: NaN, departureDv: NaN } : {}),
      ...(gaps[n - 1] ? { arrivalVInf: NaN, arrivalDv: NaN } : {}),
    };
  }

  /** Beside the altitudes, which change it: the capture's burn, and what the ship has left by then. (While planet positions load it stays as it was, as the tables do.) */
  private showCost(r: ChainResult | null): void {
    this.captureCost.hidden = !this.capture;
    if (!r || !this.capture) return;
    const plan = this.host.plan();
    const flybys = r.flybys.reduce((s, f) => s + f.periapsisDv, 0);
    const known = Number.isFinite(r.totalDv);
    const key = known ? `${Math.round(r.departureDv)} ${Math.round(flybys)} ${Math.round(r.arrivalDv)}` : '';
    if (this.costShown?.plan === plan && this.costShown.key === key) return;
    this.costShown = { plan, key };
    const left = known ? leftForCapture(plan, r.departureDv, flybys) : null;
    this.captureCost.classList.toggle('bad', left !== null && left < r.arrivalDv);
    this.captureCost.textContent = known ? `Takes ${fmtDv(r.arrivalDv)}${left === null ? '' : left > 0 ? `; the ship has ${fmtDv(left)} left for it` : '; the ship has nothing left for it'}` : '—';
  }
  private costShown: { plan: MissionPlan; key: string } | null = null;

  /** A resonant leg that cannot be one any more goes back to a plain leg. */
  private dropBadResonances(): void {
    this.legs = dropBadResonances(this.stops.map((s) => s.id), this.legs);
  }

  /** The sequence or a leg's settings changed: rebuild the panels around the new dates. `found`: what a search found for it as it is now. */
  private changed(asked: Asked | null = null, found: FoundDates | null = null): void {
    this.dropBadResonances();
    // (What was asked of a leg was about the chain as it was.)
    this.asked = asked;
    this.where.ask(asked);
    // (The capture is at whichever stop is last now.)
    this.capture = this.captureFor(this.lastId);
    // (Dates found have the returns where they belong.)
    if (!found) this.settleReturns();
    // The last result is for another chain: "Use this chain" waits for the next one.
    this.last = null;
    this.status.textContent = this.status.title = '';
    delete this.status.dataset.search;
    this.where.expire();
    this.routes.expire();
    this.useBtn.disabled = true;
    this.renderStops();
    if (found) {
      const { times, result, legs, flyable } = found;
      this.last = { type: 'chain', id: 0, times, result, legs, flyable, sides: result.flybys.map((f) => turnSide(f.vInfIn, f.vInfOut)), evaluations: 0, ms: 0 };
      this.render(this.last);
    }
    this.request();
    this.draw();
    if (this.isFlight()) {
      const { leaves } = this.flown!.stops;
      this.status.textContent = this.status.title = `This is your flight${leaves === null ? '' : `, up to ${nameOf(this.lastId)}, which it leaves again on ${this.view.date(leaves)}`}. Changing it here does not change the flight.`;
    }
  }

  /** Dates moved (a drag, a step, a date set): update in place. */
  private moved(): void {
    this.syncDates();
    this.request();
    this.draw();
  }

  private renderStops(): void {
    // (Safari lets go of the scroll position while the legs are replaced.)
    if (this.room) this.room.keep(() => this.replaceStops());
    else this.replaceStops();
  }

  private replaceStops(): void {
    const n = this.stops.length;
    this.dates = [];
    this.grips = [];
    const rows: HTMLElement[] = [];
    this.stops.forEach((s, i) => {
      const sel = el('select', { className: 'ui-input', title: `Stop ${i + 1} body` });
      for (const b of this.view.picks) sel.append(el('option', { value: b.id, textContent: b.name }));
      sel.value = s.id;
      sel.onchange = () => {
        this.remember();
        s.id = sel.value;
        delete s.early;
        this.dropBadResonances();
        // A new body changes the legs on both sides: both go back to their Hohmann times (later legs keep theirs).
        this.resetLeg(i);
        this.resetLeg(i + 1);
        this.changed();
      };
      const derived = i > 0 && !!this.legs[i - 1].resonance;
      const date = new TimeField({
        label: 'on', name: `Stop ${i + 1} date`, ...(this.view.tick < DAY ? { precision: 'second', part: 'hour' } as const : { precision: 'day', part: 'day' } as const),
        set: (t, dir) => this.setStop(i, t, dir !== 0),
        gesture: this.holds,
      });
      date.setDisabled(derived);
      this.dates.push(date);
      const role = i === 0 ? 'Depart' : i === n - 1 ? 'Arrive' : 'Flyby';
      const what = `Move stop ${i + 1} (${nameOf(s.id)})`;
      const grip = button('', null, 'icon grip pl-grip', { title: `${what}: drag, or press the arrow keys`, ariaLabel: `${what}, ${role}: arrow keys change its place` });
      grip.append(el('span', { className: 'pl-grip-dots', textContent: '⠿', ariaHidden: 'true' }), el('span', { className: 'pl-grip-name', textContent: `${i + 1}. ${role}` }));
      stopDrag(this.list, grip, i, (to) => this.move(i, to));
      this.grips.push(grip);
      const rm = btn('✕', () => this.removeStop(i), 'pl-rm', `Remove stop ${i + 1}`);
      rm.disabled = n <= 2;
      rows.push(el('div', { className: 'pl-stop', dataset: { stop: String(i + 1) } },
        el('div', { className: 'pl-stop-row' }, grip, sel, rm, el('div', { className: 'pl-stop-date', title: derived ? 'Set by the resonance of the leg before it' : '' }, date.root))));
    });
    rows[n - 1].append(this.captureRow);
    this.syncCapture();
    this.list.replaceChildren(...rows);
    this.active = -1;
    this.renderKey();
    this.passes = new Map(this.stops.slice(1, -1).map((s, i) => [i + 1, new PassView(i + 2, s.id, nameOf(s.id), muOf(s.id), this.view)]));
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
    this.settleFirst();
    // (Midnights of two clocks are a minute apart: that much short of it is still that many days. setFlightTime sees to the rest.)
    if (i > 0 && !(t - this.time(i - 1) >= this.minTof - Math.min(DAY_SLACK, this.view.tick / 100))) return `Stop ${i + 1} must come at least ${this.view.long(this.minTof)} after stop ${i}.`;
    this.rememberRun(i, step);
    let from = this.times;
    if (!step) {
      // Later stops keep their flight times, without what a snap before this stop did to them. Earlier stops stay.
      for (const { free } of this.stops) if (free && free.at <= i) from = unsnapped(from, free);
      from = from.map((x, j) => (j < i ? this.time(j) : x));
    }
    this.setTimes(i === 0 ? this.timesWith(0, t, null, from) : this.timesWith(i - 1, null, t - this.time(i - 1), from));
    setDated(this.stops, i);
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
      p.win = p.home = plotWindow(this.day(this.time(k)), (this.time(k + 1) - this.time(k)) / this.view.tick, this.legRef(k + 1) / this.view.tick, this.zoom, MIN_TOF_DAYS);
      p.view.setHome(windowView(p.home));
    });
    this.syncZoom();
  }

  /** Leg i's panel (1-based): its plot with the dot's dates under it, the passes at its ends (or the launch), and its settings. */
  private legPanel(i: number): Panel {
    const ends = [this.passes.get(i - 1)?.card('from'), this.passes.get(i)?.card('to')].filter((c) => !!c);
    const passes = ends.length > 0 && el('div', { className: `pl-passes${ends.length > 1 ? ' two' : ''}` }, ...ends);
    const info = el('div', { className: 'pl-leg-info' });
    const head = el('div', { className: 'pl-leg-head' }, el('div', { className: 'pl-card-title', textContent: `Leg ${i}: ${nameOf(this.stops[i - 1].id)} to ${nameOf(this.stops[i].id)}` }));
    const root = el('div', { className: 'pl-legplot-card', dataset: { leg: String(i), kind: this.legs[i - 1].resonance ? 'resonant' : 'plot' } }, head);
    if (this.legs[i - 1].resonance) {
      root.append(this.legControls(i), ...(passes ? [passes] : []), info, el('div', { className: 'hint', textContent: 'No plot: the resonance sets this leg\'s flight time, so it cannot be made longer or shorter. Move its flyby date with the leg before it. Moving the flyby after it moves this whole leg, and the leg before it changes length.' }));
      return { root, info, plot: null };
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
      dotLabel: `Leg ${i} dot: left and right arrows change the ${i === 1 ? 'departure' : 'flyby'} date, up and down the flight time, ${this.view.tick === DAY ? `a day at a time, ${KEY_DAYS[1]} days` : `a step at a time, ${KEY_DAYS[1]} steps`} with Shift`,
      x: { title: i === 1 ? 'Departure date' : 'Flyby date', kind: 'date', time: this.at },
      y: { title: 'Flight time', kind: 'days', per: this.view.system.time.size / this.view.tick, unit: this.view.system.time.unit },
      square: true,
      limits: () => this.zoomLimits(k),
      snap: (p, from) => this.snapDot(k, p, from),
      preview: (p) => this.preview(k, p),
      begin: () => {
        this.settleFirst();
        this.remember();
        this.active = k;
        this.rest = this.whole(k);
      },
      place: (p) => this.place(k, this.at(p.x), p.y * this.view.tick, p.off),
      end: (canceled) => {
        this.active = -1;
        if (canceled) this.takeBack();
        else this.draw();
      },
      key: (dx, dy, big, repeat) => {
        // Holding a key down is one change to undo.
        this.settleFirst();
        if (!repeat) this.remember();
        const step = KEY_DAYS[big ? 1 : 0] * this.view.tick;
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
      el('span', {}, i === 1 ? 'Departure ' : 'Flyby date ', dep), el('span', {}, 'Flight time ', tof)), ...(passes ? [passes] : []), ...(i === 1 ? [this.launch] : []), this.legControls(i), info);
    const home = plotWindow(0, 100, 100, this.zoom, MIN_TOF_DAYS);
    return { root, info, plot: { view, win: home, home, grid: null, picture: null, dep, tof, cheapest, seen: '', goal: null, key: '', job: null } };
  }

  /**
   * How far leg k's plot (0-based) zooms: departures where the plots reach, flight times from the shortest
   * to three times the leg's reference (or as wide as departures go). The plots have no other date rule: a leg's
   * departure is the arrival before it, wherever that is.
   */
  private zoomLimits(k: number): PlotLimits {
    const { tick } = this.view;
    const tof = (this.time(k + 1) - this.time(k)) / tick;
    const { x, y } = this.panels[k].plot!.view.goal!;
    const longest = Math.max(WIDEST, (3 * this.legRef(k + 1)) / tick, 1.5 * tof);
    return {
      x: { lo: Math.min(this.day(this.range.from), x[0]), hi: Math.max(this.day(this.range.to), x[1]), min: NARROWEST, max: WIDEST },
      y: { lo: Math.min(MIN_TOF_DAYS, y[0]), hi: Math.max(longest, y[1]), min: NARROWEST, max: longest },
    };
  }

  /** Move leg k's (0-based) dot; null leaves that axis alone. `off`: the part of a day it is off whole days, on the free-flyby line. */
  private place(k: number, dep: number | null, tof: number | null, off?: PlotPoint): void {
    const was = this.active === k ? this.rest : this.whole(k);
    this.setTimes(this.timesWith(k, dep, tof, was));
    // Across is a date: the one the dot is left on, as if it had been typed. Up and down is a flight time, which is what stays; but whole days
    // from a date that was typed are another such date.
    if (dep !== null && Math.abs(dep - was[k]) > 1e-3) setDated(this.stops, k);
    const days = tof === null ? 0 : (tof - (was[k + 1] - was[k])) / this.view.tick;
    if (Math.abs(days - Math.round(days)) * this.view.tick > 1e-3) setByFlight(this.stops, k + 1);
    const s = this.lineStop(k);
    if (off && s !== null) this.stops[s].free = off.x ? { at: stretchedLeg(resonantFlags(this.legs), k) + 1, by: off.x * this.view.tick } : { at: k + 1, by: off.y * this.view.tick };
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
    const anchor = from ? this.dotAt(rest, k) : { x: this.day(this.startOf(this.at(p.x))), y: 0 };
    const free = this.snapFree(k, p, anchor, box, rest);
    if (free) return { ...free, ok: true };
    const dep = snapStep(p.x, anchor.x, 1, ...box.x);
    const tof = snapStep(p.y, anchor.y, 1, ...box.y);
    if (Number.isNaN(dep) || Number.isNaN(tof)) return null;
    return { ...this.dotAt(this.timesWith(k, this.at(dep), tof * this.view.tick, rest), k), ok: true };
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
        const t = this.timesWith(k, this.at(q.x), q.y * this.view.tick, rest);
        const d = this.dotAt(t, k);
        // (Moved by the shortest flight time of the leg before: the dot cannot be there.)
        return Math.abs(d.x - q.x) + Math.abs(d.y - q.y) < 1e-6 ? this.local(t, false) : null;
      },
    });
  }

  /** The chain with leg k's dot at a place, worked out for just those dates (the grid's cells may be days apart). */
  private preview(k: number, p: PlotPoint): Preview {
    const now = this.dotAt(this.times, k);
    const t = p.x === now.x && p.y === now.y ? this.times : this.timesWith(k, this.at(p.x), p.y * this.view.tick, this.whole(k));
    const r = this.local(t);
    const rows = [this.view.long(p.y * this.view.tick)];
    const title = `${this.view.date(t[k])} → ${this.view.date(t[k + 1])}`;
    if (!r) return { title, rows: [...rows, t[0] < this.range.from || t[t.length - 1] > this.range.to ? `Outside ${this.rangeText()}` : 'Loading planet positions'] };
    const { total, flyable } = this.costOf(r);
    const vOut = k === 0 ? Math.sqrt(r.c3) : r.flybys[k - 1].vInfOutMag;
    if (this.mode === 'leg' && Number.isFinite(vOut)) rows.push(`Leaves at v∞ ${kms(vOut)}`);
    if (!Number.isFinite(total)) return { title, rows: [...rows, 'No chain for these dates'] };
    const stop = this.lineStop(k);
    const f = stop === null ? null : r.flybys[stop - 1];
    if (f && verdict(f) === 'ok') rows.push(`Free flyby of ${nameOf(f.body)}${f.rpPowered < this.view.hardly(f.body) ? `, passes at ${fromSurface(f.rpPowered - f.radius, f.body)}` : ''}`);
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
      // (Positions may have come during the drag.)
      this.setLoading(h.stops);
      this.settleReturns();
    }
    this.moved();
  }

  /** Put leg k's dot on a cell of its grid. */
  private goTo(k: number, g: LegGrid, c: number): void {
    this.remember();
    const p = cellAt(g.win, c);
    this.place(k, this.at(p.x), p.y * this.view.tick);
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
      const own = ratioOf(leg.resonance);
      for (const r of RATIOS.some((x) => x === own) ? RATIOS : [...RATIOS, own]) ratio.append(el('option', { value: r, textContent: r === 'half' ? 'Half a period (far side)' : `${r} (${r.split(':')[0]} body periods, ${r.split(':')[1]} spacecraft rev${r.split(':')[1] === '1' ? '' : 's'})` }));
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
        const crank = slider({ className: 'pl-crank', min: '-180', max: '180', step: '1', value: String(Math.round(((leg.crank ?? 0) * 180) / Math.PI)), title: `Leg ${i} crank angle` });
        const out = el('span', { className: 'ui-range-value pl-crank-out', textContent: `crank ${crank.value}°` });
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
        controls.push(el('div', { className: 'ui-range-row pl-crank-row' }, crank, out));
      }
    } else {
      const revs = el('select', { className: 'ui-input', title: `Leg ${i} revolutions` });
      for (let k = 0; k <= Math.max(MAX_REVS, leg.revs ?? 0); k++) revs.append(el('option', { value: String(k), textContent: k === 0 ? '0 revolutions' : `${k} full revolution${k > 1 ? 's' : ''}` }));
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
    return `Leg ${i}: ${nameOf(this.stops[i - 1].id)} → ${nameOf(this.stops[i].id)}, ${this.view.long(this.time(i) - this.time(i - 1))} (${sameBody ? 'one period' : 'Hohmann'} ${this.view.short(this.legRef(i))})`;
  }

  private syncBudget(): void {
    this.budgetOut.textContent = `${this.cap()} km/s`;
    this.settingsNote();
  }

  /** The budget as shown, km/s. */
  private cap(): string {
    return Number(this.budget.value).toFixed(this.view.speed < 0.5 ? 2 : 1);
  }

  private settingsNote(): void {
    foldNote(this.settings, `${this.cap()} km/s, search ±${this.searchYears} ${this.searchYears === 1 ? this.view.range.unit.slice(0, -1) : this.view.range.unit}`);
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
    const b = nearestWithinBudget(plots.map((p) => p.grid!), this.times, cap, this.view.tick);
    if (!b) {
      this.status.textContent = 'No dates in these plots bring the chain within the budget with every flyby high enough. Try a wider zoom, Search dates, a bigger budget or another sequence.';
      return;
    }
    this.goTo(b.leg, this.panels[b.leg].plot!.grid!, b.cell);
    this.status.textContent = `Moved leg ${b.leg + 1} (${nameOf(this.stops[b.leg].id)} → ${nameOf(this.stops[b.leg + 1].id)}) to leave on ${this.view.date(this.time(b.leg))} and fly for ${this.view.long(this.time(b.leg + 1) - this.time(b.leg))}.`;
  }

  // -- Plots ------------------------------------------------------------------------

  /** The plan was edited: the report of what was applied is about an earlier one. */
  planChanged(plan: MissionPlan): void {
    this.useStale.check(plan);
    if (this.visible) this.reopen();
    // (What the ship has for the capture.)
    if (this.visible && this.capture) this.draw();
  }

  /** The stops the tab opens with: a chain that can be flown and leaves after the mission starts. */
  private opening(): Stop[] {
    const { seq, times } = openingChain(this.host.plan().epoch, this.view);
    return seq.map((id, i) => ({ id, t: times[i] }));
  }

  /** Another mission may have begun since the tab opened with its chain, or the flight is another: while nobody has changed the chain, it goes along. */
  private reopen(): void {
    const other = this.lookAtFlight();
    if (!this.untouched) return;
    if (this.flown) {
      if (other || !(this.fitting || this.isFlight())) this.showFlight();
      return;
    }
    const now = this.opening();
    if (now[0].t === this.time(0) && !this.ofFlight) return;
    this.stopFitting();
    this.stops = now;
    this.legs = [{ type: 'auto' }, { type: 'auto' }];
    this.capture = null;
    this.changed();
  }

  /** The tab is shown: hold the ephemeris the plots need and draw them. */
  show(): void {
    this.visible = true;
    this.room?.back();
    this.reopen();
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
    this.near?.release();
    this.near = null;
    this.dropJobs();
    this.dropExplored();
    this.routes.pause();
  }

  /** The years of `range`, "1950 to 2500" (it begins and ends within a chunk of the turn of a year). */
  private rangeText(): string {
    const year = (t: number) => Math.round(2000 + t / JULIAN_YEAR);
    return `${year(this.range.from)} to ${year(this.range.to)}`;
  }

  /** The legs' plots. */
  get plots(): PorkchopPlot[] {
    return this.panels.flatMap((p) => (p.plot ? [p.plot.view] : []));
  }

  /** What the wheel zooms, and Escape gives up a drag of: the plots, the Tisserand Graph and the map. */
  get zoomable(): (PorkchopPlot | PlotAxes)[] {
    return [...this.plots, this.where.axes, this.map.axes];
  }

  /** Redraw on the next frame. */
  private draw(): void {
    if (this.timing.since === 0) this.timing.since = performance.now();
    if (this.queued || !this.visible) return;
    this.queued = true;
    this.legsBox.dataset.state = 'busy';
    requestAnimationFrame(() => {
      this.queued = false;
      if (this.visible) this.frame();
    });
  }

  /** The chain at its dates (or others), from the page's ephemeris; null while that is loading or past its range. */
  private local(t: readonly number[] = this.times, remember = true): ChainResult | null {
    const end = t[t.length - 1];
    const slack = this.returnSlack();
    const { from, to } = this.range;
    if (this.fitting || !(t[0] >= from && end <= to)) return null;
    const held = (!!this.cover && this.cover.ta <= Math.max(from, t[0] - slack) && this.cover.tb >= Math.min(to, end + slack)) || (this.ofFlight && this.atStops(t));
    return held ? this.asFlown(this.solver.chain(this.spec, t, remember)) : null;
  }

  /** The page has the positions a chain needs by itself, around its stops: for one of decades they are there long before those for the plots. */
  private atStops(t: readonly number[]): boolean {
    const { from, to } = this.range;
    return t.every((x, i) => {
      const e = this.stops[i].early ?? 0;
      const long = this.legs[i]?.resonance ? 1.3 * (t[i + 1] - x) : 0;
      return x - e >= from && x + e <= to && this.eph.coversRange(x - e, Math.min(to, x + Math.max(e, long)));
    });
  }

  private costOf(r: ChainResult): { total: number; flyable: boolean } {
    return { total: r.ok ? r.totalDv : NaN, flyable: flyable(r) };
  }

  private dotCost(r = this.local()): { total: number; flyable: boolean } | null {
    return r && this.costOf(r);
  }

  /** The chain in a line: what it costs, against the budget, and whether every flyby can be flown. */
  private summary(r: ChainResult | null, dot: { total: number; flyable: boolean }): void {
    const cap = Number(this.budget.value);
    const low = r && Number.isFinite(dot.total) && !dot.flyable;
    const flight = this.isFlight();
    const gap = flight && r ? r.legs.flatMap((l, i) => (l.note && this.flown!.chain!.gaps[i] ? [i + 1] : [])) : [];
    const html = !r ? '<span>Loading planet positions…</span>' : gap.length ? `<span>Your flight: leg${gap.length > 1 ? 's' : ''} ${gap.join(', ')} ${gap.length > 1 ? 'are' : 'is'} not one arc, so there is no total</span>` : !Number.isFinite(dot.total) ? '<b class="bad">No transfer for these dates</b>'
      : low ? `<b class="bad">Too low to fly:</b> <span>${esc(this.lowText(r, true))}</span> (<span class="cost">${kms(dot.total)}</span>)`
        : `<span>${flight ? 'Your flight' : 'Whole chain'}</span> <b class="cost">${kms(dot.total)}</b> <span>${dot.total <= cap * 1e3 ? 'within' : 'over'} the ${this.cap()} km/s budget</span>`;
    if (this.sum.dataset.html === html) return;
    this.sum.innerHTML = this.sum.dataset.html = html;
    // (It stays one line while a dot is dragged, whatever it says: all of it is here.)
    this.sum.title = low ? `Too low to fly: ${this.lowText(r)}` : '';
  }

  /** Which flybys are too low, and where they would pass. */
  private lowText(r: ChainResult, short = false): string {
    const of = (f: ChainResult['flybys'][number], i: number) => `${i + 2}. ${nameOf(f.body)} ${f.poweredBelowSurface ? 'below the surface' : `at ${fromSurface(f.rpPowered - f.radius, f.body)}${short ? '' : `, where the lowest safe is ${fromSurface(f.minRadius - f.radius, f.body)}`}`}`;
    return r.flybys.flatMap((f, i) => (f.poweredBelowMin ? [of(f, i)] : [])).join('; ');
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
      const x1 = this.at(w.x0 + (w.nx - 1) * w.sx);
      // Resonant legs before a plot start as much earlier than its axis as they take.
      const before = t[k] - t[stretchedLeg(resonantFlags(this.legs), k) + 1];
      ta = Math.min(ta, this.at(w.x0) - before);
      tb = Math.max(tb, x1 + (w.y0 + (w.ny - 1) * w.sy) * this.view.tick + (t[t.length - 1] - t[k + 1]));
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
    const next: Cover = { ta: within(ta - COVER_MARGIN * this.view.tick), tb: within(tb + COVER_MARGIN * this.view.tick), release: () => {} };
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
      this.near?.release();
      this.near = null;
      this.dropJobs();
      // Returns placed by their period alone get their exact dates now.
      if (this.settleReturns()) this.moved();
    };
    if (this.eph.coversRange(next.ta, next.tb)) {
      take();
      return true;
    }
    void req.ready.then(() => {
      if (this.coming !== next) return;
      take();
      this.setNote('');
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
      const { x: dep, y: tof } = this.dotAt(this.times, k);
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
    // (Its legs change all there is: what follows waits for them. A chain that had to be made anew draws again by itself.)
    if (this.fitting && this.fit()) return;
    const at = this.heldAt();
    const zooming = this.follow(t0);
    const { ta, tb } = this.span();
    const ready = !this.fitting && this.covered(ta, tb);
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
      const f = chainFloor(grids, this.view.speed);
      if (f !== this.floor) {
        this.floor = f;
        this.renderKey();
      }
    }
    const style = { mode: this.mode, budget: Number(this.budget.value) * 1e3, floor: this.floor, speed: this.view.speed };
    this.panels.forEach((p, k) => {
      if (!p.plot) return;
      const { grid, view } = p.plot;
      const c = this.cheapest(p.plot, dot);
      p.plot.cheapest.disabled = c < 0;
      view.update({ picture: this.picture(p.plot, style), dot: this.legDot(k), mark: grid && c >= 0 ? cellAt(grid.win, c) : null });
    });
    // (After the plots: they measure themselves, which would have all of this laid out once more.)
    const known = this.known(res);
    if (res && this.answering) this.fromPage(res);
    this.syncOffer();
    this.summary(res, dot);
    this.drawings(known);
    this.showCost(known);
    this.results.update(known, this.stops.map((s) => nameOf(s.id)), style.budget, this.capture && (this.capture.moons ? 'the loosest orbit, then its moons' : orbitText(this.lastId, this.capture)));
    this.steady(at);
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
   * Where the plot whose dot is being dragged is on the page, px; null when none is, or nothing above it can change its
   * height: only a pass's open Numbers can (planner.css has room for the rest).
   */
  private heldAt(): number | null {
    return this.active > 0 && this.legsBox.querySelector('.ui-fold[open]') ? this.panels[this.active].root.getBoundingClientRect().top : null;
  }

  /** Puts it back there: when a row above grows by a line, Safari loses the scroll position by whole screens. */
  private steady(at: number | null): void {
    const now = this.heldAt();
    if (at !== null && now !== null && Math.abs(now - at) >= 1) this.room!.scroller.scrollTop += now - at;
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
      p.job ??= { key, run: new GridJob(this.solver, { ...this.spec, legs: this.legs.map((l) => ({ ...l })) }, this.times, k, p.win, this.eph.physics.gm, { minTof: this.minTof }) };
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
    const date = this.view.date(this.time(k));
    const long = this.view.long(this.time(k + 1) - this.time(k));
    const tof = (this.time(k + 1) - this.time(k)) / this.view.tick;
    const days = Math.round(tof);
    p.dep.textContent = date;
    p.tof.textContent = long;
    const [lo, hi] = p.view.goal!.y;
    return {
      x: this.day(this.time(k)), y: tof,
      aria: { min: Math.min(days, Math.floor(lo)), max: Math.max(days, Math.ceil(hi)), now: days, text: `${k === 0 ? 'Departure' : 'Flyby date'} ${date}, flight time ${long}` },
    };
  }

  /** The chain at the dates shown: `r`, or where the page has no planet positions for them the worker's answer. */
  private known(r: ChainResult | null): ChainResult | null {
    const t = this.times;
    return r ?? (this.last && this.last.times.every((x, i) => Math.abs(x - t[i]) < 1) ? this.last.result : null);
  }

  /** What the dates shown are to the leg asked for on the map. */
  private answer(): Answer {
    const t = this.times;
    return this.searching ? 'looking' : t.length === this.foundTimes.length && t.every((x, i) => Math.abs(x - this.foundTimes[i]) < 1) ? 'found' : 'now';
  }

  /** The map, the passes and the launch at the dates shown. */
  private drawings(known: ChainResult | null): void {
    const t = this.times;
    const why = t[t.length - 1] > this.range.to || t[0] < this.range.from ? `Planet positions are known from ${this.rangeText()}: part of this chain is outside` : 'Loading planet positions…';
    const seq = this.stops.map((s) => s.id);
    if (!this.routes.root.hidden) this.routes.update(seq);
    else if (!this.where.root.hidden) this.where.update(seq, known, why, this.answer());
    else this.map.update(known && { seq, names: seq.map(nameOf), times: known.times, states: known.states, result: known, muSun: this.view.mu, ...(this.isFlight() ? { gaps: this.flown!.chain!.gaps } : {}), ...this.look }, this.active, why);
    for (const [i, p] of this.passes) p.update(known, t[i], why);
    const html = `<b>Leave ${esc(nameOf(seq[0]))}, ${this.view.date(t[0])}</b><div>${!known ? esc(why) : Number.isFinite(known.c3) ? `C3 ${(known.c3 / 1e6).toFixed(1)} km²/s², ${fmtDv(known.departureDv)} from the parking orbit` : `<span class="bad">${esc(known.legs[0]?.note ?? 'No transfer for these dates')}</span>`}</div>`;
    if (this.launch.dataset.html !== html) this.launch.innerHTML = this.launch.dataset.html = html;
  }

  private renderKey(): void {
    const chain = this.mode === 'chain';
    const lo = this.floor === null ? null : this.floor / 1e3;
    const item = (cls: string, text: string) => `<span><i class="pl-sw ${cls}"></i>${text}</span>`;
    this.key.innerHTML = `<span>${chain ? `Whole chain ${lo === null ? '' : lo.toFixed(1)}` : 'v∞ leaving: lowest in the plot'}<i class="pl-ramp"></i>${chain ? (lo === null ? 'km/s' : `${(lo + (CHAIN_SPAN * this.view.speed) / 1e3).toFixed(1)} km/s or more`) : `${(LEG_SPAN * this.view.speed) / 1e3} km/s more`}</span>` +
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

  /** A worker job for the current settings: the chain at its dates. */
  private job(): ChainJob {
    const { headStart, arrivalOrbit } = this.spec;
    return { central: this.view.central, seq: this.stops.map((s) => s.id), times: this.times, windowDays: null, legs: this.legs.map((l) => ({ ...l })), arrivalOrbit: arrivalOrbit!, ...(headStart ? { headStart: [...headStart] } : {}) };
  }

  /** Flight times Search dates tries for leg i of a chain, s. */
  private tofs(seq: readonly string[], i: number, leg: LegSpec): [number, number] {
    const [from, to] = [seq[i], seq[i + 1]];
    const period = Math.sqrt(this.periodOf(from) * this.periodOf(to));
    const [short, long] = flightTimes(legReference(this.pick(from), this.pick(to), this.view.mu, this.view.tick), period, leg.revs ?? 0, this.view.tick, flungTime(this.view.system, seq, i));
    return [Math.max(this.minTof, short), long];
  }

  /** The departures a search looks at, `years` either way of `around`, and when the mission's time is up. */
  private departures(years: number, around: number): { from: number; to: number; until: number } {
    const { epoch } = this.host.plan();
    const W = this.rangeOf(years);
    // (A chain that ends after the mission's time is up is of no use to it; one that begins after it is looked for from the start.)
    const until = this.host.deadline();
    if (around >= until) around = epoch;
    const { from: first, to: last } = this.range;
    const within = (t: number) => Math.max(first, Math.min(last, t));
    // (A chain that leaves after the mission starts is not sent back before it.)
    const from = within(Math.max(around - W, around >= epoch ? epoch : -Infinity));
    return { from, to: within(Math.min(around + W, until)), until };
  }

  /** How far either way a search looks, and how far when nothing there can be flown. */
  private searchRanges(): number[] {
    const wide = Math.min(this.view.range.most, Math.max(this.view.range.usual, FARTHER * this.searchYears));
    return [this.searchYears, ...(wide > this.searchYears ? [wide] : [])];
  }

  /** A job with a search for dates, `years` either way of `around`, and the dates it needs planet positions for. */
  private searchJob(years: number, around: number, job = this.job(), aim: LegAim | TourAim | null = askedLeg(this.asked)?.aim ?? null): { job: ChainJob; over: [number, number] } {
    // (Passes on other dates are others: what the pull saved on those of a flight says nothing about them.)
    delete job.headStart;
    const { from, to, until } = this.departures(years, around);
    const within = (t: number) => Math.max(this.range.from, Math.min(this.range.to, t));
    const laps = aim && 'laps' in aim ? aim.laps : null;
    const tof = job.legs.map((l, i): [number, number] => (laps ? [this.tofs(job.seq, i, { ...l, revs: 0 })[0], this.tofs(job.seq, i, { ...l, revs: laps[i] })[1]] : this.tofs(job.seq, i, l)));
    const longest = tof.reduce((a, [, hi], i) => {
      const r = job.legs[i].resonance;
      return a + (r ? 1.6 * (r === 'half' ? 0.5 : r.m) * this.periodOf(job.seq[i]) : hi);
    }, 0);
    const over: [number, number] = [Math.min(from, job.times[0]), within(Math.max(to + longest, job.times[job.times.length - 1]) + 30 * this.view.tick)];
    // (As far as the chunks with those dates go, whatever others a worker happens to have: the same search finds the same.)
    const [first, last] = over.map((t) => this.eph.chunkIndex(t));
    const range = { from: this.eph.chunkStart(first), to: this.eph.chunkStart(last + 1) };
    job.search = { from, to, tof, range, ...(until < Infinity ? { until } : {}), aim, seed: { times: job.times, legs: job.legs }, cranks: true };
    return { job, over };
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

  /** The chain still has the stops, legs and arrival a job was made with. */
  private stillFor(job: { seq: string[]; legs: LegSpec[]; arrivalOrbit: ChainSpec['arrivalOrbit'] }): boolean {
    const { seq, legs, arrivalOrbit } = this.spec;
    return JSON.stringify({ seq, legs, arrivalOrbit }) === JSON.stringify({ seq: job.seq, legs: job.legs, arrivalOrbit: job.arrivalOrbit });
  }

  private async runNow(loud: boolean): Promise<void> {
    if (this.ofFlight) {
      this.answering = true;
      this.draw();
      return;
    }
    this.busy = true;
    const job = this.job();
    try {
      const r = await this.host.runChain(job, [job.times[0] - DAY, job.times[job.times.length - 1] + DAY], !loud);
      // A result for a chain with other stops, legs or arrival than now is about to be replaced: do not show it as this one.
      if (r && this.stillFor(job)) {
        this.last = r;
        this.render(r);
        // (Dates the page has no planet positions for are drawn from this.)
        if (!this.local()) this.draw();
      }
    } catch (e) {
      this.results.fail((e as Error).message);
    } finally {
      this.release();
    }
  }

  /** What the worker would answer, from the page's own. */
  private fromPage(result: ChainResult): void {
    this.answering = false;
    if (this.searching) return;
    this.last = { type: 'chain', id: 0, times: result.times, result, legs: this.legs.map((l) => ({ ...l })), flyable: flyable(result), sides: result.flybys.map((f) => turnSide(f.vInfIn, f.vInfOut)), evaluations: 1, ms: 0 };
    this.render(this.last);
  }

  /** The planner is free: the latest settings that came meanwhile are next. */
  private release(): void {
    this.busy = false;
    if (this.using) return;
    const p = this.pending;
    this.pending = null;
    if (p && !this.searching) void this.runNow(p.loud);
  }

  /**
   * Find dates: the cheapest, or after a leg planned on the map those closest to its v∞. When no dates in the range let every flyby
   * be high enough, or none come near those v∞, it looks farther, once; and when nothing can be flown there either it says so, and the dates stay as they are.
   * `after`: what was just done to the chain; then the dates found are part of that Undo step.
   */
  private async search(after = ''): Promise<void> {
    if (this.searching && !after) return;
    const mine = (this.finding = {});
    const say = (state: string, text: string) => {
      this.status.dataset.search = state;
      this.status.textContent = [after, text].filter(Boolean).join(' ');
      // (On one line while it looks, so that nothing moves: planner.css.)
      this.status.title = state === 'busy' ? this.status.textContent : '';
    };
    const around = this.around();
    const by = this.searchedBy(around, this.lastId);
    this.searchedSet = this.playerSet();
    const same = (job: ChainJob) => this.stillFor(job) && this.asSearched();
    const ranges = this.searchRanges();
    if (!this.using) this.useStale.clear();
    this.searching = true;
    this.pending = null;
    // (The map says that it looks, and in the end that it no longer does.)
    if (this.asked) this.draw();
    let job = this.job();
    try {
      let r: ChainMsg | null = null;
      let years = ranges[0];
      for (years of ranges) {
        const next = this.searchJob(years, around);
        job = next.job;
        say('busy', years === ranges[0] ? `Searching departures ${this.leaving(job)}…` : `${r?.flyable ? 'No dates near those v∞' : 'No dates with every flyby high enough'} ${this.leaving(this.searchJob(ranges[0], around).job)}. Searching farther, ${this.leaving(job)}…`);
        r = await this.host.runChain(job, next.over, false);
        if (this.finding !== mine) return;
        if (!r) return say('stopped', 'The search was stopped: press Search dates for dates that fit.');
        // (Its dates are for the chain it was started with.)
        if (!same(job)) return say('stopped', this.stillFor(job) ? 'The dates were changed during the search, so it was dropped.' : '');
        const aim = job.search!.aim as LegAim | null;
        if (r.flyable && !(aim && aimMiss(r.result, aim) > NEAR * this.view.speed)) break;
      }
      // The list of routes says the same of this one. (Not of a leg asked for at some v∞, or set to go one way round: that is another search.)
      if (!job.search!.aim && job.legs.every((l) => l.resonance || (l.type ?? 'auto') === 'auto')) {
        this.routes.tell(job.seq, job.legs, { times: r!.times, legs: r!.legs!, result: r!.result, flyable: r!.flyable, near: true, at: ranges.indexOf(years) }, by);
      }
      if (!r!.flyable) return say('none', this.noneText(r!, job));
      if (!after) this.remember();
      this.setTimes(r!.times);
      for (const s of this.stops) delete s.early;
      // (Returns too are on their exact dates there.)
      this.setLoading(this.stops.map(({ t }) => ({ t })));
      this.foundTimes = r!.times;
      const cranks = this.legs.some((l, i) => l.crank !== r!.legs![i].crank);
      this.legs = r!.legs!.map((l) => ({ ...l }));
      this.last = r;
      this.searched.unshift({ found: this.time(0), around });
      if (cranks) this.renderStops();
      else {
        this.resetWindows();
        this.syncDates();
      }
      this.draw();
      this.render(r!);
      say('done', this.foundText(r!, job.seq, job.search!.aim as LegAim | null, Math.abs(r!.times[0] - around) > this.rangeOf(ranges[0])));
    } catch (e) {
      this.results.fail((e as Error).message);
      say('failed', `The search failed: ${(e as Error).message}`);
    } finally {
      if (this.finding === mine) {
        this.searching = false;
        if (this.asked) this.draw();
        // (A chain changed meanwhile has not been evaluated yet.)
        if (!this.last || !same(job)) this.request();
      }
    }
  }

  /** The departure a search looks around: the one there is, or if a search found that, the one it looked around. */
  private around(): number {
    return this.searched.find((s) => Math.abs(s.found - this.time(0)) < 1)?.around ?? this.time(0);
  }

  /** What a search for dates around a departure goes by, besides the stops and legs of a chain that ends at `to`. */
  private searchedBy(around: number, to: string): string {
    return JSON.stringify([around, this.searchYears, this.host.plan().epoch, String(this.host.deadline()), this.captureFor(to)]);
  }

  private leaving({ search }: ChainJob): string {
    return `from ${this.view.date(search!.from)} to ${this.view.date(search!.to)}`;
  }

  private foundText(r: Pick<ChainMsg, 'times' | 'result'>, seq: readonly string[], aim: LegAim | null, farther: boolean): string {
    const [out, into] = aim ? legSpeeds(r.result, aim.leg) : [];
    const names = aim && [nameOf(seq[aim.leg]), nameOf(seq[aim.leg + 1])];
    return `${farther ? 'Found only farther away: leaves' : 'Found: leaves'} ${this.view.date(r.times[0])}, ${kms(r.result.totalDv)} in all${seq.length > 2 ? ', every flyby high enough' : ''}.` +
      (aim ? ` v∞ asked and found: ${names![0]} ${(aim.out / 1e3).toFixed(2)} and ${kms(out!)}, ${names![1]} ${(aim.in / 1e3).toFixed(2)} and ${kms(into!)}.` : '');
  }

  /** The search found nothing that can be flown: which pass is too low, and what to try. */
  private noneText(r: ChainMsg, job: ChainJob): string {
    const low = r.result.ok ? this.lowText(r.result) : '';
    return `No dates found where every flyby is high enough, leaving ${this.leaving(job)}${this.whyNone(r.result, job.search!.until)} The dates are left as they were. Try another pass of ${low ? `that ${this.view.noun} (a white dot on the Tisserand Graph)` : `a ${this.view.noun} on the way`}, another order, a wider search range, or the Routes tab.`;
  }

  /** The rest of that sentence, and what was wrong with the best there was. */
  private whyNone(r: ChainResult, until = Infinity): string {
    const low = r.ok ? this.lowText(r) : '';
    return `${until < Infinity ? ` and arriving by ${this.view.date(until)}, the mission’s time limit` : ''}. ${low ? `At the closest, the pass too low is ${low}.` : 'Some leg had no solution on any of them.'}`;
  }

  private async useChain(): Promise<void> {
    if (!this.last || this.using) return;
    this.useStale.clear();
    if ((await this.fly(this.useOut)) !== null) this.useStale.of(this.host.plan());
  }

  /** Fly the chain into the plan (on to moons: without a capture), with its report in `out`. Whether all of it worked; null: it could not be tried. */
  private async fly(out: HTMLElement): Promise<boolean | null> {
    const r = this.last;
    if (!r || this.using) return null;
    // (Once it is flown it stays as the player had it, whatever its flight then does.)
    this.untouched = false;
    this.using = true;
    this.useBtn.disabled = true;
    if (out === this.useOut) this.offers = null;
    try {
      const { ok, offers } = await this.host.useChain({ central: this.view.central, seq: this.stops.map((s) => s.id), times: r.times, result: r.result, sides: r.sides, capture: this.capture?.moons ? null : this.capture, finely: !!this.capture?.moons || (hasTour(this.lastId) && !this.host.begun()), offer: out === this.useOut }, out);
      if (out === this.useOut) this.offers = offers;
      return ok;
    } catch (e) {
      out.dataset.state = 'failed';
      out.innerHTML = noteHtml('error', esc((e as Error).message));
      return null;
    } finally {
      this.using = false;
      this.syncUse();
      const p = this.pending;
      this.pending = null;
      if (p && !this.busy && !this.searching) void this.runNow(p.loud);
    }
  }

  /** Change the ship, the capture or both to what a report says would fly the chain. Flying it is another click. */
  private take(i: number): void {
    const { offers } = this;
    const r = offers?.remedies[i];
    // (Not over what was changed since; the report says that it was.)
    if (!offers || !r || this.using || this.useOut.classList.contains('stale')) return;
    offers.ready(r);
    if (r.capture !== undefined) this.setCapture(r.capture);
    this.useStale.clear();
    this.offers = null;
    this.status.textContent = `${remedyButton(r).replace(/^Change (.*)$/, (_, what: string) => `Changed the ${what.replace('and ', 'and the ')}`)}. “Use this chain” flies it.`;
  }

  // -- Answer ---------------------------------------------------------------------

  /** The worker's answer: what "Use this chain" flies, and the pass sides offered in the other tab and the Burns window. */
  private render(r: ChainMsg): void {
    const seq = this.stops.map((s) => s.id);
    const res = r.result;
    if (res.legs.length !== seq.length - 1) return;
    this.results.fail('');
    this.host.setChainSides(res.flybys.map((f, i) => ({ body: f.body, next: res.flybys[i + 1]?.body ?? seq[seq.length - 1], theta: r.sides[i] })));
    this.syncUse();
  }

  /** "Use this chain" is for a chain that can be flown and is not the flight already. */
  private syncUse(): void {
    const flight = this.isFlight();
    this.useBtn.disabled = this.using || !this.last || !flyable(this.last.result) || flight;
    this.useBtn.title = flight ? 'This is the flight you have: change the chain to fly another' : USE;
  }
}

/** Append a measurement, keeping the last 300. */
function keep(a: number[], v: number): void {
  a.push(v);
  if (a.length > 300) a.shift();
}
