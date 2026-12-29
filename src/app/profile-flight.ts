/**
 * The flight as planned, flown (profile.ts): its passes, and its path for the map. Runs in profile-worker.ts and in tests.
 */
import { cutSamples, drawnTurn, thinSamples } from './ahead';
import type { CoreEngine } from './core-engine';
import { REPLAY_SAMPLE_STRIDE as S, type TrajectoryEvent } from './mission-layer';
import { comesBy } from './pass-scale';
import { passesOf, type Pass, type PlannedFlight } from './profile';

/** Points sent to the page at most, however long the flight and however many revolutions it has. */
export const PROFILE_POINTS = 8000;

export interface FlownProfile {
  passes: Pass[];
  /** Its path, REPLAY_SAMPLE_STRIDE numbers a point, from the first burn on. */
  samples: Float64Array;
}

/** Where the drawing stops: the end, or once round the orbit it stays in after its last burn (the rest would lie on it). */
function drawnTo(p: PlannedFlight, events: readonly TrajectoryEvent[], end: number): number {
  const b = p.plan.burns[p.plan.burns.length - 1];
  const from = p.plan.epoch + (b ? b.start + b.duration : 0);
  const by = new Map<string, number[]>();
  for (const e of events) {
    if (e.kind !== 'periapsis' || e.t < from || e.body === 'sun') continue;
    // (About a planet every revolution has a point closest to each of its moons, mostly far from it.)
    if (e.distance > comesBy(e.body)) continue;
    const ts = by.get(e.body) ?? [];
    ts.push(e.t);
    by.set(e.body, ts);
    // (Two in a row about one body, with a third to say it goes on: flybys of moons in between start the count again.)
    if (ts.length > 2) return ts[1];
    for (const k of by.keys()) if (k !== e.body) by.delete(k);
  }
  return end;
}

export function flyProfile(engine: CoreEngine, p: PlannedFlight): FlownProfile {
  engine.setTracking(p.levels.length ? p.levels : null);
  // (Under no mission's id: its spheres would not have every body's coming and going.)
  const { result, samples } = engine.replayFull(p.plan, 'sandbox', null, 6);
  const first = p.plan.burns[0];
  const from = p.plan.epoch + (first ? first.start : 0);
  const edges = p.plan.burns.flatMap((b) => [p.plan.epoch + b.start, p.plan.epoch + b.start + b.duration]);
  const cut = cutSamples(samples, from, drawnTo(p, result.events, result.finalT), Infinity, 1);
  return { passes: passesOf(result.events), samples: capped(thinSamples(cut, drawnTurn(cut, PROFILE_POINTS), edges), PROFILE_POINTS) };
}

/** Every so-manieth point, with the last, when there are still more than `max`. */
export function capped(x: Float64Array, max: number): Float64Array {
  const n = x.length / S;
  if (n <= max) return x;
  const out = new Float64Array(max * S);
  for (let i = 0; i < max; i++) {
    const j = Math.round((i * (n - 1)) / (max - 1));
    out.set(x.subarray(j * S, (j + 1) * S), i * S);
  }
  return out;
}
