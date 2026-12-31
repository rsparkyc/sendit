/**
 * The way a burn slides along while its time is dragged on the map: the flight without that burn. Pure.
 *
 * Moved later, a burn no longer happens where it was: the ship coasts on until the new time. So the way is the flight up to the
 * burn's ignition, which is the same with it and without, and from there the coast without it (purple), not the line flown with
 * it (blue). The two meet at the ignition: the coast starts from the flight's own state there. The burns before it are in both;
 * the ones after it bound how far it may go (`burnTimeWithin`), so none of them is on the way.
 *
 * It stays the same for the whole drag: the flights of new times that come in meanwhile only make it longer (`extend`), since a
 * coast is sent to the page only so far (cutSamples).
 */
import { vertexAt } from './ahead';
import { REPLAY_SAMPLE_STRIDE, simulationStartOffset, type MissionPlan } from './mission-layer';
import { updateNode } from './nodes';
import { SAMPLE_STRIDE, trajectoryFrom, type Trajectory } from './trajectory';

const S = REPLAY_SAMPLE_STRIDE;
/** Samples of the way on either side of the burn that are put on the map at once: 55 revolutions of a low orbit in a flight of years, 7 in a short one. */
export const WAY_SAMPLES = 1500;

/** Number of samples before absolute time t (`through`: or at it, but for rounding). */
function samplesBefore(x: Float64Array, t: number, through = false): number {
  let lo = 0, hi = x.length / S;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (through ? x[m * S] <= t + 1e-6 : x[m * S] < t - 1e-6) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export class BurnWay {
  /** How many of the flight's samples are on it: up to where the coast starts, or without one to the ignition. */
  private join: number;

  /**
   * `flight`: samples of the flight with burn `k` of `plan`; `coast`: those of the coast without it, from a state just before its
   * ignition on (null: not known yet, and the way ends at the ignition).
   */
  constructor(readonly plan: MissionPlan, readonly k: number, private readonly flight: Float64Array, private coast: Float64Array | null) {
    this.join = this.joined();
  }

  private joined(): number {
    return this.coast ? samplesBefore(this.flight, this.coast[0]) : samplesBefore(this.flight, this.ignition, true);
  }

  /** Where the coast without the burn begins, absolute s. */
  get ignition(): number {
    return this.plan.epoch + this.plan.burns[this.k].start;
  }

  /** Whether it goes on past the ignition. */
  get coasts(): boolean {
    return this.coast !== null;
  }

  get count(): number {
    return this.join + (this.coast ? this.coast.length / S : 0);
  }

  private time(i: number): number {
    return i < this.join ? this.flight[i * S] : this.coast![(i - this.join) * S];
  }

  /** Its last time, absolute s. */
  get end(): number {
    return this.count ? this.time(this.count - 1) : -Infinity;
  }

  /** Another coast without the burn, from a later ignition on: what it has past the end is added. Whether there was any. */
  extend(coast: Float64Array): boolean {
    if (!coast.length) return false;
    if (!this.coast) {
      this.coast = coast;
      this.join = this.joined();
      return true;
    }
    // (One that starts past the end would leave a gap.)
    const from = samplesBefore(coast, this.end, true);
    if (from === 0 || from * S >= coast.length) return false;
    const more = coast.subarray(from * S), all = new Float64Array(this.coast.length + more.length);
    all.set(this.coast);
    all.set(more, this.coast.length);
    this.coast = all;
    return true;
  }

  /** The stretch of at most `around` samples on either side of absolute time t, and whether the way goes on past its two ends. */
  part(t: number, around = WAY_SAMPLES): { line: Trajectory; before: boolean; after: boolean } {
    const n = this.count;
    let lo = 0, hi = n;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.time(m) <= t) lo = m + 1;
      else hi = m;
    }
    const a = Math.max(0, lo - around), b = Math.min(n, lo + around);
    const out = new Float64Array(Math.max(0, b - a) * SAMPLE_STRIDE);
    for (let i = a; i < b; i++) {
      const [x, o] = i < this.join ? [this.flight, i * S] : [this.coast!, (i - this.join) * S];
      out.set(x.subarray(o, o + SAMPLE_STRIDE), (i - a) * SAMPLE_STRIDE);
    }
    return { line: trajectoryFrom(out), before: a > 0, after: b < n };
  }
}

/** Whether two plans fly the same up to their burns `k`: then what is known of one's way without that burn is the other's too. */
export function sameBefore(a: MissionPlan, b: MissionPlan, k: number): boolean {
  if (a === b) return true;
  const key = (p: MissionPlan) => {
    const { duration: _d, burns, separations, ...rest } = p;
    const last = burns[k - 1];
    return JSON.stringify([rest, burns.slice(0, k), (separations ?? []).filter((x) => last && x.time <= last.start)]);
  };
  return !!a.burns[k] && !!b.burns[k] && key(a) === key(b);
}

/** Whether absolute time t is near enough to an end of a stretch of the way (`times`) past which it goes on that the next stretch is due. */
export function partDue(times: ArrayLike<number>, before: boolean, after: boolean, t: number): boolean {
  const n = times.length, i = vertexAt(times, t);
  return (before && i < n / 8) || (after && i > (7 * n) / 8);
}

/** Node times are kept to this, s (gizmo.ts). */
const TICK = 0.1;
/**
 * The node time (the burn's center) nearest `t` at which burn i keeps its place among the others: it ignites no earlier than
 * `earliest` (now), the start of the flight and the cutoff of the burn before it, and is over when the next one ignites.
 * Null: there is no room at all. The burn's length is that at the new time, where another stage may fire it.
 */
export function burnTimeWithin(plan: MissionPlan, i: number, t: number, earliest: number): number | null {
  const prev = plan.burns[i - 1], next = plan.burns[i + 1];
  const from = Math.max(earliest, simulationStartOffset(plan.start), prev ? prev.start + prev.duration : -Infinity);
  const to = next ? next.start : Infinity;
  let duration = plan.burns[i].duration;
  if (plan.separations?.length) {
    const r = updateNode(plan, i, { t });
    if (r.index === i) duration = r.plan.burns[i].duration;
  }
  // (A thousandth of a second clear, so that rounding in start + duration / 2 does not make them overlap.)
  const lo = Math.ceil((from + duration / 2 + 1e-3) / TICK) * TICK, hi = Math.floor((to - duration / 2 - 1e-3) / TICK) * TICK;
  return lo > hi ? null : Math.min(hi, Math.max(lo, t));
}
