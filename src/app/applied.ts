/**
 * Current vs planned trajectory (#144), in the spirit of Principia's flight
 * planner: the APPLIED plan is where the craft currently goes; edits made since
 * (a new node, a node moved or changed) are previewed against it until applied.
 * Display only: the applied plan never reaches the replay or a score. Pure.
 */
import { encodePlan, type MissionPlan } from './mission-layer';

let memo: { a: MissionPlan; b: MissionPlan; differs: boolean } | null = null;

/** True when `plan` has edits not yet applied (it flies differently from `applied`). False with nothing applied yet. */
export function hasUnapplied(applied: MissionPlan | null | undefined, plan: MissionPlan): boolean {
  if (!applied || applied === plan) return false;
  if (memo && memo.a === applied && memo.b === plan) return memo.differs;
  let differs: boolean;
  try {
    differs = encodePlan(applied) !== encodePlan(plan);
  } catch {
    differs = true; // an invalid edit (it does not encode) is an unapplied change
  }
  memo = { a: applied, b: plan, differs };
  return differs;
}
