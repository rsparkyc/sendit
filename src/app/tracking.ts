/**
 * Tracking (issue #206): how fast the player finds out how a burn went. Pure.
 *
 * When a burn cuts off, nobody knows its error: the best estimate is the burn as commanded, and the band is as wide as
 * it was drawn before. Tracking then narrows it with game time. The rule, for every flown burn alike:
 *
 *     d(ln variance)/dt = -1/tau(d),   tau(d) = nearTau * sqrt(1 + d / nearDistance)
 *
 * with d the craft's distance from Earth, starting when the first signal after cutoff gets here (d / c later): under an
 * hour in low orbit, days between the planets, and no ground stations. The constants are an estimate, fitted to how soon
 * launch providers and flight teams say they know (docs/burn-errors.md). The share of the error's variance still open, f, goes down in steps ("levels": level j leaves step^j), so
 * the flight is flown again only when a level is reached; past the last level the error is known and the estimate is the
 * true path. What a level makes of the burn's error is the core's (core/src/mission/dispersion.rs estimate).
 *
 * The levels follow from the plan, its seeds and the clock alone: a reload or a link shows the same picture. d is taken
 * along the part of the true flight behind now: ranging gives that distance directly. When it will be known is said from
 * the estimate (knownAt), so that nothing ahead of now shows.
 */
import { burnsIgnited } from './flight';
import type { MissionPlan } from './mission-layer';

/** The constants to tune. */
export const TRACKING = {
  /** Time for the variance to fall to 1/e close to Earth, s (sigma falls to 1/e in twice that). */
  nearTau: 3 * 60,
  /** Distance from Earth beyond which tracking slows down, m. */
  nearDistance: 4e6,
  /** Each level leaves this share of the variance of the one before. */
  step: 0.85,
  /** Below this share of the variance (sigma: 1% of what it was) the error counts as known. */
  known: 1e-4,
} as const;

/** Speed of light, m/s. */
const C = 299_792_458;

/** The level at which a burn's error is known. */
export const KNOWN_LEVEL = Math.ceil(Math.log(TRACKING.known) / Math.log(TRACKING.step));
/** Marks a known error in a list of levels (as in the core). */
export const KNOWN = -1;

export const trackingTau = (distance: number): number => TRACKING.nearTau * Math.sqrt(1 + distance / TRACKING.nearDistance);

/** Share of a burn's error (sigma) still open at a level. */
export const openShare = (level: number): number => (level === KNOWN ? 0 : TRACKING.step ** (level / 2));

/** What tracking says about a flight, as the replay worker found it. */
export interface Tracked {
  /** Per flown burn, the mission times at which it reaches level 1, 2, ... KNOWN_LEVEL (as far as the flight goes). */
  times: number[][];
  /**
   * Where the true flight ends, mission time. Only the clock may read it (flight.ts: it stops there); nothing shown does
   * before the clock is there.
   */
  end: number;
  /** Per flown burn, its level by the clock when this flight was flown, and the level it was flown with (see bumped). */
  base: number[];
  levels: number[];
  /**
   * When the last open burn's error should be known, mission time, going by the estimate; null when not before it ends.
   * The one to show: `times` go along the true flight, and where they stop would give away an impact ahead.
   */
  knownAt: number | null;
}

/**
 * When each burn reaches each level. `rel`: the flight relative to Earth, 7 numbers per sample (t absolute, position,
 * velocity), from the first cutoff on; `cutoffs`: the flown burns' ends, absolute s.
 */
export function levelTimes(rel: Float64Array, epoch: number, cutoffs: readonly number[]): number[][] {
  const n = rel.length / 7;
  const distance = (i: number) => Math.hypot(rel[7 * i + 1], rel[7 * i + 2], rel[7 * i + 3]);
  const rate = (i: number) => 1 / trackingTau(distance(i));
  const x = new Float64Array(n);
  for (let i = 1; i < n; i++) x[i] = x[i - 1] + 0.5 * (rate(i) + rate(i - 1)) * (rel[7 * i] - rel[7 * (i - 1)]);
  const per = -Math.log(TRACKING.step);
  return cutoffs.map((cutoff) => {
    const out: number[] = [];
    let i = 1;
    while (i < n && rel[7 * i] < cutoff) i++;
    if (i >= n) return out;
    const c = cutoff + distance(i) / C;
    while (i < n && rel[7 * i] < c) i++;
    if (i >= n) return out;
    const at = (t: number) => x[i - 1] + ((x[i] - x[i - 1]) * (t - rel[7 * (i - 1)])) / (rel[7 * i] - rel[7 * (i - 1)]);
    const x0 = at(Math.max(c, rel[0]));
    for (let j = 1; j <= KNOWN_LEVEL; j++) {
      const want = x0 + j * per;
      while (i < n && x[i] < want) i++;
      if (i >= n) break;
      out.push(rel[7 * (i - 1)] + ((rel[7 * i] - rel[7 * (i - 1)]) * (want - x[i - 1])) / (x[i] - x[i - 1]) - epoch);
    }
    return out;
  });
}

/** Each burn's level at mission time `now`; all known once the flight is over (it can then be looked through at leisure). */
export function levelsAt(t: Pick<Tracked, 'times' | 'end'>, now: number): number[] {
  if (now >= t.end - 1e-3) return t.times.map(() => KNOWN);
  return t.times.map((ts) => {
    let j = 0;
    while (j < ts.length && ts[j] <= now) j++;
    return j >= KNOWN_LEVEL ? KNOWN : j;
  });
}

/**
 * Levels to try when the estimate ends (an impact) before now while the craft is still being tracked: the estimate is
 * plainly wrong, so more of the error counts as found out. Repeated until the estimate gets as far as now; the truth does.
 */
export const bumped = (levels: readonly number[]): number[] => levels.map((l) => (l === KNOWN || l + 8 >= KNOWN_LEVEL ? KNOWN : l + 8));

/** Every flown burn's error is known: the flight shown is the true one. */
export const allKnown = (t: Tracked | null): boolean => !t || t.levels.every((l) => l === KNOWN);

/**
 * The levels to plan with (planner worker), from the flight shown: what it knows of each burn flown, and nothing of one it
 * does not have yet (fired since, or flown again with another seed). Null: nothing is open.
 */
export function planningLevels(plan: MissionPlan, shown: { plan: MissionPlan; tracking: Tracked | null } | null): number[] | null {
  const out = plan.burns.slice(0, burnsIgnited(plan)).map((b, i) => (shown?.plan.burns[i]?.seed !== b.seed ? 0 : shown!.tracking ? shown!.tracking.levels[i] ?? 0 : KNOWN));
  return out.some((l) => l !== KNOWN) ? out : null;
}

/** When the last burn reaches the last level, from levelTimes; null when the flight ends before that. */
export function allKnownAt(times: readonly number[][]): number | null {
  let last = -Infinity;
  for (const ts of times) {
    if (ts.length < KNOWN_LEVEL) return null;
    last = Math.max(last, ts[KNOWN_LEVEL - 1]);
  }
  return last;
}

/**
 * Share of the variance open at `from` still open at each of `ts` (absolute s, ascending), along a flight relative to
 * Earth (7 numbers per sample, levelTimes' input): what waiting would do, going by the estimate.
 */
export function openVariance(rel: Float64Array, from: number, ts: readonly number[]): number[] {
  const n = rel.length / 7;
  const rate = (i: number) => 1 / trackingTau(Math.hypot(rel[7 * i + 1], rel[7 * i + 2], rel[7 * i + 3]));
  let i = 1, x = 0, t = from;
  return ts.map((to) => {
    while (t < to && i < n) {
      const b = Math.min(to, rel[7 * i]);
      if (b > t) { x += (b - t) * 0.5 * (rate(i - 1) + rate(i)); t = b; }
      if (rel[7 * i] <= t) i++;
    }
    const f = Math.exp(-x);
    return f < TRACKING.known ? 0 : f;
  });
}
