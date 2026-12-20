import { describe, expect, it } from 'vitest';
import { bandRuns, brightEnd, burnsFlown, cutSamples, drawnFlight, historyKey, LEG_REVS, legPoints, legRings, legsFrom, outerRails, positionAt, prefixKey, splitFlight, vertexAt } from './ahead';
import type { MissionPlan } from './mission-layer';
import type { ReplayView } from './store';

const burn = (start: number, duration: number) => ({ start, duration, engine: 0, frame: { kind: 'inertial' } });
const plan = (...burns: ReturnType<typeof burn>[]) => ({ epoch: 1000, duration: 10_000, burns, start: {}, separations: [] }) as unknown as MissionPlan;
const P = plan(burn(100, 10), burn(500, 20), burn(900, 1));
const S = 8;
/** n samples a second apart from t0, along x at 1 m/s times v, offset y. */
const fly = (n: number, t0 = 0, y = 0, z = 0) => {
  const out = new Float64Array(n * S);
  for (let i = 0; i < n; i++) out.set([t0 + i, t0 + i, y * i, z * i, 1, y, z, 0], i * S);
  return out;
};

describe('what is ahead of the time cursor (#203)', () => {
  it('a burn is history once its cutoff is behind the cursor; one around the cursor is still ahead', () => {
    expect([0, 1099, 1105, 1110, 1110.1, 1505, 1521, 5000].map((t) => burnsFlown(P, t))).toEqual([0, 0, 0, 0, 1, 1, 2, 3]);
    expect(burnsFlown(plan(), 5000)).toBe(0);
  });
  it('draws the planned flight when there is one, else the scored one', () => {
    const a = {} as ReplayView, b = {} as ReplayView;
    expect(drawnFlight({ replay: a, ahead: null })).toBe(a);
    expect(drawnFlight({ replay: a, ahead: { plan: P, missionId: '', k: 0, flight: b, coast: null } })).toBe(b);
    expect(drawnFlight({ replay: null, ahead: null })).toBeNull();
  });
  it('green to the cursor, purple to the ignition of the first burn ahead, blue from there', () => {
    const times = [1000, 1050, 1100, 1105, 1110, 1200, 1300];
    expect(splitFlight(times, 1060, 1100)).toEqual({ flown: 1, burn: 2 });
    // The cursor inside the burn: green stops at its ignition.
    expect(splitFlight(times, 1106, 1100)).toEqual({ flown: 2, burn: 2 });
    // No burn ahead: no blue.
    expect(splitFlight(times, 1200, Infinity)).toEqual({ flown: 5, burn: 6 });
    expect(splitFlight(times, 0, 1100)).toEqual({ flown: 0, burn: 2 });
    expect(vertexAt(times, 1104)).toBe(2);
  });
  it('legs run from each burn ahead to the next, to the end of the flight', () => {
    expect(legsFrom(P, 1, 11_000)).toEqual([{ burn: 1, t0: 1500, t1: 1900 }, { burn: 2, t0: 1900, t1: 11_000 }]);
    expect(legsFrom(P, 1, 1800)).toEqual([{ burn: 1, t0: 1500, t1: 1800 }]); // it crashed first
    expect(legsFrom(P, 3, 11_000)).toEqual([]);
    const leg = { burn: 2, t0: 1900, t1: 11_000 };
    expect(brightEnd(leg, 1901, 100)).toBe(1901 + LEG_REVS * 100);
    expect(brightEnd(leg, 1901, 1e6)).toBe(11_000);
    expect(brightEnd(leg, 1901, NaN)).toBe(11_000);
  });
  it('history keys ignore the burns ahead; preview keys keep the edited burn’s engine and frame', () => {
    const edited = plan(burn(100, 10), burn(490, 40), burn(900, 1));
    expect(historyKey(P, 'm', 1)).toBe(historyKey(edited, 'm', 1));
    expect(historyKey(P, 'm', 2)).not.toBe(historyKey(edited, 'm', 2));
    expect(prefixKey(P, 'm', 1)).toBe(prefixKey(edited, 'm', 1));
    expect(prefixKey(P, 'm', 1)).not.toBe(prefixKey({ ...edited, burns: edited.burns.map((b) => ({ ...b, engine: 1 })) } as MissionPlan, 'm', 1));
    expect(prefixKey(P, 'm', 7)).toBe('');
  });
});

describe('the error band’s sampling (#203)', () => {
  it('flies a bounded number of samples however many burns are ahead', () => {
    expect([1, 2, 3, 5, 10, 40].map(bandRuns)).toEqual([8, 16, 32, 32, 32, 32]);
    for (const legs of [1, 2, 4, 10, 40]) expect(legs * legPoints(legs)).toBeLessThanOrEqual(8800);
    for (const legs of [1, 2, 4, 10, 25]) expect(legs * legRings(legs, 300)).toBeLessThanOrEqual(600);
  });
  it('cuts a stretch out of a flight within a point budget, keeping its first part at full detail', () => {
    const x = fly(1001);
    const t = (a: Float64Array) => Array.from({ length: a.length / S }, (_, i) => a[i * S]);
    expect(t(cutSamples(x, 10, 14, 100, 8))).toEqual([10, 11, 12, 13, 14]);
    const thin = t(cutSamples(x, 0, 1000, 251, 8));
    expect([thin.length, thin[0], thin[1], thin[thin.length - 1]]).toEqual([201, 0, 5, 1000]);
    const cut = t(cutSamples(x, 0, 1000, 50, 2));
    expect([cut.length, cut[1], cut[49]]).toEqual([50, 2, 98]);
    expect(cutSamples(x, 2000, 3000, 50, 2).length).toBe(0);
  });
  it('interpolates positions between samples', () => {
    const p = [0, 0, 0];
    positionAt(fly(11, 0, 2), 3.5, p);
    expect(p.map((c) => Math.round(c * 1e9) / 1e9)).toEqual([3.5, 7, 0]);
  });
  it('draws the outermost flights of a leg', () => {
    // A ring of 8 around the path, and 24 well inside it.
    const ring = Array.from({ length: 8 }, (_, i) => fly(20, 0, Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)));
    const inner = Array.from({ length: 24 }, (_, i) => fly(20, 0, 0.3 * Math.cos(i), 0.3 * Math.sin(i)));
    const all = [...inner.slice(0, 12), ...ring, ...inner.slice(12)];
    expect(outerRails(all, fly(20))).toEqual([12, 13, 14, 15, 16, 17, 18, 19]);
    expect(outerRails(ring.slice(0, 5), fly(20))).toEqual([0, 1, 2, 3, 4]);
  });
});
