/**
 * Flight prediction horizon (issue #143), in the spirit of Principia's flight
 * planner: the plan's duration is the PLAN LENGTH, a hard ceiling in mission
 * time; the predicted trajectory runs past the later of the cursor (where the
 * player is looking: the craft's current time) and the plan's last action
 * (burn end, separation), then on for about STEPS more integrator steps (the
 * compute budget), never past the plan length. The integrator tolerance is
 * not a setting: it stays the plan's rtol, as before.
 *
 * The horizon is a drawing decision only. The prediction is the same replay
 * flown to an earlier end (same initial state, burns and tolerance, so the
 * integrator takes the same steps up to the cut): its trajectory is exactly
 * the first part of the full flight, bit for bit. A scored mission is still
 * replayed in full for its evaluation; the leaderboard replays the plan's full
 * length as before, so no digest depends on the horizon.
 *
 * Steps are turned into time with the pace measured on the previous run
 * (simulated seconds per step, rounded to a power of two), so the budget is
 * approximate on the first run and settles after it: the horizon depends on
 * that history, never on wall-clock time. Pure.
 */
import { simulationStartOffset, type MissionPlan } from './mission-layer';
import { DAY } from './time';

/** Step budgets offered in the View tab; the first run of a plan uses DEFAULT_PREDICTION_STEPS. */
export const PREDICTION_STEP_CHOICES: readonly number[] = [2_000, 5_000, 20_000, 50_000, 200_000];
export const DEFAULT_PREDICTION_STEPS = 20_000;
/** Pace assumed before any run was measured, simulated s per step (a low orbit at the default tolerance). */
export const DEFAULT_SECONDS_PER_STEP = 30;
/** The prediction always reaches at least this far past the last action, s. */
export const MIN_PREDICTION_TAIL = 0.25 * DAY;

/** Mission time (s after the epoch) of the plan's last action: the end of its last burn or its last separation, else the start of flight. */
export function lastActionMet(plan: MissionPlan): number {
  let t = simulationStartOffset(plan.start);
  for (const b of plan.burns) if (b.start + b.duration > t) t = b.start + b.duration;
  for (const s of plan.separations ?? []) if (s.time > t) t = s.time;
  return t;
}

export interface PredictionInput {
  /** Cursor, mission time (s after the epoch); NaN or below the start: ignored. */
  cursorMet: number;
  /** Integrator step budget past the later of the cursor and the last action. */
  steps: number;
  /** Measured pace, simulated s per step (<= 0 or not finite: DEFAULT_SECONDS_PER_STEP). */
  secondsPerStep: number;
}

/** Mission time (s) the prediction is flown to: never past the plan length (plan.duration). */
export function predictionEnd(plan: MissionPlan, p: PredictionInput): number {
  const from = Math.max(lastActionMet(plan), Number.isFinite(p.cursorMet) ? p.cursorMet : -Infinity);
  const pace = Number.isFinite(p.secondsPerStep) && p.secondsPerStep > 0 ? p.secondsPerStep : DEFAULT_SECONDS_PER_STEP;
  const tail = Math.max(MIN_PREDICTION_TAIL, Math.max(0, p.steps) * pace);
  return Math.min(plan.duration, from + tail);
}

/**
 * The pace of a run, for the next horizon: simulated s per step over a flight from `startMet` to `endMet`
 * (mission time) in `steps` steps; null when the run says nothing. The whole flight's pace: burns and low
 * orbits before the last action usually step finer than the coast after it, so this errs toward a shorter
 * horizon (the budget is not exceeded); moving the cursor further extends it.
 */
export function measuredPace(startMet: number, endMet: number, steps: number): number | null {
  if (!(steps > 0) || !(endMet > startMet)) return null;
  // Rounded to a power of two: small edits do not move the horizon (the drawn end does not jitter between edits).
  return 2 ** Math.round(Math.log2((endMet - startMet) / steps));
}

/** "1.2 d", "36 d", "2.1 y": a plan length or horizon for the UI. */
export function formatSpan(seconds: number): string {
  const d = seconds / DAY;
  if (d >= 730) return `${(d / 365.25).toFixed(1)} y`;
  return d >= 10 ? `${d.toFixed(0)} d` : `${d.toFixed(1)} d`;
}
