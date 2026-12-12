/**
 * A node deleted (or disabled): the flight drawn for the old plan is wrong from that node's burn on. Until the
 * edited plan's replay arrives, the page shows only the part before it, as a preview of the new plan.
 */
import { REPLAY_SAMPLE_STRIDE, type MissionPlan } from './mission-layer';
import type { ReplayView } from './store';

/**
 * Index of the first burn of `prev` that `next` dropped, or null if `next` dropped none. Nodes are rebuilt from
 * the edited one on (nodes.ts rebuild), so the burns before it keep their identity.
 */
export function removedBurn(prev: MissionPlan, next: MissionPlan): number | null {
  if (next.burns.length >= prev.burns.length || next.epoch !== prev.epoch) return null;
  let i = 0;
  while (i < next.burns.length && next.burns[i] === prev.burns[i]) i++;
  return i;
}

/**
 * The part of `r` (a replay of `prev`) still valid for `next`, which dropped burn `i` of `prev`: the flight up to
 * that burn's ignition, marked as a preview of `next`. Null if none of it is (the burn is at or before the start).
 */
export function trimReplay(r: ReplayView, prev: MissionPlan, next: MissionPlan, i: number): ReplayView | null {
  if (r.plan !== prev) return null;
  const cut = prev.epoch + prev.burns[i].start;
  const S = REPLAY_SAMPLE_STRIDE;
  const s = r.samples;
  let n = 0;
  while (n * S < s.length && s[n * S] < cut) n++;
  if (n === 0) return null;
  return {
    ...r,
    plan: next,
    result: { ...r.result, burns: r.result.burns.slice(0, i), events: r.result.events.filter((e) => e.t < cut) },
    evaluation: null,
    samples: s.slice(0, n * S),
    preview: cut - prev.epoch,
  };
}
