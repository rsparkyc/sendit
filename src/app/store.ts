/**
 * The app's UI state in one small observable store: the view (time, frame,
 * focus) and the flight-plan editor (the plan itself, selection, the latest
 * replay). Panels and the renderer read it and call `set`. Per-frame values
 * (camera, positions) are deliberately not in it.
 */
import type { Cut } from './cut';
import type { PlaneCrossing } from './plane-nodes';
import type { Aim } from './aims';
import type { KeptTour } from './kept-tour';
import type { PlannedFlight, Profile } from './profile';
import type { FlownProfile } from './profile-flight';
import type { Spread } from './ahead';
import type { Tracked } from './tracking';
import type { FrameSpec } from './frames';
import type { Evaluation, MissionPlan, ReplayResult } from './mission-layer';
import type { ManeuverNode } from './nodes';

export interface ViewState {
  /** The time cursor, where the player looks: TDB seconds from J2000. It can be anywhere in the flight and changes nothing (flight.ts). */
  t: number;
  /** Neither clock runs. */
  paused: boolean;
  /** The clock that runs, or ran last: now, which flies the flight, or the time cursor alone (look-through.ts). */
  clock: 'flight' | 'cursor';
  /** Where the time cursor was when a look-through stopped (TDB s), for Space to go on with it from there; null after anything else has played. */
  lookHeld: number | null;
  /** Index into WARP_RATES. */
  warpIndex: number;
  focus: number;
  frame: FrameSpec;
  /** Time the viewer is waiting for chunks to reach (null when not waiting). */
  loadingTarget: number | null;
  /** Chunks still missing before the target is shown. */
  loadingChunks: number;
  /**
   * Bumped when a display convention changes (time mode MET/UTC/TDB, distance
   * mode): panels that format times or distances re-render on it. Display only:
   * the replay and trajectory are untouched, so nothing is re-flown or rebuilt.
   */
  fmt?: number;
}

/**
 * A finished replay of the current (or a recent) plan: up to now as flown, with
 * what tracking makes of the burns' errors, then with the burns ahead exactly as
 * commanded (a burn has no error until it fires, so nothing here can give one away).
 */
export interface ReplayView {
  /** Plan the result belongs to (identity: compare with EditorState.plan; its `now` and seeds say what of it has been flown). */
  plan: MissionPlan;
  result: ReplayResult;
  evaluation: Evaluation | null;
  /** t x y z vx vy vz mass per sample (REPLAY_SAMPLE_STRIDE). */
  samples: Float64Array;
  /** Replay wall time in the worker, ms; edit-to-result latency, ms. */
  replayMs: number;
  latencyMs: number;
  /** Non-null for a preview: only the first `preview` seconds were flown; the full replay is coming. Not scored. */
  preview: number | null;
  /** What tracking knew of the flown burns' errors when this was flown (tracking.ts). Null: none is open, and this is the true flight. */
  tracking: Tracked | null;
  /** A preview shown after an edit: what the map draws on past it. Everything else above is the preview's own. */
  kept?: Kept;
  /** Times (absolute s, in order) where the line drawn goes over to another edit's flight (seams.ts): in `kept`, and in the samples while a burn is dragged. */
  seams?: readonly number[];
}

/** The flight as the map draws it: a preview, and past its end the flight of the edit before, until the whole new one is here. Never read as the new flight's. */
export interface Kept extends Pick<ReplayResult, 'events' | 'burns' | 'finalT'> {
  samples: Float64Array;
  /** From here on (absolute s) it is not the new flight's: drawn dimmed. */
  from: number;
}

/** What the map draws beside the flight while burns are left to fire, for `plan` with its first `k` burns flown. Display only. */
export interface AheadView {
  plan: MissionPlan;
  k: number;
  /** The flight on with no burn from k on (samples as ReplayView's), from just before that burn. */
  coast: Float64Array | null;
}

export interface EditorState {
  missionId: string;
  /** The plan; its flown burns carry their seeds. */
  plan: MissionPlan;
  /** The game clock, mission time (s after the epoch); null: the flight has not begun (flight.ts). */
  now: number | null;
  /** Disabled nodes, kept outside the plan (editor-only). */
  parked: readonly ManeuverNode[];
  /** Burn names, by plan burn index ('' unnamed). Cosmetic: never part of the plan (node-names.ts). */
  nodeNames: readonly string[];
  /**
   * By plan burn index, the body whose turning ground the player gives that burn relative to ('' none): the burn itself
   * is an ordinary ICRF one (ground.ts). Beside the plan, never part of it.
   */
  nodeGround: readonly string[];
  /** The passes the planning aids aimed for (aims.ts): beside the plan, never part of it. */
  aims: readonly Aim[];
  /** The tour of a planet's moons its burns were flown for (kept-tour.ts): beside the plan, never part of it. */
  tour: KeptTour | null;
  /** The flight as planned (profile.ts): beside the plan, never part of it. */
  profile: Profile;
  /** It flown: its passes and its path (profile-keeper.ts); null while there is none. */
  planned: ({ of: PlannedFlight } & FlownProfile) | null;
  /** The planned pass picked, by its number in `planned.passes`; null: the next one (profile-view.ts passShown). */
  selectedPass: number | null;
  /** 'lost': a flight under way without one, whose burns as commanded are not what was planned any more. */
  plannedState: 'none' | 'flying' | 'ready' | 'lost' | 'failed';
  selectedNode: number | null;
  /** Index into plan.separations (the separation shown in the Burns window's detail). */
  selectedSeparation: number | null;
  /** Index into the drawn flight's events (ahead.ts bestEstimate). */
  selectedEvent: number | null;
  /** The node crossing selected, one of those listed (crossing-pick.ts keeps it when they are worked out again). Of an event and a crossing, one is: pickEvent, pickCrossing. */
  selectedCrossing: PlaneCrossing | null;
  /**
   * The best estimate of the flight (ahead.ts bestEstimate, through which it is read): the true path as far as
   * tracking has found it out (issue #206), and the true path itself once nothing is open.
   */
  replay: ReplayView | null;
  /** The coast with no further burns; null when every burn is flown (the flight itself is that coast). */
  ahead: AheadView | null;
  /** While a burn fires: the coast if the engine shut down now (cut.ts), as last flown for `plan`. */
  cut: (Cut & { plan: MissionPlan; /** Asked for on its own, not with a run; with its band, if it has one. */ asked: boolean; banded: boolean }) | null;
  /** How far off the estimate can be, from the band's flights (the last one drawn for this plan; null: not known yet). */
  spread: Spread | null;
  /** 'running': a replay of the current plan is in flight; 'chunks': waiting for the ephemeris span. */
  replayStatus: 'idle' | 'running' | 'chunks';
  /** Planet positions of a flight of decades on their way: chunks still to come, of how many. */
  flightLoading?: { left: number; total: number } | null;
  /** Problem loading a shared link or saved plan (shown until dismissed). */
  notice: string | null;
}

export type AppState = ViewState & EditorState;

/** Simulated seconds per real second. Real time up to ~3 years per second. */
export const WARP_RATES: readonly number[] = [1, 10, 100, 1e3, 1e4, 86400 / 4, 86400, 7 * 86400, 30 * 86400, 0.25 * 365.25 * 86400, 365.25 * 86400, 3 * 365.25 * 86400];

export type Listener<S> = (state: S, prev: S) => void;

/** Select an event of the flight, or a node crossing: the one selected before, of either, is not any more. */
export const pickEvent = (selectedEvent: number) => ({ selectedEvent, selectedCrossing: null });
export const pickCrossing = (selectedCrossing: PlaneCrossing) => ({ selectedCrossing, selectedEvent: null });

export class Store<S extends object> {
  private state: S;
  private readonly listeners = new Set<Listener<S>>();

  constructor(initial: S) {
    this.state = initial;
  }

  get(): Readonly<S> {
    return this.state;
  }

  set(patch: Partial<S>): void {
    const prev = this.state;
    let changed = false;
    for (const k in patch) {
      if (!Object.is(prev[k], patch[k])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...prev, ...patch };
    for (const l of this.listeners) l(this.state, prev);
  }

  subscribe(l: Listener<S>): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}
