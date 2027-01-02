/**
 * Flight-plan editing actions on the store. Every change produces a new plan
 * object (the plan is immutable), so "did the plan change" is an identity
 * check and the replay client sees each edit exactly once.
 *
 * What has already happened can't be edited: every change goes through `commit`,
 * which refuses one that touches the past (flight.ts pastChange). The clock's own
 * changes (a burn fires, a rewind) are made here too and are not undoable: they
 * clear the undo history, so no snapshot with another seed, or none, survives them.
 */
import { HISTORICAL_VIEW_ONLY, initialPlan, isHistorical, loadedPlan, missionById, missionForLoadedPlan, MISSIONS, withLaunch, withLaunchRule, withStateStart, type LaunchDefaults } from './missions';
import { PHYSICS_MODEL, randomSeed, type SeedSource, simulationStartOffset, type MissionPlan, type PlanFrame, type Spacecraft } from './mission-layer';
import { addNode, addSeparation, disableNode, enableNode, moveSeparation, nodesOf, nodeTimeFor, removeNode, removeSeparation, separationOffer, setSpacecraft, setStages, updateNode, type ManeuverNode, type Vec3 } from './nodes';
import type { AppState, Store } from './store';
import type { FrameSpec } from './frames';
import type { Aim } from './aims';
import { cleanProfile, type Profile } from './profile';
import { History } from './history';
import { followTour, type KeptTour } from './kept-tour';
import { earliestIgnition, ignite, nextIgnition, nowMet, nowT, openPlan, pastChange, rewound } from './flight';
import { fromIcrf, remapGround, toIcrf, type Axes, type NodeFrame } from './ground';
import { fitNames, insertName, moveName, remapNames, removeName, sanitizeName, setName } from './node-names';

/** What undo restores: the plan with what is kept beside it, the disabled nodes and the selection. */
export interface PlanSnapshot {
  plan: MissionPlan;
  parked: readonly ManeuverNode[];
  nodeNames: readonly string[];
  nodeGround: readonly string[];
  aims: readonly Aim[];
  tour: KeptTour | null;
  profile: Profile;
  selectedNode: number | null;
}
import { bodyIndex } from './physics';

/** Said when a node over the ground cannot be edited yet: its axes come from the flight up to it. */
export const GROUND_UNKNOWN = 'The speed over the ground at this burn is not known yet: wait for the flight to it (or fix the plan\'s errors).';
const NODE_IN_PAST = 'A burn can only be planned ahead of now. Move the time cursor past the Now mark, or rewind.';

export class Editor {
  /** Undo / redo of plan edits (add, delete, move, values, enable / disable, start, spacecraft, duration). */
  readonly history = new History<PlanSnapshot>();
  private readonly historyListeners = new Set<() => void>();

  constructor(
    private readonly store: Store<AppState>,
    readonly fingerprint: string,
    /** Where seeds come from; tests pass their own. */
    public seeds: SeedSource = randomSeed,
  ) {}

  /** Called after any change to what undo / redo can do. */
  onHistory(f: () => void): void {
    this.historyListeners.add(f);
  }

  private snapshot(): PlanSnapshot {
    const s = this.store.get();
    return { plan: s.plan, parked: s.parked, nodeNames: s.nodeNames, nodeGround: s.nodeGround, aims: s.aims, profile: s.profile, tour: s.tour, selectedNode: s.selectedNode };
  }

  private historyChanged(): void {
    for (const f of this.historyListeners) f();
  }

  /** Record the current state before an edit; `key` coalesces a burst of edits of one value. */
  private record(key: string | null = null): void {
    this.history.record(this.snapshot(), key, performance.now());
    this.historyChanged();
  }

  /** End a coalescing run (e.g. at the end of a drag). */
  sealHistory(): void {
    this.history.seal();
  }

  /** A pointer interaction with one control (drag, hold, clicks while hovering one button) starts or ends. */
  gesture(open: boolean): void {
    if (open) this.history.beginGesture(performance.now());
    else this.history.endGesture();
    this.gestureOpen = open;
    this.held = null;
  }

  /**
   * The axes of the plan's node i over `body`'s ground (ground.ts nodeGroundAxes, for the flight as it is known now), or null while
   * they are not known. The page provides it; without one no node can be edited relative to the ground.
   */
  groundAxes: (plan: MissionPlan, i: number, body: string) => Axes | null = () => null;
  private gestureOpen = false;
  /** The axes in use, held while a gesture (a drag, a step button) is open and the node stays where it is. */
  private held: { i: number; body: string; t: number; axes: Axes } | null = null;

  /** Node i's axes over the ground it is given relative to; null when it is not, or while they are not known. */
  axesOf(i: number, body = this.ground[i]): Axes | null {
    const t = nodesOf(this.plan)[i]?.node.t;
    if (!body || t === undefined) return null;
    const h = this.held;
    if (h && h.i === i && h.body === body && Math.abs(h.t - t) < 1e-3) return h.axes;
    const axes = this.groundAxes(this.plan, i, body);
    if (axes && this.gestureOpen) this.held = { i, body, t, axes };
    return axes;
  }

  /**
   * Node i's delta-v as the player sees it, m/s: along prograde, normal and radial out of its frame (over the ground
   * for a node given relative to it), or ICRF x, y, z. Null while the ground axes are not known.
   */
  shownDv(i: number): Vec3 | null {
    const n = nodesOf(this.plan)[i]?.node;
    if (!n) return null;
    if (!this.ground[i]) return n.dv;
    const axes = this.axesOf(i);
    return axes && fromIcrf(axes, n.dv);
  }

  /** Set node i's delta-v, as shownDv gives it. */
  setDv(i: number, dv: Vec3, key: string | null = null): void {
    if (!this.ground[i]) return this.updateNode(i, { dv }, key);
    const axes = this.axesOf(i);
    if (!axes) return this.store.set({ notice: GROUND_UNKNOWN });
    this.updateNode(i, { dv: toIcrf(axes, dv) }, key);
  }

  /** Give node i in another frame: a plan frame, or over a body's turning ground. Its three numbers stay as they are. */
  setFrame(i: number, frame: NodeFrame): void {
    if (frame.kind !== 'ground' && !this.ground[i]) return this.updateNode(i, { frame });
    // (Turned from the ground's axes they carry rounding noise, 1e-13 m/s: a 0 stays 0.)
    const dv = this.shownDv(i)?.map((x) => (this.ground[i] ? Math.round(x * 1e9) / 1e9 + 0 : x)) as Vec3 | undefined;
    const axes = frame.kind === 'ground' ? this.axesOf(i, frame.body) : null;
    if (!dv || (frame.kind === 'ground' && !axes)) return this.store.set({ notice: GROUND_UNKNOWN });
    this.updateNode(i, frame.kind === 'ground' ? { frame: { kind: 'inertial' }, dv: toIcrf(axes!, dv) } : { frame, dv }, null, frame.kind === 'ground' ? frame.body : '');
  }

  undo(): boolean {
    return this.restore(this.history.undo(this.snapshot()));
  }

  redo(): boolean {
    return this.restore(this.history.redo(this.snapshot()));
  }

  private restore(s: PlanSnapshot | null): boolean {
    const st = this.store.get();
    const why = s && pastChange(st, s.plan);
    if (why) {
      // Time has moved on since (a planned burn's old time is behind now): nothing older fits either.
      this.resetHistory();
      this.store.set({ notice: `Cannot undo further: it would change what has already been flown. ${why}` });
      return false;
    }
    if (s) this.store.set({ plan: s.plan, parked: s.parked, nodeNames: s.nodeNames, nodeGround: s.nodeGround, aims: s.aims, profile: s.profile ?? this.store.get().profile, tour: s.tour, selectedNode: s.selectedNode });
    this.historyChanged();
    return !!s;
  }

  /** Fire the next burn (the clock is at its ignition): it gets its random seed now. */
  ignite(): void {
    const s = this.store.get();
    const t = nextIgnition(s.plan);
    if (t === null) return;
    this.resetHistory();
    this.store.set({ plan: ignite(s.plan, this.seeds), now: Math.max(t, nowMet(s)) });
  }

  /** Rewind the clock to mission time `to` (flight.ts rewound): burns from there on lose their seeds for good. */
  rewind(to: number): void {
    const s = this.store.get();
    if (isHistorical(s.missionId)) {
      this.store.set({ notice: HISTORICAL_VIEW_ONLY });
      return;
    }
    if (s.now === null) return;
    const r = rewound(s, to);
    this.resetHistory();
    const t = nowT(r);
    this.store.set({ plan: r.plan, now: r.now, paused: true, t, loadingTarget: t });
  }

  private resetHistory(): void {
    this.history.clear();
    this.historyChanged();
  }

  get plan(): MissionPlan {
    return this.store.get().plan;
  }

  private get names(): readonly string[] {
    return this.store.get().nodeNames;
  }

  private get ground(): readonly string[] {
    return this.store.get().nodeGround;
  }

  private commit(plan: MissionPlan, extra: Partial<AppState> = {}, key: string | null = null): void {
    if (plan !== this.plan && isHistorical(this.store.get().missionId)) {
      // Historical missions are view-only: their plan is the pre-built reconstruction.
      this.store.set({ notice: HISTORICAL_VIEW_ONLY });
      return;
    }
    if (plan !== this.plan) {
      // The clock is not part of an edit (a planning aid may have built the plan anew).
      const { now: _now, ...rest } = plan;
      void _now;
      plan = this.plan.now === undefined ? (plan.now === undefined ? plan : rest) : { ...plan, now: this.plan.now };
      const why = pastChange(this.store.get(), plan);
      if (why) {
        this.store.set({ notice: why });
        return;
      }
    }
    if (plan === this.plan && !('parked' in extra) && !('nodeNames' in extra) && !('profile' in extra)) {
      this.store.set(extra);
      return;
    }
    this.record(key);
    const was = this.store.get().tour;
    const tour = was && followTour(was, this.plan.burns, plan.burns);
    this.store.set({ plan, ...(tour !== was ? { tour } : {}), ...extra });
  }

  selectMission(id: string): void {
    const m = missionById(id) ?? MISSIONS[0];
    // A flight not begun; a historical one is a finished flight (nothing of it is the player's to fly).
    const { plan, now } = openPlan(initialPlan(m, this.fingerprint), this.fingerprint);
    // Missions that read best in a particular frame start in it (the player can change it in the View window).
    const frame: FrameSpec | null = m.surfaceView === null ? null : { kind: 'surface', center: bodyIndex(m.surfaceView) };
    // The cursor starts with the clock; in a historical flight (all flown) at its start, to be looked through.
    const t = plan.epoch + simulationStartOffset(plan.start);
    this.resetHistory();
    this.store.set({ missionId: m.id, plan, now, parked: [], nodeNames: [], nodeGround: [], aims: [], profile: null, tour: null, planned: null, plannedState: 'none', selectedPass: null, selectedNode: null, selectedSeparation: null, selectedEvent: null, selectedCrossing: null, replay: null, ahead: null, cut: null, paused: true, t, loadingTarget: t, ...(frame ? { frame } : {}) });
  }

  /** Replace the whole plan (shared link, saved state, a leaderboard flight): the clock is the plan's own. */
  load(missionId: string, plan: MissionPlan, parked: readonly ManeuverNode[] = [], nodeNames: readonly string[] = [], aims: readonly Aim[] = [], nodeGround: readonly string[] = [], profile: Profile = null, tour: KeptTour | null = null): void {
    const open = openPlan(loadedPlan(missionId, plan), this.fingerprint);
    const m = missionForLoadedPlan(missionId, open.plan);
    const notice = [isHistorical(m.missionId) ? null : open.notice, m.notice].filter(Boolean).join('\n');
    const t = nowT(open);
    this.resetHistory();
    this.store.set({ missionId: m.missionId, plan: open.plan, now: open.now, paused: true, t, loadingTarget: t, parked, nodeNames, nodeGround, aims, profile: cleanProfile(profile, open.plan), tour, planned: null, plannedState: 'none', selectedPass: null, selectedNode: null, selectedSeparation: null, selectedEvent: null, selectedCrossing: null, replay: null, ahead: null, cut: null, ...(notice ? { notice } : {}) });
  }

  /** Keep `profile` as the flight as planned ('none': take away the one there is); the plan stays as it is. */
  setProfile(profile: Profile): void {
    this.commit(this.plan, { profile });
  }

  /** Replace the plan with one made by a planning aid (same mission; ordinary nodes), which may note the passes it aims for. */
  replacePlan(plan: MissionPlan, selectedNode: number | null = null, aims: readonly Aim[] = this.store.get().aims, profile: Profile = this.store.get().profile, names: readonly string[] | null = null, tour?: KeptTour): void {
    this.commit(plan, { selectedNode, aims, profile, ...(tour ? { tour } : {}), nodeNames: names ? fitNames(names, plan.burns.length) : remapNames(this.names, this.plan.burns, plan.burns), nodeGround: remapGround(this.ground, this.plan.burns, plan.burns) });
  }

  /**
   * Name burn i (cosmetic: the plan is untouched). A typing burst in one name field is one undo step
   * (same key: coalesced while the field has focus, a history gesture opened by EditorUI, else within the
   * history's idle window); an unchanged name records nothing.
   */
  renameNode(i: number, name: string): void {
    if (i < 0 || i >= this.plan.burns.length) return;
    const clean = sanitizeName(name);
    if ((this.names[i] ?? '') === clean) return;
    this.commit(this.plan, { nodeNames: setName(this.names, i, clean) }, `name:${i}`);
  }

  /** Re-stamp a plan made for another physics build so this build will replay it: a flight not begun. */
  adoptForThisBuild(): void {
    const entry = missionById(this.store.get().missionId);
    const { now: _now, ...plan } = this.plan;
    void _now;
    const burns = plan.burns.map(({ seed: _seed, ...b }) => { void _seed; return b; });
    this.resetHistory();
    this.store.set({ plan: withLaunchRule(entry, { ...plan, burns, model: PHYSICS_MODEL, data: this.fingerprint }), now: null, notice: null });
  }

  /** `key` coalesces a burst of edits of one launch value (a chart drag) into one undo step. */
  setLaunch(l: LaunchDefaults, key: string | null = null): void {
    this.commit(withLaunchRule(missionById(this.store.get().missionId), withLaunch(this.plan, l)), {}, key);
  }

  setStateStart(center: string, epoch: number, state: readonly number[], key: string | null = null): void {
    if (isHistorical(this.store.get().missionId)) {
      this.store.set({ notice: HISTORICAL_VIEW_ONLY });
      return;
    }
    const def = missionById(this.store.get().missionId)?.def;
    if (def && (def.rules.launchOnly || def.start.kind === 'launch')) {
      this.store.set({ notice: `“${def.title}” starts with a launch; a free start is available in Sandbox.` });
      return;
    }
    this.commit(withStateStart(this.plan, center, epoch, state), {}, key);
  }

  /** `key` coalesces a drag or a burst of steps into one undo step. */
  setDuration(seconds: number, key: string | null = null): void {
    this.commit({ ...this.plan, duration: seconds }, {}, key);
  }

  /** Change the spacecraft (sandbox only: a mission's spacecraft is fixed). `key`: as for setDuration. */
  setSpacecraft(sc: Spacecraft, key: string | null = null): void {
    if (this.store.get().missionId !== 'sandbox') return;
    this.commit(setSpacecraft(this.plan, sc), {}, key);
  }

  /**
   * Add a node at mission time t, ahead of now; returns its index, or -1 with a notice when t is in the past. Over a
   * body's ground `dv` is along its axes there; while those are not known the node is given in that body's orbital frame.
   */
  addNode(t: number, frame: NodeFrame, dv: Vec3 = [1, 0, 0]): number {
    const s = this.store.get();
    // (The map's picked times are rounded to a tenth of a second.)
    if (s.now !== null && t < s.now - 0.06) {
      this.store.set({ notice: NODE_IN_PAST });
      return -1;
    }
    const put = (f: PlanFrame, v: Vec3) => this.aheadOfNow(this.plan, t, (x) => addNode(this.plan, { t: x, dv: v, frame: f, engine: 0 }));
    const orbital: PlanFrame = frame.kind === 'ground' ? { kind: 'orbital', body: frame.body } : frame;
    let r = put(orbital, dv);
    let ground = '';
    // Where it lands (and so its axes) does not depend on its direction.
    const axes = frame.kind === 'ground' ? this.groundAxes(r.plan, r.index, frame.body) : null;
    if (axes && frame.kind === 'ground') {
      r = put({ kind: 'inertial' }, toIcrf(axes, dv));
      ground = frame.body;
    }
    this.commit(r.plan, { selectedNode: r.index, nodeNames: insertName(this.names, r.index), nodeGround: insertName(this.ground, r.index, ground) });
    return r.index;
  }

  /**
   * An edit that puts a node at time t, moved on when its burn would ignite before now: a burn is centered on its
   * node, so a node at the clock, or a longer burn just ahead of it, starts a little late instead of in the past.
   */
  private aheadOfNow(plan: MissionPlan, t: number, edit: (t: number) => { plan: MissionPlan; index: number }): { plan: MissionPlan; index: number } {
    const s = this.store.get();
    const r = edit(t);
    const from = earliestIgnition({ plan, now: s.now });
    const b = r.plan.burns[r.index];
    if (s.now === null || !b || !(b.start < from) || b.seed !== undefined) return r;
    // A thousandth of a second clear of it, so rounding in start + duration / 2 cannot land before it.
    return edit(from + b.duration / 2 + 1e-3);
  }

  /**
   * `key` coalesces repeated edits of one value into one undo step (see History). A delta-v here is the plan's own (ICRF for a node over
   * the ground: setDv takes what the player sees); `ground`: the body it is given relative to from now on ('' none).
   */
  updateNode(i: number, patch: Partial<ManeuverNode>, key: string | null = null, ground: string = this.ground[i] ?? ''): void {
    const { name: _ignored, ground: _too, ...burnPatch } = patch;
    const t = burnPatch.t ?? nodesOf(this.plan)[i]?.node.t;
    if (t === undefined) return;
    // A burn already flown stays as it was flown (commit refuses the change and says so).
    const r = this.aheadOfNow(this.plan, t, (x) => updateNode(this.plan, i, x === t ? burnPatch : { ...burnPatch, t: x }));
    const moved = moveName(this.ground, i, r.index);
    this.commit(r.plan, {
      selectedNode: r.index,
      ...(r.index !== i ? { nodeNames: moveName(this.names, i, r.index) } : {}),
      nodeGround: (moved[r.index] ?? '') === ground ? moved : setName(moved, r.index, ground),
    }, key);
  }

  /** Add `delta` to delta-v component `axis` (0 prograde, 1 normal, 2 radial) of node i. */
  nudgeDv(i: number, axis: 0 | 1 | 2, delta: number): void {
    const shown = this.shownDv(i);
    if (!shown) {
      if (this.ground[i]) this.store.set({ notice: GROUND_UNKNOWN });
      return;
    }
    const dv: Vec3 = [...shown];
    dv[axis] = tidy(dv[axis] + delta, 9);
    this.setDv(i, dv, `dv:${i}:${axis}`);
  }

  /** Move burn i so that it ignites at mission time t: the time the player sees and sets (nodes.ts nodeTimeFor). */
  setIgnition(i: number, t: number, key: string | null = null): void {
    const b = this.plan.burns[i];
    if (b && b.start !== t) this.updateNode(i, { t: nodeTimeFor(this.plan, i, t) }, key);
  }

  nudgeTime(i: number, delta: number): void {
    const b = this.plan.burns[i];
    if (b) this.setIgnition(i, tidy(b.start + delta), `t:${i}`);
  }

  removeNode(i: number): void {
    this.commit(removeNode(this.plan, i), { selectedNode: null, nodeNames: removeName(this.names, i), nodeGround: removeName(this.ground, i) });
  }

  disableNode(i: number): void {
    const r = disableNode(this.plan, i);
    const name = this.names[i];
    const ground = this.ground[i];
    const parked: ManeuverNode = { ...r.parked, ...(name ? { name } : {}), ...(ground ? { ground } : {}) };
    this.commit(r.plan, { parked: [...this.store.get().parked, parked], nodeNames: removeName(this.names, i), nodeGround: removeName(this.ground, i), selectedNode: null });
  }

  enableParked(k: number): void {
    const parked = [...this.store.get().parked];
    const [node] = parked.splice(k, 1);
    if (!node) return;
    const { name, ground, ...burnNode } = node;
    const r = enableNode(this.plan, burnNode);
    this.commit(r.plan, { parked, selectedNode: r.index, nodeNames: insertName(this.names, r.index, name ?? ''), nodeGround: insertName(this.ground, r.index, ground ?? '') });
  }

  /** Add a separation at mission time t (s after the epoch); returns its index, or null with a notice saying why not. */
  addSeparation(t: number): number | null {
    const r = addSeparation(this.plan, t);
    if ('error' in r) {
      this.store.set({ notice: r.error });
      return null;
    }
    this.commit(r.plan, { selectedSeparation: r.index, selectedNode: null });
    return r.index;
  }

  /** "Separate now" after burn i: one second after its cutoff. */
  separateAfter(i: number): number | null {
    const o = separationOffer(this.plan, i);
    return o ? this.addSeparation(o.time) : null;
  }

  /** Move separation j to mission time t; `key` coalesces a drag or a burst of steps into one undo step. */
  moveSeparation(j: number, t: number, key: string | null = null): number | null {
    const r = moveSeparation(this.plan, j, t);
    if ('error' in r) {
      this.store.set({ notice: r.error });
      return null;
    }
    this.commit(r.plan, { selectedSeparation: r.index }, key);
    return r.index;
  }

  removeSeparation(j: number): void {
    this.commit(removeSeparation(this.plan, j), { selectedSeparation: null });
  }

  /** Change the whole stack below the spacecraft (sandbox only); `null` removes the vehicle (free delivery). `key`: as for setDuration. */
  setStages(lower: readonly Spacecraft[] | null, key: string | null = null): void {
    if (this.store.get().missionId !== 'sandbox') return;
    this.commit(setStages(this.plan, lower, this.plan.spacecraft), {}, key);
  }

  deleteParked(k: number): void {
    const parked = [...this.store.get().parked];
    parked.splice(k, 1);
    this.commit(this.plan, { parked });
  }
}

/** Without the float noise that repeated steps leave: to `digits` decimals, far below any step, so that a step changes no other digit of the value. */
export function tidy(x: number, digits = 6): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}
