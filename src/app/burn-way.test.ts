/** What a burn slides along while its time is dragged (burn-way.ts): the flight up to it, then the coast without it. */
import { describe, expect, it } from 'vitest';
import { cutSamples } from './ahead';
import { BurnWay, burnTimeWithin, partDue, sameBefore } from './burn-way';
import { loadTestCore } from './core-test-module';
import { makePlan, planErrors, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, MISSIONS } from './missions';
import { addNode, updateNode, type Vec3 } from './nodes';
import { sourcedEphemeris } from './physics';
import { stateAt, type Trajectory } from './trajectory';

const S = 8;
const engine = await loadTestCore();
/** A sample a second from `t0`, along x at 1 m/s, `y` off to the side. */
const line = (t0: number, n: number, y = 0) => {
  const x = new Float64Array(n * S);
  for (let i = 0; i < n; i++) x.set([t0 + i, t0 + i, y, 0, 1, 0, 0, 5], i * S);
  return x;
};
const times = (tr: Trajectory) => Array.from({ length: tr.n }, (_, i) => tr.data[7 * i]);
const craft = { wetMass: 30000, dryMass: 12000, engines: [{ thrust: 200e3, isp: 450 }] };
const about = (center: string, r: number, v: number, burns: [number, Vec3][], duration = 86400): MissionPlan => burns.reduce(
  (p, [t, dv]) => addNode(p, { t, dv, frame: { kind: 'orbital', body: center }, engine: 0 }).plan,
  makePlan({ data: '01234567', epoch: 1000, duration, rtol: 1e-10, start: { kind: 'state', center, state: [r, 0, 0, 0, v, 0] }, spacecraft: craft, burns: [] }),
);

describe('the way', () => {
  const plan = { epoch: 0, duration: 1000, burns: [{ start: 100, duration: 20 }] } as unknown as MissionPlan;
  const flight = line(0, 200); // the flight with the burn goes on past it

  it('ends at the ignition while the coast is not known: nothing of the flight with the burn is on it', () => {
    const w = new BurnWay(plan, 0, flight, null);
    expect([w.count, w.end, w.ignition, w.coasts]).toEqual([101, 100, 100, false]);
  });
  it('goes over to the coast where that starts, just before the ignition, with every time once', () => {
    const w = new BurnWay(plan, 0, flight, line(97, 50, 3));
    const { line: l, before, after } = w.part(100, 1000);
    expect(times(l)).toEqual(Array.from({ length: 147 }, (_, i) => i));
    expect([l.data[7 * 96 + 2], l.data[7 * 97 + 2], l.data[7 * 146 + 2]]).toEqual([0, 3, 3]);
    expect([before, after, w.end]).toEqual([false, false, 146]);
  });
  it('gets longer by a coast from a later ignition, and stays as it is up to its old end', () => {
    const w = new BurnWay(plan, 0, flight, line(97, 50, 3)), was = [...w.part(120, 1000).line.data];
    expect(w.extend(line(130, 100, 4))).toBe(true);
    const now = w.part(120, 1000).line;
    expect([...now.data.subarray(0, was.length)]).toEqual(was);
    expect(times(now)).toEqual(Array.from({ length: 230 }, (_, i) => i));
    // Nothing new, and one that would leave a gap.
    expect([w.extend(line(140, 20)), w.extend(line(300, 20)), w.end]).toEqual([false, false, 229]);
  });
  it('takes the first coast that comes', () => {
    const w = new BurnWay(plan, 0, flight, null);
    expect(w.extend(line(97, 50, 3))).toBe(true);
    expect([w.coasts, w.end]).toEqual([true, 146]);
  });
  it('is put on the map a stretch at a time, and says when the next one is due', () => {
    const w = new BurnWay(plan, 0, flight, line(97, 5000, 3));
    const p = w.part(100, 40), ts = times(p.line);
    expect([ts[0], ts[ts.length - 1], p.before, p.after]).toEqual([61, 140, true, true]);
    expect([100, 65, 137].map((t) => partDue(ts, p.before, p.after, t))).toEqual([false, true, true]);
    expect(partDue(ts, false, false, 137)).toBe(false);
  });
});

describe('where a burn may go', () => {
  const plan = about('earth', 7e6, 7546, [[5000, [50, 0, 0]], [20_000, [2000, 0, 0]], [40_000, [100, 0, 0]]]);
  it('between the burns next to it, touching neither: the plan stays one that can be flown', () => {
    for (const t of [0, 6000, 20_000.3, 39_000, 80_000]) {
      const at = burnTimeWithin(plan, 1, t, 0)!, r = updateNode(plan, 1, { t: at });
      expect(r.index).toBe(1);
      expect([...planErrors(r.plan).burns]).toEqual([]);
      if (t === 20_000.3 || t === 39_000) expect(at).toBe(t);
    }
    const [a, b, c] = plan.burns;
    expect(burnTimeWithin(plan, 1, 0, 0)! - b.duration / 2 - a.start - a.duration).toBeLessThan(0.11);
    expect(c.start - burnTimeWithin(plan, 1, 80_000, 0)! - b.duration / 2).toBeLessThan(0.11);
  });
  it('not before now, and nowhere without room', () => {
    expect(burnTimeWithin(plan, 1, 0, 15_000)! - plan.burns[1].duration / 2).toBeGreaterThan(15_000);
    expect(burnTimeWithin(plan, 1, 20_000, 39_900)).toBeNull();
    expect(burnTimeWithin(plan, 2, 1e6, 0)).toBe(1e6);
  });
  it('is on the way of another plan only when all before it is the same', () => {
    expect(sameBefore(plan, updateNode(plan, 1, { t: 30_000 }).plan, 1)).toBe(true);
    expect(sameBefore(plan, updateNode(plan, 2, { t: 30_000 }).plan, 1)).toBe(true);
    expect(sameBefore(plan, updateNode(plan, 0, { t: 5100 }).plan, 1)).toBe(false);
    expect(sameBefore(plan, { ...plan, epoch: 0 }, 1)).toBe(false);
    expect(sameBefore(plan, { ...plan, burns: plan.burns.slice(0, 1) }, 1)).toBe(false);
  });
});

// About a body other than Earth too: nothing in it knows which one it goes around.
describe.skipIf(!engine)('flown in the core', () => {
  const sandbox = { ...initialPlan(MISSIONS.find((m) => m.id === 'sandbox')!, WORLD_FINGERPRINT), duration: 86400 };
  const eph = sourcedEphemeris((k) => { engine!.ensureChunk(k); return engine!.chunk(k)!; });
  it.each([['earth', 6.6e6, 7770], ['mars', 3.8e6, 3357]] as const)('the way of the second burn about %s is the flight without it and the one after', (center, r, v) => {
    const plan = { ...about(center, r, v, [[6000, [100, 0, 0]], [30_000, [800, 100, 0]], [60_000, [-50, 0, 0]]]), epoch: sandbox.epoch, data: sandbox.data };
    for (let k = eph.chunkIndex(plan.epoch - 3600); k <= eph.chunkIndex(plan.epoch + plan.duration + 3600); k++) engine!.ensureChunk(k);
    const without = engine!.replayFull({ ...plan, burns: plan.burns.slice(0, 1) }, '-', null, { turn: 0.03, cap: 15_000 }).samples;
    const flight = engine!.replayFull(plan, '-', null, { turn: 0.03, cap: 15_000 }).samples;
    const coast = cutSamples(engine!.coast(plan, 1, plan.epoch + plan.duration, 2200, 16)!, -Infinity, Infinity, 4400, 8);
    const w = new BurnWay(plan, 1, flight, coast);
    expect(w.ignition).toBe(plan.epoch + plan.burns[1].start);
    const way = w.part(w.ignition, 1e6).line, out = new Float64Array(6), was = new Float64Array(6);
    const of = (x: Float64Array): Trajectory => { const n = x.length / S, data = new Float64Array(7 * n); for (let i = 0; i < n; i++) data.set(x.subarray(S * i, S * i + 7), 7 * i); return { data, n }; };
    const alone = of(without), blue = of(flight);
    const off = (tr: Trajectory, t: number) => { stateAt(way, t, out); stateAt(tr, t, was); return Math.hypot(out[0] - was[0], out[1] - was[1], out[2] - was[2]); };
    const t0 = w.ignition;
    // Through the first burn, across the join, and a long way on, well past where the third one is.
    for (const t of [t0 - 24_000, t0 - 100, t0 - 1, t0, t0 + 1, t0 + 100, t0 + 5000, t0 + 50_000]) expect(off(alone, t), `at ${t - t0} s`).toBeLessThan(3000);
    expect(off(blue, t0 + 5000)).toBeGreaterThan(1e5);
    // No jump at the ignition: a second's flight apart, a second's way apart.
    stateAt(way, t0 - 0.5, was);
    stateAt(way, t0 + 0.5, out);
    const mid = [0, 1, 2].map((k) => (was[3 + k] + out[3 + k]) / 2);
    expect(Math.hypot(...[0, 1, 2].map((k) => out[k] - was[k] - mid[k]))).toBeLessThan(5);
  });
});
