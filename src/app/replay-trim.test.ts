import { describe, expect, it } from 'vitest';
import { REPLAY_SAMPLE_STRIDE as S } from './mission-layer';
import { plansPart, validPart } from './replay-trim';

const burn = (start: number) => ({ start, duration: 10, engine: 0 } as any);
const flight = (times: number[], mass = 1) => { const x = new Float64Array(times.length * S); times.forEach((t, k) => { x[k * S] = t; x[k * S + 7] = mass; }); return x; };
const timesOf = (x: Float64Array) => Array.from({ length: x.length / S }, (_, k) => x[k * S]);

const plan = (starts: number[], more: object = {}) => ({ epoch: 1000, duration: 2000, start: { kind: 'state' }, burns: starts.map(burn), ...more } as any);
const prev = plan([100, 500, 900]);
const view = (p: any, times = [1000, 1100, 1200, 1400, 1500, 1600, 2000, 3000]) => ({
  plan: p, samples: flight(times), evaluation: {}, preview: null, replayMs: 1, latencyMs: 1, tracking: null,
  result: { ok: false, outcome: 'impact', reason: 'hit', burns: p.burns.map(() => ({ burnTime: 10, deltaV: 5 })), events: [{ t: 1300 }, { t: 1700 }], deltaV: 15, totalDeltaV: 115, finalT: times[times.length - 1] },
} as any);

describe('plansPart', () => {
  it('is the first burn that differs', () => {
    expect(plansPart(prev, plan([100, 900]))).toEqual({ t: 500, burns: 1 });
    expect(plansPart(prev, plan([500, 900]))).toEqual({ t: 100, burns: 0 });
    expect(plansPart(prev, plan([100, 500]))).toEqual({ t: 900, burns: 2 });
    // The burns after the deleted one may move earlier.
    expect(plansPart(plan([100, 500]), plan([90]))).toEqual({ t: 90, burns: 0 });
    expect(plansPart(prev, plan([100, 500, 900]))).toEqual({ t: Infinity, burns: 3 });
  });
  it('is a separation that differs before it, and nothing with another start', () => {
    expect(plansPart({ ...prev, separations: [{ time: 50 }, { time: 300 }] }, plan([100, 900], { separations: [{ time: 50 }] }))).toEqual({ t: 300, burns: 1 });
    expect(plansPart(prev, plan([100, 500], { epoch: 2000 }))).toBeNull();
  });
});

describe('validPart (a burn deleted, #134)', () => {
  it('keeps the flight up to the deleted burn, as a preview of the edited plan', () => {
    const next = plan([100, 900]);
    const v = validPart(view(prev), null, next)!;
    expect(v.replay.plan).toBe(next);
    expect(timesOf(v.replay.samples)).toEqual([1000, 1100, 1200, 1400, 1500]);
    expect(v.replay.preview).toBe(500);
    expect(v.replay.evaluation).toBeNull();
    expect(v.replay.result).toMatchObject({ outcome: 'completed', events: [{ t: 1300 }], deltaV: 5, totalDeltaV: 105, finalT: 1500 });
    expect(v.replay.result.burns.length).toBe(1);
    expect(v.ahead).toBeNull();
  });

  it('goes on along the coast already flown without that burn, up to the next one', () => {
    const coast = flight([1080, 1150, 1700, 1950, 2900], 2);
    const at = (p: any) => ({ plan: p, k: 0, coast });
    const next = plan([500, 900]);
    // The plans part at 1100; the next burn is at 1500.
    expect(timesOf(validPart(view(prev), at(prev), next)!.replay.samples)).toEqual([1000, 1100, 1150]);
    // Not along the coast of some other plan.
    expect(timesOf(validPart(view(prev), at(plan([100])), next)!.replay.samples)).toEqual([1000, 1100]);
    const only = plan([100]);
    const v = validPart(view(only), at(only), plan([]))!;
    expect(timesOf(v.replay.samples)).toEqual([1000, 1100, 1150, 1700, 1950, 2900]);
    expect(v.replay.samples[3 * S + 7]).toBe(2);
    expect(v.replay.result.burns).toEqual([]);
  });

  it('keeps the coast of an earlier burn, which has no later one in it', () => {
    const coast = flight([1080, 1150]);
    const next = plan([100, 500]);
    expect(validPart(view(prev), { plan: prev, k: 0, coast }, next)!.ahead).toEqual({ plan: next, k: 0, coast });
  });

  it('keeps nothing of a flight with another start, and all of one that ended before the burn', () => {
    expect(validPart(view(plan([100], { epoch: 0 })), null, plan([]))).toBeNull();
    const v = validPart(view(prev, [1000, 1100, 1200]), null, plan([100, 500]))!;
    expect(v.replay.result.outcome).toBe('impact');
    expect(v.replay.samples.length).toBe(3 * S);
  });
});
