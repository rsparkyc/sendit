import { describe, expect, it } from 'vitest';
import { REPLAY_SAMPLE_STRIDE as S } from './mission-layer';
import { drawnOf, joinShown, plansPart, validPart } from './replay-trim';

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

describe('joinShown (the first look at a flight after an edit, #254, #321)', () => {
  const now = plan([110, 900]);
  const old = plan([100, 900]);
  const shown = view(old);
  const look = (more: object = {}, times = [1000, 1110, 1300, 1450], p = now) => {
    const v = view(p, times);
    return { ...v, evaluation: null, preview: 450, result: { ...v.result, ok: true, outcome: 'completed', deltaV: 7, burns: [{ burnTime: 9 }], events: [{ t: 1290 }], ...more } } as any;
  };

  it('keeps the line, the events and the burns that were drawn past its end, to be drawn only', () => {
    const r = look();
    const v = joinShown(r, shown, { plan: old, k: 0, coast: null })!;
    expect(timesOf(v.replay.kept!.samples)).toEqual([1000, 1110, 1300, 1450, 1500, 1600, 2000, 3000]);
    expect(v.replay.kept!.events.map((e) => e.t)).toEqual([1290, 1700]);
    expect(v.replay.kept!.finalT).toBe(3000);
    // The first burn as flown, the one past the cut as planned.
    expect(v.replay.kept!.burns.map((b) => b.burnTime)).toEqual([9, 10]);
    // All of it is of the edit before.
    expect(v.replay.kept!.from).toBe(1450);
    expect(v.ahead).toEqual({ plan: now, k: 0, coast: null });
    // Everything numbers are read from is the first look's own.
    expect({ ...v.replay, kept: undefined, seams: undefined }).toEqual({ ...r, kept: undefined, seams: undefined });
    expect(drawnOf(v.replay)).toBe(v.replay.kept);
    expect(drawnOf(r)).toMatchObject({ samples: r.samples, events: r.result.events, from: 1450 });
    expect(drawnOf(shown).from).toBe(Infinity);
  });

  it('is the new flight too up to where the plans part, unless tracking has found out more since', () => {
    const late = plan([100, 950]);
    expect(joinShown(look({}, undefined, late), shown, null)!.replay.kept!.from).toBe(1900);
    expect(joinShown(look({}, undefined, plan([100, 900], { duration: 1500 })), shown, null)!.replay.kept!.from).toBe(Infinity);
    expect(joinShown({ ...look({}, undefined, late), tracking: {} } as any, shown, null)!.replay.kept!.from).toBe(1450);
    // Shown was itself a preview (a drag's): what it had not flown was older still.
    expect(joinShown(look({}, undefined, late), { ...shown, preview: 600 }, null)!.replay.kept!.from).toBe(1600);
  });

  it('says where it goes over to another flight: at its end if the plans part before, and where the line drawn did already', () => {
    expect(joinShown(look(), shown, null)!.replay.seams).toEqual([1450]);
    // The same flight up to the second burn: nothing to see at the end of the first look.
    const late = plan([100, 950]);
    expect(joinShown(look({}, undefined, late), shown, null)!.replay.seams).toEqual([]);
    expect(joinShown(look({}, undefined, late), { ...shown, seams: [1200, 1500, 1600] }, null)!.replay.seams).toEqual([1500, 1600]);
    expect(joinShown({ ...look({}, undefined, late), tracking: {} } as any, shown, null)!.replay.seams).toEqual([1450]);
  });

  it('keeps on through several edits, and nothing of it once a burn is deleted', () => {
    const one = joinShown(look(), shown, null)!.replay;
    const next = plan([120, 900]);
    const two = joinShown(look({}, [1000, 1120, 1460], next), one, null)!.replay;
    expect(timesOf(two.kept!.samples)).toEqual([1000, 1120, 1460, 1500, 1600, 2000, 3000]);
    expect(two.kept!.from).toBe(1460);
    const v = validPart(two, null, plan([120]))!.replay;
    expect(v.kept).toBeUndefined();
    expect(timesOf(v.samples)).toEqual([1000, 1120, 1460]);
  });

  it('leaves out what is past the end of the plan, and a coast from after the edited burn', () => {
    const v = joinShown({ ...look(), plan: { ...now, duration: 700 } }, shown, { plan: old, k: 1, coast: flight([1900]) })!;
    expect(timesOf(v.replay.kept!.samples)).toEqual([1000, 1110, 1300, 1450, 1500, 1600]);
    expect(v.replay.kept!.events.map((e) => e.t)).toEqual([1290, 1700]);
    expect(v.ahead).toEqual({ plan: v.replay.plan, k: 0, coast: null });
  });

  it('is nothing for a flight that ends before its cut, one of another start, or one already drawn further', () => {
    expect(joinShown(look({ outcome: 'impact' }), shown, null)).toBeNull();
    expect(joinShown(look(), { ...shown, plan: plan([100, 900], { epoch: 0 }) }, null)).toBeNull();
    expect(joinShown(look({}, [1000, 3000]), shown, null)).toBeNull();
  });
});
