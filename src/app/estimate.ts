/**
 * The best estimate of a flight at a moment of the game clock (issue #206), flown in the Rust core: shared by the replay
 * worker and the tests. The rule of how fast tracking works is in tracking.ts, what it makes of an error in the core
 * (core/src/mission/dispersion.rs estimate).
 */
import { historyKey } from './ahead';
import type { CoreEngine, CoreFullReplay, Sampling } from './core-engine';
import { burnsIgnited } from './flight';
import type { MissionDefinition, MissionPlan } from './mission-layer';
import { BODIES } from './physics';
import { KNOWN, allKnown, allKnownAt, bumped, levelTimes, levelsAt, type Tracked } from './tracking';

const EARTH = BODIES.findIndex((b) => b.id === 'earth');
/** Samples of the true flight used for its distance from Earth. */
const TRACK_SAMPLES = 20_000;

/** Flies the true flight of the burns flown so far, once per history, and keeps of it only what tracking needs. */
export class Tracker {
  private truth: { key: string; times: number[][]; end: number } | null = null;
  /** True flights flown so far. */
  flights = 0;

  constructor(private readonly engine: CoreEngine) {}

  /**
   * What tracking knows of the plan's flown burns at `now` (mission time); null when nothing is open. Flying the true
   * flight replaces the engine's latest flight and its snapshots: fly the estimate (flyEstimate) before resuming any.
   */
  at(plan: MissionPlan, missionId: string, def: MissionDefinition | null, now: number | null): Tracked | null {
    const k = burnsIgnited(plan);
    if (k === 0 || now === null || now >= plan.duration - 1e-3) return null;
    // Up to the next ignition: what comes after it is not flown, and depends on a seed not drawn yet.
    const end = plan.burns[k]?.start ?? plan.duration;
    const key = `${historyKey(plan, missionId, k)}|${end}`;
    if (this.truth?.key !== key) {
      this.flights++;
      this.engine.setTracking(null);
      const burns = plan.burns.slice(0, k);
      const x = this.engine.replayFull({ ...plan, burns, duration: end, ...(plan.separations ? { separations: plan.separations.filter((s) => s.time < end) } : {}) }, missionId, def, 2);
      const cutoffs = burns.map((b) => plan.epoch + b.start + b.duration);
      const finalT = x.result.finalT - plan.epoch;
      this.truth = { key, times: levelTimes(this.engine.relative(EARTH, cutoffs[0] - 600, Infinity, TRACK_SAMPLES), plan.epoch, cutoffs), end: finalT < end - 1e-3 ? finalT : plan.duration };
    }
    const base = levelsAt(this.truth, now);
    return base.every((l) => l === KNOWN) ? null : { times: this.truth.times, end: this.truth.end, base, levels: base, knownAt: null };
  }
}

/** Fly the plan with the errors known so far (`known`, from Tracker.at); its levels go up when the estimate ends before now (tracking.ts bumped). */
export function flyEstimate(engine: CoreEngine, plan: MissionPlan, missionId: string, def: MissionDefinition | null, now: number | null, known: Tracked | null, sampling: Sampling): { flight: CoreFullReplay; tracking: Tracked | null } {
  for (let t = known; ; t = { ...t, levels: bumped(t.levels) }) {
    engine.setTracking(t && t.levels);
    const flight = engine.replayFull(plan, missionId, def, sampling);
    if (!t || allKnown(t)) return { flight, tracking: t };
    if (flight.result.finalT - plan.epoch < (now ?? 0) - 1e-3) continue;
    const cutoffs = plan.burns.slice(0, t.levels.length).map((b) => plan.epoch + b.start + b.duration);
    const times = levelTimes(engine.relative(EARTH, cutoffs[0] - 600, Infinity, TRACK_SAMPLES), plan.epoch, cutoffs);
    return { flight, tracking: { ...t, knownAt: allKnownAt(times) } };
  }
}
