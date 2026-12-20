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
import { HISTORICAL_VIEW_ONLY, initialPlan, isHistorical, missionById, missionForLoadedPlan, MISSIONS, withLaunch, withLaunchRule, withStateStart, type LaunchDefaults } from './missions';
import { PHYSICS_MODEL, randomSeed, type SeedSource, simulationStartOffset, type MissionPlan, type PlanFrame, type Spacecraft } from './mission-layer';
import { addNode, addSeparation, disableNode, enableNode, moveSeparation, nodesOf, removeNode, removeSeparation, separationOffer, setSpacecraft, setStages, updateNode, type ManeuverNode, type Vec3 } from './nodes';
import type { AppState, Store } from './store';
import type { FrameSpec } from './frames';
import type { Aim } from './aims';
import { History } from './history';
import { earliestIgnition, ignite, nextIgnition, nowMet, nowT, openPlan, pastChange, rewound } from './flight';
import { insertName, moveName, remapNames, removeName, sanitizeName, setName } from './node-names';

/** What undo restores: the plan, the disabled nodes and the selection. */
export interface PlanSnapshot {
  plan: MissionPlan;
  parked: readonly ManeuverNode[];
  nodeNames: readonly string[];
  aims: readonly Aim[];
  selectedNode: number | null;
}
import { bodyIndex } from './physics';

/** Missions that read best in a particular frame start in it (the player can change it in View). */
const SUGGESTED_FRAME: Readonly<Record<string, () => FrameSpec>> = {
  // A geostationary satellite is a fixed point over one longitude in Earth's surface frame.
  'geo-from-leo': () => ({ kind: 'surface', center: bodyIndex('earth') }),
};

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
    return { plan: s.plan, parked: s.parked, nodeNames: s.nodeNames, aims: s.aims, selectedNode: s.selectedNode };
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
    if (open) this.history.beginGesture();
    else this.history.endGesture();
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
    if (s) this.store.set({ plan: s.plan, parked: s.parked, nodeNames: s.nodeNames, aims: s.aims, selectedNode: s.selectedNode });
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
    if (plan === this.plan && !('parked' in extra) && !('nodeNames' in extra)) {
      this.store.set(extra);
      return;
    }
    this.record(key);
    this.store.set({ plan, ...extra });
  }

  selectMission(id: string): void {
    const m = missionById(id) ?? MISSIONS[0];
    // A flight not begun; a historical one is a finished flight (nothing of it is the player's to fly).
    const { plan, now } = openPlan(initialPlan(m, this.fingerprint), this.fingerprint);
    const frame = SUGGESTED_FRAME[m.id]?.();
    // The cursor starts with the clock; in a historical flight (all flown) at its start, to be looked through.
    const t = plan.epoch + simulationStartOffset(plan.start);
    this.resetHistory();
    this.store.set({ missionId: m.id, plan, now, parked: [], nodeNames: [], aims: [], selectedNode: null, selectedSeparation: null, selectedEvent: null, replay: null, ahead: null, paused: true, t, loadingTarget: t, ...(frame ? { frame } : {}) });
  }

  /** Replace the whole plan (shared link, saved state, a leaderboard flight): the clock is the plan's own. */
  load(missionId: string, plan: MissionPlan, parked: readonly ManeuverNode[] = [], nodeNames: readonly string[] = [], aims: readonly Aim[] = []): void {
    const open = openPlan(plan, this.fingerprint);
    const m = missionForLoadedPlan(missionId, open.plan);
    const notice = [isHistorical(m.missionId) ? null : open.notice, m.notice].filter(Boolean).join('\n');
    const t = nowT(open);
    this.resetHistory();
    this.store.set({ missionId: m.missionId, plan: open.plan, now: open.now, paused: true, t, loadingTarget: t, parked, nodeNames, aims, selectedNode: null, selectedSeparation: null, selectedEvent: null, replay: null, ahead: null, ...(notice ? { notice } : {}) });
  }

  /** Replace the plan with one made by a planning aid (same mission; ordinary nodes), which may note the passes it aims for. */
  replacePlan(plan: MissionPlan, selectedNode: number | null = null, aims: readonly Aim[] = this.store.get().aims): void {
    this.commit(plan, { selectedNode, aims, nodeNames: remapNames(this.names, this.plan.burns, plan.burns) });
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

  setStateStart(center: string, epoch: number, state: number[]): void {
    if (isHistorical(this.store.get().missionId)) {
      this.store.set({ notice: HISTORICAL_VIEW_ONLY });
      return;
    }
    const def = missionById(this.store.get().missionId)?.def;
    if (def && (def.rules.launchOnly || def.start.kind === 'launch')) {
      this.store.set({ notice: `“${def.title}” starts with a launch; a free start is available in Sandbox.` });
      return;
    }
    this.commit(withStateStart(this.plan, center, epoch, state));
  }

  setDuration(seconds: number): void {
    this.commit({ ...this.plan, duration: seconds });
  }

  /** Change the spacecraft (sandbox only: a mission's spacecraft is fixed). */
  setSpacecraft(sc: Spacecraft): void {
    if (this.store.get().missionId !== 'sandbox') return;
    this.commit(setSpacecraft(this.plan, sc));
  }

  /** Add a node at mission time t, ahead of now; returns its index, or -1 with a notice when t is in the past. */
  addNode(t: number, frame: PlanFrame, dv: Vec3 = [1, 0, 0]): number {
    const s = this.store.get();
    // (The map's picked times are rounded to a tenth of a second.)
    if (s.now !== null && t < s.now - 0.06) {
      this.store.set({ notice: NODE_IN_PAST });
      return -1;
    }
    const r = this.aheadOfNow(this.plan, t, (x) => addNode(this.plan, { t: x, dv, frame, engine: 0 }));
    this.commit(r.plan, { selectedNode: r.index, nodeNames: insertName(this.names, r.index) });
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

  /** `key` coalesces repeated edits of one value into one undo step (see History). */
  updateNode(i: number, patch: Partial<ManeuverNode>, key: string | null = null): void {
    const { name: _ignored, ...burnPatch } = patch;
    const t = burnPatch.t ?? nodesOf(this.plan)[i]?.node.t;
    if (t === undefined) return;
    // A burn already flown stays as it was flown (commit refuses the change and says so).
    const r = this.aheadOfNow(this.plan, t, (x) => updateNode(this.plan, i, x === t ? burnPatch : { ...burnPatch, t: x }));
    this.commit(r.plan, { selectedNode: r.index, ...(r.index !== i ? { nodeNames: moveName(this.names, i, r.index) } : {}) }, key);
  }

  /** Add `delta` to delta-v component `axis` (0 prograde, 1 normal, 2 radial) of node i. */
  nudgeDv(i: number, axis: 0 | 1 | 2, delta: number): void {
    const n = nodesOf(this.plan)[i]?.node;
    if (!n) return;
    const dv: Vec3 = [...n.dv];
    dv[axis] = roundTo(dv[axis] + delta, Math.abs(delta));
    this.updateNode(i, { dv }, `dv:${i}:${axis}`);
  }

  nudgeTime(i: number, delta: number): void {
    const n = nodesOf(this.plan)[i]?.node;
    if (!n) return;
    this.updateNode(i, { t: roundTo(n.t + delta, Math.abs(delta)) }, `t:${i}`);
  }

  removeNode(i: number): void {
    this.commit(removeNode(this.plan, i), { selectedNode: null, nodeNames: removeName(this.names, i) });
  }

  disableNode(i: number): void {
    const r = disableNode(this.plan, i);
    const name = this.names[i];
    const parked: ManeuverNode = name ? { ...r.parked, name } : r.parked;
    this.commit(r.plan, { parked: [...this.store.get().parked, parked], nodeNames: removeName(this.names, i), selectedNode: null });
  }

  enableParked(k: number): void {
    const parked = [...this.store.get().parked];
    const [node] = parked.splice(k, 1);
    if (!node) return;
    const { name, ...burnNode } = node;
    const r = enableNode(this.plan, burnNode);
    this.commit(r.plan, { parked, selectedNode: r.index, nodeNames: insertName(this.names, r.index, name ?? '') });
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

  /** Change the whole stack below the spacecraft (sandbox only); `null` removes the vehicle (free delivery). */
  setStages(lower: readonly Spacecraft[] | null, sc: Spacecraft = this.plan.spacecraft): void {
    if (this.store.get().missionId !== 'sandbox') return;
    this.commit(setStages(this.plan, lower, sc));
  }

  deleteParked(k: number): void {
    const parked = [...this.store.get().parked];
    parked.splice(k, 1);
    this.commit(this.plan, { parked });
  }
}

/** Round x to a multiple of step / 100 so repeated nudges do not accumulate float noise in the display. */
function roundTo(x: number, step: number): number {
  if (!(step > 0)) return x;
  const q = step / 100;
  return Math.round(x / q) * q;
}
