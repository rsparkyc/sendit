/** Reading a flight between its samples: how near the path, and never across a burn, a dropped stage or the join of two flights. */
import { describe, expect, it } from 'vitest';
import { decodePlan } from './mission-layer';
import { DRAWN_SAMPLING } from './core-engine';
import { loadTestCore } from './core-test-module';
import { stateAt, trajectoryFrom, type Trajectory } from './trajectory';
import OWNER from '../fixtures/jupiter-by-flybys.json';

const MU = 3.986004418e14, R = 6.7e6, W = Math.sqrt(MU / R ** 3);
/** A circular orbit, far from the origin as a barycentric one is. */
const orbit = (t: number, r = R): number[] => {
  const w = Math.sqrt(MU / r ** 3), a = w * t;
  return [1.5e11 + r * Math.cos(a), r * Math.sin(a), 0, -r * w * Math.sin(a), r * w * Math.cos(a), 0];
};
const drop = (x: Float64Array): Float64Array => x.filter((_, i) => i % 8 !== 7);
const read = (x: Float64Array, seams?: readonly number[]): Trajectory => trajectoryFrom(drop(x), x, seams);
const flight = (times: readonly number[], state: (t: number) => number[], mass: (t: number) => number = () => 1000): Float64Array =>
  Float64Array.from(times.flatMap((t) => [t, ...state(t), mass(t)]));
const st = new Float64Array(6);
/** The farthest from the truth over [a, b]: position, m, and velocity, m/s. */
const off = (tr: Trajectory, truth: (t: number) => number[], a: number, b: number): [number, number] => {
  let p = 0, v = 0;
  for (let k = 0; k <= 400; k++) {
    const t = a + ((b - a) * k) / 400, x = truth(t);
    expect(stateAt(tr, t, st)).toBe(true);
    p = Math.max(p, Math.hypot(st[0] - x[0], st[1] - x[1], st[2] - x[2]));
    v = Math.max(v, Math.hypot(st[3] - x[3], st[4] - x[4], st[5] - x[5]));
  }
  return [p, v];
};

describe('between two samples of a coast', () => {
  // As sparse as the samples of years in a low orbit get: 0.24 rad.
  const h = 0.24 / W, times = Array.from({ length: 41 }, (_, i) => i * h);
  it('goes by the ones around them too: a hundred times nearer than the cubic', () => {
    const x = flight(times, orbit);
    const [p, v] = off(read(x), orbit, 2 * h, 38 * h);
    expect(p).toBeLessThan(0.05);
    expect(v).toBeLessThan(0.001);
    const [p2, v2] = off(trajectoryFrom(drop(x)), orbit, 2 * h, 38 * h);
    expect(p2).toBeGreaterThan(40);
    expect(v2).toBeGreaterThan(0.5);
    // (At the flight's ends there is one on one side only.)
    expect(off(read(x), orbit, 0, 40 * h)[0]).toBeLessThan(5);
  });
  it('leaves out a neighbor far nearer than the stretch is long, which would amplify rounding', () => {
    const x = flight([...times.slice(0, 20), 19 * h + 1e-4, ...times.slice(20)], orbit);
    expect(off(read(x), orbit, 0, 40 * h)[0]).toBeLessThan(60);
  });
  it('passes through the samples', () => {
    const tr = read(flight(times, orbit));
    for (const t of times) {
      stateAt(tr, t, st);
      expect(Array.from(st)).toEqual(orbit(t));
    }
    expect(stateAt(tr, -1, st) || stateAt(tr, 41 * h, st)).toBe(false);
  });
});

describe('the ends of a coast', () => {
  const h = 0.1 / W, times = Array.from({ length: 41 }, (_, i) => i * h);
  // From sample 20 on in another orbit, as far away as a burn or another edit would never be.
  const parted = (t: number): number[] => (t > 20 * h ? orbit(t, 3 * R) : orbit(t));
  it('nothing past a burn, a jump or a join has a say before it', () => {
    const cubic = off(trajectoryFrom(drop(flight(times, orbit))), orbit, 19 * h, 20 * h);
    for (const [name, tr] of [
      ['a burn', read(flight(times, parted, (t) => 1000 - Math.max(0, t - 20 * h)))],
      ['a jump', read(flight(times, parted))],
      ['a join', read(flight(times, (t) => (t > 20 * h ? orbit(t, 1.0001 * R) : orbit(t))), [20 * h])],
      ['one of several', read(flight(times, (t) => orbit(t, t > 25 * h ? 1.0002 * R : t > 20 * h ? 1.0001 * R : R)), [20 * h, 25 * h])],
    ] as const) {
      expect(off(tr, orbit, 17 * h, 20 * h)[0], name).toBeLessThan(1.01 * cubic[0]);
    }
  });
});

const engine = await loadTestCore();
describe.skipIf(!engine)('a flight as it is sent to the page', () => {
  const { epoch, burns, ...rest } = decodePlan(OWNER.plan);
  const plan = { ...rest, epoch, burns };
  const S = 8;
  /** The farthest the flight as drawn is from the integrator's own path in [a, b], m and m/s. */
  const far = (x: Float64Array, dense: Float64Array, a: number, b: number): [number, number] => {
    const tr = read(x);
    let p = 0, v = 0;
    for (let o = 0; o < dense.length; o += S) {
      if (dense[o] < a || dense[o] > b || !stateAt(tr, dense[o], st)) continue;
      p = Math.max(p, Math.hypot(st[0] - dense[o + 1], st[1] - dense[o + 2], st[2] - dense[o + 3]));
      v = Math.max(v, Math.hypot(st[3] - dense[o + 4], st[4] - dense[o + 5], st[5] - dense[o + 6]));
    }
    return [p, v];
  };
  it('to Jupiter by Venus and the Earth: within 100 m all the way, 2 m in the low orbit, by under 4,500 points', () => {
    const dense = engine!.replayFull(plan, 'sandbox', null, 12), x = engine!.replayFull(plan, 'sandbox', null, DRAWN_SAMPLING);
    expect(x.result.digest).toBe(dense.result.digest);
    const first = epoch + burns[0].start, end = dense.result.finalT;
    const all = far(x.samples, dense.samples, epoch, end), low = far(x.samples, dense.samples, epoch, first);
    const revolution = (2 * Math.PI) / 0.06;
    let n = 0;
    for (let o = 0; o < x.samples.length; o += S) if (x.samples[o] > epoch + 3000 && x.samples[o] <= epoch + 3000 + 5317) n++;
    console.log(`To Jupiter: ${x.samples.length / S} points, ${n} in a revolution; ${all[0].toFixed(1)} m off at most, ${low[0].toFixed(2)} m and ${low[1].toFixed(3)} m/s in the low orbit`);
    expect(all[0]).toBeLessThan(100);
    expect(low[0]).toBeLessThan(2);
    expect(low[1]).toBeLessThan(0.1);
    expect(x.samples.length / S).toBeLessThan(4500);
    expect(n).toBeGreaterThan(0.9 * revolution);
  }, 120_000);
  it('two months in a low orbit: the speed to 5 cm/s and the place to 5 m, however few points a revolution gets', () => {
    const low = { ...plan, burns: [], duration: 60 * 86400 };
    delete (low as { separations?: unknown }).separations;
    const dense = engine!.replayFull(low, 'sandbox', null, 4), x = engine!.replayFull(low, 'sandbox', null, DRAWN_SAMPLING);
    const [p, v] = far(x.samples, dense.samples, epoch, dense.result.finalT);
    console.log(`Low orbit, 60 days: ${x.samples.length / S} points, ${p.toFixed(2)} m and ${v.toFixed(4)} m/s off at most`);
    expect(p).toBeLessThan(5);
    expect(v).toBeLessThan(0.05);
  }, 120_000);
});
