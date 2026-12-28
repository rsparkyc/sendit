import { describe, expect, it } from 'vitest';
import { bandRuns, bestEstimate, brightEnd, closestDistance, cutSamples, drawnBySteps, drawnTurn, encountersAhead, spreadOf, thinSamples, historyKey, LEG_REVS, legPoints, legRings, legsFrom, outerRails, positionAt, positionSpread, prefixKey, splitFlight, vertexAt, flownOpacity, revolutionTimes, splitPath } from './ahead';
import type { MissionPlan, TrajectoryEvent } from './mission-layer';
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

describe('what is ahead of now (#203, #205)', () => {
  it('shows the player the best estimate, as the replay worker flew it (#206: test/tracking.test.ts)', () => {
    const a = {} as ReplayView;
    expect(bestEstimate({ replay: a })).toBe(a);
    expect(bestEstimate({ replay: null })).toBeNull();
  });
  it('green to now, purple to the ignition of the first burn ahead, blue from there', () => {
    const times = [1000, 1050, 1100, 1105, 1110, 1200, 1300];
    expect(splitFlight(times, 1060, 1100)).toEqual({ flown: 1, burn: 2 });
    // Now inside the burn: green stops at its ignition.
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
  it('thins a flight with more steps than it needs points, evenly in the turn of the pull, and keeps its ends and burns', () => {
    /** Circles of radius 1 with `per` samples a revolution. */
    const circles = (revs: number, per: number) => {
      const x = new Float64Array((revs * per + 1) * S);
      for (let i = 0; i <= revs * per; i++) { const a = (2 * Math.PI * i) / per; x.set([i, Math.cos(a), Math.sin(a), 0, -Math.sin(a), Math.cos(a), 0, 1], i * S); }
      return x;
    };
    const t = (a: Float64Array) => Array.from({ length: a.length / S }, (_, i) => a[i * S]);
    const low = circles(300, 140); // a month low over the Moon, at 2 samples a step
    expect(drawnTurn(low, 50_000)).toBe(0);
    expect(thinSamples(low, 0)).toBe(low);
    const turn = drawnTurn(low, 15_000), thin = t(thinSamples(low, turn, [1001.5, 1003.2]));
    expect(turn).toBeCloseTo((300 * 2 * Math.PI) / 15_000, 3);
    expect(thin.length).toBeGreaterThan(10_000);
    expect(thin.length).toBeLessThan(15_100);
    expect([thin[0], thin.at(-1)]).toEqual([0, 300 * 140]);
    for (const e of [1001, 1002, 1003, 1004]) expect(thin).toContain(e);
    // Never coarser than 0.2 rad: a flight with few steps a revolution (low over the Earth) keeps them all.
    const earth = circles(1500, 32);
    expect(drawnTurn(earth, 1000)).toBe(0.2);
    expect(thinSamples(earth, 0.19).length).toBe(earth.length);
    // One point a step is enough low over the Moon, and not around the Earth, nor when much of the flight is there.
    expect([drawnBySteps(low, 2), drawnBySteps(circles(300, 70), 1), drawnBySteps(earth, 2), drawnBySteps(new Float64Array(0), 2)]).toEqual([true, true, false, false]);
    const both = new Float64Array(low.length + 40 * 32 * S);
    both.set(low);
    both.set(earth.subarray(0, 40 * 32 * S), low.length);
    expect(drawnBySteps(both, 2)).toBe(false);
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

describe('how far off a closest approach can be (#206)', () => {
  const ev = (body: string, t: number, distance = 1e7, kind = 'periapsis') => ({ body, t, distance, altitude: distance - 6e6, kind }) as TrajectoryEvent;
  it('follows the encounters ahead, not orbits, the past or far bodies', () => {
    const es = [ev('moon', 50), ev('moon', 5000), ev('sun', 6000), ev('jupiter', 6000, 5e11), ev('mars', 9000, 1e7, 'atmosphere-entry'), ev('mars', 9100, 6e6, 'impact'), ...[1, 2, 3, 4].map((i) => ev('earth', 1000 * i))];
    expect(encountersAhead(es, 100, 20_000)).toEqual([{ body: 'moon', t: 5000, altitude: 4e6, a: 100, b: 20_000 }, { body: 'mars', t: 9000, altitude: 4e6, a: 100, b: 20_000 }]);
  });
  it('finds the closest distance between samples', () => {
    const x = new Float64Array(14); // a straight pass at 3 past the body, sampled only at its ends
    x.set([0, -100, 3, 0, 20, 0, 0], 0);
    x.set([10, 100, 3, 0, 20, 0, 0], 7);
    expect(closestDistance(x, 5)).toBeCloseTo(3, 6);
    // Two passes, at 3 and at 1: the one near the time asked for. Leaving for good, or hitting at the end.
    const two = new Float64Array(28);
    two.set([0, -100, 3, 0, 20, 0, 0], 0);
    two.set([10, 100, 3, 0, 20, 0, 0], 7);
    two.set([20, 100, 1, 0, -20, 0, 0], 14);
    two.set([30, -100, 1, 0, -20, 0, 0], 21);
    expect([closestDistance(two, 4), closestDistance(two, 26)].map((v) => +v.toFixed(6))).toEqual([3, 1]);
    expect(closestDistance(two.subarray(7, 14), 10)).toBeCloseTo(Math.hypot(100, 3), 9);
    expect(closestDistance(two.subarray(0, 7), 0)).toBeCloseTo(Math.hypot(100, 3), 9);
  });
  it('gives an event the odds of its own encounter', () => {
    const s = { coast: null, encounters: [{ body: 'moon', t: 5000, within: 2e6, hit: 0.1 }] };
    expect(spreadOf(s, ev('moon', 5600, 8e6))).toEqual({ within: 2e6, hit: 0.1 });
    expect(spreadOf(s, ev('moon', 5000, 1e7, 'apoapsis'))).toBeNull();
    expect(spreadOf(s, ev('mars', 5000))).toBeNull();
    expect(spreadOf(null, ev('moon', 5000))).toBeNull();
  });
  it('says how far from the estimate the craft can be at a time', () => {
    const coast = { burn: -1, t0: 0, t1: 10, center: fly(11), rails: [fly(11, 0, 3, 4), fly(11, 0, -1)], box: false };
    // Two flights 10 m and 2 m off at their 3.46-sigma bounds: 2 sigma of the two together.
    expect(positionSpread({ coast, encounters: [] }, 2)).toBeCloseTo((2 / Math.sqrt(12)) * Math.sqrt((100 + 4) / 2), 6);
    expect(positionSpread({ coast: { ...coast, share: 0.5 }, encounters: [] }, 2)).toBeCloseTo((1 / Math.sqrt(12)) * Math.sqrt((100 + 4) / 2), 6);
    expect(positionSpread({ coast, encounters: [] }, 11)).toBeNull();
    expect(positionSpread({ coast: null, encounters: [] }, 2)).toBeNull();
  });
});

describe('the flown path stays readable (#218)', () => {
  it('green all the way to now, bright around the cursor, wherever that is', () => {
    // The cursor ahead of now: bright for the last revolution flown, dimmer before it.
    expect(splitPath(600, 1000, [500, 900])).toEqual({ flownBefore: [0, 500], flown: [500, 600], flownAfter: [600, 600], coast: [600, 900], coastFaint: [900, 999] });
    // Well before now: dimmer on both sides, and nothing ahead is bright.
    expect(splitPath(600, 1000, [100, 300])).toEqual({ flownBefore: [0, 100], flown: [100, 300], flownAfter: [300, 600], coast: [600, 600], coastFaint: [600, 999] });
    // Everything bright; and a limited span, never ending before now.
    expect(splitPath(600, 1000)).toEqual({ flownBefore: [0, 0], flown: [0, 600], flownAfter: [600, 600], coast: [600, 999], coastFaint: [999, 999] });
    expect(splitPath(600, 1000, [500, 900], 300)).toEqual({ flownBefore: [0, 500], flown: [500, 600], flownAfter: [600, 600], coast: [600, 600], coastFaint: [600, 600] });
    expect(splitPath(600, 1000, [500, 900], 700, true).coastFaint).toEqual([700, 999]);
  });
  it('the parts always join from start to end', () => {
    for (const now of [0, 1, 40, 99]) for (const a of [0, 30, 99]) for (const b of [0, 30, 99]) if (b >= a) {
      const x = splitPath(now, 100, [a, b]);
      const parts = [x.flownBefore, x.flown, x.flownAfter, x.coast, x.coastFaint];
      expect(parts[0][0]).toBe(0);
      expect(parts[4][1]).toBe(99);
      parts.forEach((p, i) => { expect(p[1]).toBeGreaterThanOrEqual(p[0]); if (i) expect(p[0]).toBe(parts[i - 1][1]); });
      expect(x.flownAfter[1]).toBe(now);
    }
  });
  it('is dimmer the more revolutions there are, never a mere trace', () => {
    expect(flownOpacity(1)).toBe(0.55);
    expect(flownOpacity(30)).toBeLessThan(flownOpacity(10));
    expect(flownOpacity(500)).toBeCloseTo(0.28);
    const e = (kind: string, body: string, t: number) => ({ kind, body, t });
    expect(revolutionTimes([e('periapsis', 'moon', 1), e('periapsis', 'earth', 2), e('apoapsis', 'earth', 3), e('periapsis', 'earth', 4)])).toEqual([2, 4]);
    expect(revolutionTimes([])).toEqual([]);
  });
});
