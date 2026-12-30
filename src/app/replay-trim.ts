/**
 * A burn deleted or disabled (issue #134): the flight on the map goes through a burn that is gone. Until the edited
 * plan's replay arrives, the page shows only what still holds of it, as a preview of the edited plan: the flight up to
 * where the two plans part and, when the coast without that burn has been flown (AheadView), on along it to the next one.
 */
import { REPLAY_SAMPLE_STRIDE as S, type MissionPlan } from './mission-layer';
import { previewEvents } from './live-events';
import { burnsIgnited } from './flight';
import type { AheadView, Kept, ReplayView } from './store';

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Where the flights of two plans part: at mission time `t` (Infinity: nowhere), with their first `burns` burns the same.
 * Null when they differ from the start (the launch, the spacecraft).
 */
export function plansPart(a: MissionPlan, b: MissionPlan): { t: number; burns: number } | null {
  const { duration: _da, now: _na, burns: ba, separations: sa = [], ...restA } = a;
  const { duration: _db, now: _nb, burns: bb, separations: sb = [], ...restB } = b;
  if (!same(restA, restB)) return null;
  let burns = 0;
  while (burns < ba.length && burns < bb.length && same(ba[burns], bb[burns])) burns++;
  let j = 0;
  while (j < sa.length && j < sb.length && same(sa[j], sb[j])) j++;
  const t = Math.min(ba[burns]?.start ?? Infinity, bb[burns]?.start ?? Infinity, sa[j]?.time ?? Infinity, sb[j]?.time ?? Infinity);
  return { t, burns };
}

/** What of flight `r` (and of the coast drawn beside it) is also `next`'s flight, as a preview of `next`; null: nothing. */
export function validPart(r: ReplayView, ahead: AheadView | null, next: MissionPlan): { replay: ReplayView; ahead: AheadView | null } | null {
  const part = plansPart(r.plan, next);
  if (!part) return null;
  const cut = next.epoch + part.t;
  const x = r.samples;
  let n = 0;
  while (n * S < x.length && x[n * S] <= cut) n++;
  if (n === 0) return null;
  let samples = x.slice(0, n * S);
  const coastOf = ahead?.plan === r.plan ? ahead : null;
  const whole = n * S === x.length;
  if (!whole && coastOf?.coast && coastOf.k === part.burns && coastOf.coast[0] <= x[(n - 1) * S]) {
    // The deleted burn was the next to fire: the coast without it is the edited plan's flight up to its next burn.
    const c = coastOf.coast;
    const end = next.epoch + Math.min(next.duration, next.burns[part.burns]?.start ?? Infinity);
    let a = 0;
    while (a * S < c.length && c[a * S] <= x[(n - 1) * S]) a++;
    let b = a;
    while (b * S < c.length && c[b * S] <= end) b++;
    samples = new Float64Array((n + b - a) * S);
    samples.set(x.subarray(0, n * S));
    samples.set(c.subarray(a * S, b * S), n * S);
  }
  const res = r.result;
  const finalT = samples[samples.length - S];
  const burns = res.burns.filter((_, i) => i < part.burns && r.plan.burns[i].start < part.t);
  const dropped = res.burns.slice(burns.length).reduce((sum, b) => sum + b.deltaV, 0);
  return {
    replay: {
      ...r,
      kept: undefined,
      plan: next,
      // (A flight that ended before the plans part, in an impact, ends there still.)
      result: whole ? res : {
        ...res, ok: true, outcome: 'completed', reason: '', finalT, elapsed: finalT - next.epoch, burns, events: res.events.filter((e) => e.t <= cut),
        deltaV: res.deltaV - dropped, totalDeltaV: res.totalDeltaV - dropped,
      },
      evaluation: null,
      samples,
      preview: finalT - next.epoch,
      tracking: r.tracking && !whole ? { ...r.tracking, end: Infinity } : r.tracking,
    },
    // The coast from an earlier burn on has no later one in it.
    ahead: coastOf && coastOf.k < part.burns ? { ...coastOf, plan: next } : null,
  };
}

/** What the map draws of a flight: with what is kept past a first look. `from`: as Kept's. */
export function drawnOf(r: ReplayView): Kept {
  const { events, burns, finalT } = r.result;
  return r.kept ?? { samples: r.samples, events, burns, finalT, from: r.preview === null ? Infinity : r.plan.epoch + r.preview };
}

/**
 * The first look `r` at a long flight (its first hours), when the flight of an earlier edit, `shown`, is drawn further than that: `r`, and in
 * `kept` what was drawn there. Up to where the two plans part it is the new flight too; past that it is an edit old (drawn dimmed). The whole
 * flight replaces both. Null: nothing of `shown` goes on past `r`, or the new flight ends before `r` was cut, or it is of another start.
 */
export function joinShown(r: ReplayView, shown: ReplayView, ahead: AheadView | null): { replay: ReplayView; ahead: AheadView | null } | null {
  const part = plansPart(shown.plan, r.plan);
  if (!part || r.preview === null || r.result.outcome !== 'completed' || !r.samples.length) return null;
  const { samples: a, plan } = r, old = drawnOf(shown), b = old.samples;
  const end = a[a.length - S], last = plan.epoch + plan.duration;
  let from = b.length, to = b.length;
  while (from >= S && b[from - S] > end) from -= S;
  while (to > from && b[to - S] > last) to -= S;
  if (to === from) return null;
  const samples = new Float64Array(a.length + to - from);
  samples.set(a);
  samples.set(b.subarray(from, to), a.length);
  // A burn past the cut flies as planned.
  const burns: Kept['burns'][number][] = [];
  for (const [i, x] of plan.burns.entries()) {
    const flown = x.start + x.duration <= r.preview ? r.result.burns[i] : old.burns[i] && { ...old.burns[i], burnTime: x.duration };
    if (!flown) break;
    burns.push(flown);
  }
  const events = previewEvents(old.events.filter((e) => e.t <= last), -Infinity, r.result.events, end);
  // (What tracking has found out since `shown` was flown changes all of it.)
  const holds = r.tracking || shown.tracking ? end : Math.min(plan.epoch + part.t, old.from);
  const k = burnsIgnited(plan);
  // (Where the plans part later than `end`, the two are the same flight there.) What was drawn may have been put together from several itself.
  const seams = [...(r.tracking || shown.tracking || plan.epoch + part.t < end ? [end] : []), ...(shown.seams ?? []).filter((t) => t > end && t < last)];
  return {
    replay: { ...r, seams, kept: { samples, events, burns, finalT: Math.min(old.finalT, last), from: Math.max(end, holds) } },
    // (Without a coast there is still where the burns ahead begin.)
    ahead: ahead?.plan === shown.plan && ahead.k <= part.burns ? { ...ahead, plan } : k < plan.burns.length ? { plan, k, coast: null } : null,
  };
}
