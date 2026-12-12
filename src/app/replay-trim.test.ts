import { describe, expect, it } from 'vitest';
import { REPLAY_SAMPLE_STRIDE as S } from './mission-layer';
import { removedBurn, trimReplay } from './replay-trim';

const burn = (start: number) => ({ start, duration: 10, engine: 0 } as any);

describe('replay-trim (a node deleted)', () => {
  const b0 = burn(100), b1 = burn(500), b2 = burn(900);
  const prev = { epoch: 1000, burns: [b0, b1, b2] } as any;

  it('finds the dropped burn', () => {
    expect(removedBurn(prev, { epoch: 1000, burns: [b0, burn(900)] } as any)).toBe(1);
    expect(removedBurn(prev, { epoch: 1000, burns: [burn(500), burn(900)] } as any)).toBe(0);
    expect(removedBurn(prev, { epoch: 1000, burns: [b0, b1] } as any)).toBe(2);
    expect(removedBurn(prev, { epoch: 1000, burns: [b0, b1, b2] } as any)).toBeNull();
    expect(removedBurn(prev, { epoch: 2000, burns: [] } as any)).toBeNull();
  });

  it('keeps only the flight before the dropped burn, as a preview of the new plan', () => {
    const times = [1000, 1200, 1400, 1500, 1600, 2000];
    const samples = new Float64Array(times.length * S);
    times.forEach((t, k) => { samples[k * S] = t; });
    const events = [{ t: 1300 }, { t: 1700 }];
    const r = { plan: prev, result: { burns: ['a', 'b', 'c'], events }, evaluation: {}, samples, replayMs: 1, latencyMs: 1, preview: null } as any;
    const next = { epoch: 1000, burns: [b0, burn(900)] } as any;
    const t = trimReplay(r, prev, next, 1)!;
    expect(t.plan).toBe(next);
    expect(t.preview).toBe(500);
    expect(t.evaluation).toBeNull();
    expect(Array.from({ length: t.samples.length / S }, (_, k) => t.samples[k * S])).toEqual([1000, 1200, 1400]);
    expect(t.result.burns).toEqual(['a']);
    expect(t.result.events).toEqual([{ t: 1300 }]);
    // A replay of some other plan, or nothing before the burn: nothing is kept.
    expect(trimReplay({ ...r, plan: next }, prev, next, 1)).toBeNull();
    expect(trimReplay(r, { ...prev, burns: [burn(-10)] }, next, 0)).toBeNull();
  });
});
