/**
 * The purple path while a burn fires (#216, cut.ts), flown in the Rust core: the orbit before the burn at ignition, what the
 * whole burn makes of it at cutoff, and steadily from one to the other; nothing of the burn's true error in it.
 */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from './core-test-module';
import { flyCut, shutDown, type Cut } from './cut';
import { flyEstimate, Tracker } from './estimate';
import { firingBurn } from './flight';
import { WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, MISSIONS } from './missions';
import { addNode } from './nodes';
import { osculating, planeBasis } from './orbit-elements';
import { BODIES, bodyIndex, sourcedEphemeris } from './physics';

const SANDBOX = MISSIONS.find((m) => m.id === 'sandbox')!;
const engine = await loadTestCore();

/** A small first burn, long done, and a big second one that fires (both with seeds), and a third still ahead. */
function flight(seed = '2222222222222222', third = true): MissionPlan {
  let p: MissionPlan = { ...initialPlan(SANDBOX, WORLD_FINGERPRINT), duration: 3 * 86400 };
  p = addNode(p, { t: 6000, dv: [200, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
  p = addNode(p, { t: 30_000, dv: [1500, 300, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
  if (third) p = addNode(p, { t: 90_000, dv: [-100, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
  return { ...p, now: p.burns[1].start, burns: p.burns.map((b, i) => (i === 0 ? { ...b, seed: '1111111111111111' } : i === 1 ? { ...b, seed } : b)) };
}

it('which burn is firing: from its ignition up to, not at, its cutoff', () => {
  const plan = flight();
  const b = plan.burns[1];
  const at = (now: number | null) => firingBurn({ plan, now });
  expect([null, b.start - 1, b.start, b.start + b.duration - 1, b.start + b.duration].map(at)).toEqual([null, null, 1, 1, null]);
  expect(shutDown(plan, 1, b.start)).toBeNull();
  const cut = shutDown({ ...plan, separations: [{ time: b.start - 10 }, { time: b.start + b.duration + 5 }] }, 1, b.start + 10)!;
  expect(cut.burns.map((x) => x.duration)).toEqual([plan.burns[0].duration, 10]);
  expect(cut.separations).toEqual([{ time: b.start - 10 }]);
  expect(shutDown(plan, 1, b.start + 1e6)!.burns[1].duration).toBe(b.duration);
});

describe.skipIf(!engine)('flown', () => {
  const eph = sourcedEphemeris((k) => { engine!.ensureChunk(k); return engine!.chunk(k)!; });
  const E = bodyIndex('earth');
  /** The orbit about Earth a flight is on at its first sample. */
  const orbit = (x: Float64Array) => {
    const s = new Float64Array(6);
    eph.bodyState(E, x[0], s);
    const o = osculating(BODIES[E].gm, [1, 2, 3, 4, 5, 6].map((c) => x[c] - s[c - 1]) as never, planeBasis([0, 0, 1]));
    return { rp: o.rp, ra: o.ra, inc: o.incDeg };
  };
  /** The run the replay worker makes at mission time `now`, and the cuts from it. */
  const fly = (plan: MissionPlan, now: number) => {
    for (let k = eph.chunkIndex(plan.epoch - 3600); k <= eph.chunkIndex(plan.epoch + plan.duration + 3600); k++) engine!.ensureChunk(k);
    const known = new Tracker(engine!).at(plan, 'sandbox', null, now);
    const e = flyEstimate(engine!, plan, 'sandbox', null, now, known, 12);
    const levels = e.tracking?.levels ?? [];
    return { e, levels, cut: (t: number, until: number | null = null, rails?: Parameters<typeof flyCut>[6]) => flyCut(engine!, plan, 1, t, levels, until, rails)! };
  };
  const at = (x: Float64Array, t: number) => { let i = 0; while (i + 8 < x.length && x[i + 8] <= t + 1e-6) i += 8; return x.subarray(i, i + 8); };

  it.each([['with a burn still ahead', true], ['with none', false]])('it is the old orbit at ignition, the whole burn\'s at cutoff, and changes steadily between (%s)', (_, third) => {
    const plan = flight(undefined, third);
    const b = plan.burns[1];
    const f = fly(plan, b.start);
    const before = engine!.coast(plan, 1, plan.epoch + plan.duration, 2200, 16)!;
    const start = f.cut(b.start), end = f.cut(b.start + b.duration);
    // At ignition: the coast without the burn, point for point.
    const same = at(before, start.coast[0]);
    expect(start.coast[0]).toBeCloseTo(plan.epoch + b.start, -2);
    expect([...start.coast.subarray(0, 8)]).toEqual([...same]);
    // At cutoff: on the flight as shown, there and hours later (before any next burn).
    for (const t of [plan.epoch + b.start + b.duration, plan.epoch + b.start + b.duration + 20_000]) {
      const p = at(end.coast, t);
      const s = f.e.flight.samples;
      let i = 0;
      while (s[i + 8] <= p[0]) i += 8;
      const u = (p[0] - s[i]) / (s[i + 8] - s[i]);
      const h = s[i + 8] - s[i], u2 = u * u, u3 = u2 * u;
      const q = [1, 2, 3].map((c) => (2 * u3 - 3 * u2 + 1) * s[i + c] + (u3 - 2 * u2 + u) * h * s[i + 3 + c] + (3 * u2 - 2 * u3) * s[i + 8 + c] + (u3 - u2) * h * s[i + 11 + c]);
      expect(Math.hypot(p[1] - q[0], p[2] - q[1], p[3] - q[2])).toBeLessThan(2000);
    }
    // Between: apogee only rises, no step more than a few times the average, and each cut starts where the craft is.
    const ra: number[] = [];
    for (let i = 0; i <= 40; i++) {
      const c = f.cut(b.start + (i / 40) * b.duration);
      expect(c.t).toBeCloseTo(b.start + (i / 40) * b.duration, 6);
      if (i) expect(c.coast[0]).toBeCloseTo(plan.epoch + c.t, 3);
      ra.push(orbit(c.coast).ra);
    }
    const steps = ra.slice(1).map((x, i) => x - ra[i]);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(Math.max(...steps)).toBeLessThan((4 * (ra[40] - ra[0])) / 40);
  });

  it('gives nothing away: with another seed for the firing burn it is the same line and band', () => {
    const now = (p: MissionPlan) => p.burns[1].start + 0.6 * p.burns[1].duration;
    const show = (p: MissionPlan): Cut => { const f = fly(p, now(p)); return f.cut(now(p), p.epoch + now(p) + 40_000); };
    const a = show(flight('2222222222222222')), b = show(flight('9999999999999999'));
    expect(a.band!.rails.length).toBe(8);
    expect([...a.coast]).toEqual([...b.coast]);
    expect(a.band!.rails.map((x) => [...x])).toEqual(b.band!.rails.map((x) => [...x]));
  });

  it('its band grows with the burn, up to the whole burn\'s; the outermost flights are chosen once', () => {
    const plan = flight();
    const b = plan.burns[1];
    const f = fly(plan, b.start);
    const width = (c: Cut) => {
      const o = c.band!.rails.map((x) => orbit(x).ra), m = orbit(c.band!.center!).ra;
      return Math.max(...o.map((x) => Math.abs(x - m)));
    };
    const rails = { of: null };
    const until = plan.epoch + b.start + b.duration + 40_000;
    const w = [0.05, 0.3, 0.6, 1].map((u) => width(f.cut(b.start + u * b.duration, until, rails)));
    for (let i = 1; i < w.length; i++) expect(w[i]).toBeGreaterThan(w[i - 1]);
    expect(rails.of).not.toBeNull();
    // With every flight flown again, the last is as wide.
    expect(width(f.cut(b.start + b.duration, until))).toBeCloseTo(w[3], -4);
  });
});
