/**
 * Tracking (issue #206): the estimate a player is shown after a burn, against the true flight, over many seeds. The truth
 * must lie in the band as often as a band of that width says, the band must narrow and the estimate arrive at the truth,
 * and nothing may be shown that tracking has not found out. Flown as the replay worker flies it (src/app/estimate.ts).
 * Seeds are fixed: no randomness, no wall clock. Flies in the Rust core: skipped without a module (core-test-module.ts).
 */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { positionAt } from '../src/app/ahead';
import { Tracker, flyEstimate } from '../src/app/estimate';
import { PHYSICS_MODEL, WORLD_FINGERPRINT, makePlan, type MissionPlan } from '../src/app/mission-layer';
import { KNOWN, KNOWN_LEVEL, TRACKING, allKnown, allKnownAt, bumped, levelTimes, levelsAt, openShare, planningLevels, trackingTau } from '../src/app/tracking';
import type { ReplayView } from '../src/app/store';

const HOUR = 3600;
const AU = 1.496e11;
const engine = await loadTestCore();

describe('the tracking rule', () => {
  it('is fast near Earth and slow far out, smoothly', () => {
    const sigmaAfter = (d: number, t: number) => Math.exp(-t / trackingTau(d) / 2);
    const known = (d: number) => 2 * Math.log(100) * trackingTau(d); // 1 % of sigma left
    expect(known(6.8e6)).toBeLessThan(HOUR); // low orbit: what launch providers promise
    expect(known(4.2e7)).toBeGreaterThan(HOUR); // geostationary height
    expect(known(4.2e7)).toBeLessThan(2 * HOUR);
    expect(known(3.84e8)).toBeGreaterThan(3 * HOUR); // the Moon: hours
    expect(known(3.84e8)).toBeLessThan(6 * HOUR);
    expect(known(AU)).toBeGreaterThan(2 * 24 * HOUR); // deep space: days
    expect(known(AU)).toBeLessThan(6 * 24 * HOUR);
    expect(sigmaAfter(AU, 6 * HOUR)).toBeGreaterThan(0.5); // a first look, within hours
    for (let d = 1e6; d < 1e13; d *= 1.1) expect(trackingTau(d * 1.1) / trackingTau(d)).toBeLessThan(1.05);
  });
  it('turns a path into the times of its levels, and those into levels at any time', () => {
    // An hour's samples for ten days at a constant distance.
    const n = 2401, rel = new Float64Array(7 * n);
    for (let i = 0; i < n; i++) rel.set([5000 + 360 * i, 4e7, 0, 0, 0, 0, 0], 7 * i);
    const [a, b] = levelTimes(rel, 5000, [5000 + 1000, 5000 + 50_000]);
    const per = -Math.log(TRACKING.step) * trackingTau(4e7);
    expect(a).toHaveLength(KNOWN_LEVEL);
    const light = 4e7 / 299_792_458; // nothing is known before the first signal after cutoff is here
    expect(a[0]).toBeCloseTo(1000 + light + per, 3);
    expect(b[9]).toBeCloseTo(50_000 + light + 10 * per, 3);
    const t = { times: [a, b], end: 1e9 };
    expect(levelsAt(t, 999)).toEqual([0, 0]);
    expect(levelsAt(t, 1000 + 3.5 * per)).toEqual([3, 0]);
    expect(levelsAt(t, a[KNOWN_LEVEL - 1])[0]).toBe(KNOWN);
    expect(levelsAt({ ...t, end: 2000 }, 2000)).toEqual([KNOWN, KNOWN]); // over: all known
    expect(allKnownAt(t.times)).toBe(b[KNOWN_LEVEL - 1]);
    expect([openShare(0), openShare(KNOWN)]).toEqual([1, 0]);
    expect(allKnownAt([a, b.slice(0, 5)])).toBeNull();
    expect(openShare(KNOWN_LEVEL)).toBeLessThanOrEqual(0.01);
    expect(bumped([KNOWN, 3, KNOWN_LEVEL - 1])).toEqual([KNOWN, 11, KNOWN]);
  });
  it('plans with a burn the shown flight does not have yet as just cut off, never with its actual error', () => {
    const p = { burns: [{ seed: 'a' }, { seed: 'b' }, {}] } as unknown as MissionPlan;
    const shown = (plan: MissionPlan, levels: number[] | null) => ({ plan, tracking: levels && { levels } }) as unknown as ReplayView;
    expect(planningLevels(p, shown(p, [KNOWN, 7]))).toEqual([KNOWN, 7]);
    expect(planningLevels(p, shown(p, null))).toBeNull();
    expect(planningLevels(p, shown({ ...p }, null))).toBeNull(); // the same flight in another object (flightRecord)
    const before = { burns: [{ seed: 'a' }, {}, {}] } as unknown as MissionPlan;
    expect(planningLevels(p, shown(before, [12]))).toEqual([12, 0]);
    expect(planningLevels(p, shown(before, null))).toEqual([KNOWN, 0]);
    expect(planningLevels(p, shown({ burns: [{ seed: 'a' }, { seed: 'old' }, {}] } as unknown as MissionPlan, null))).toEqual([KNOWN, 0]);
    expect(planningLevels(p, null)).toEqual([0, 0]);
  });
});

const seed = (i: number) => (BigInt(i + 1) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn).toString(16).padStart(16, '0');
const at = (x: Float64Array, t: number) => { const p = [0, 0, 0]; positionAt(x, t, p); return p; };
const minus = (a: number[], b: number[]) => a.map((v, i) => v - b[i]);

/** A 100 m/s burn in a low orbit, flown with seed i, on a flight of a day. */
const START = 852_076_800, CUT = 3000 + 290;
const raise = (i: number, dir: [number, number, number] = [1, 0, 0], duration = 290, start = 3000, v = 7668): MissionPlan => {
  const p = makePlan({
    data: WORLD_FINGERPRINT, epoch: START, duration: 86_400, rtol: 1e-9, start: { kind: 'state', center: 'earth', state: [6.778e6, 0, 0, 0, v, 0] },
    spacecraft: { wetMass: 30000, dryMass: 12000, engines: [{ thrust: 10e3, isp: 450 }] },
    burns: [{ start, duration, engine: 0, direction: dir, frame: { kind: 'orbital', body: 'earth' } }],
  });
  return { ...p, model: PHYSICS_MODEL, now: start, burns: [{ ...p.burns[0], seed: seed(i) }] };
};

describe.skipIf(!engine)('the estimate after a burn', { timeout: 600_000 }, () => {
  const fly = (p: MissionPlan, now: number | null, tracker = new Tracker(engine!)) => {
    const known = tracker.at(p, 'sandbox', null, now);
    return flyEstimate(engine!, p, 'sandbox', null, now, known, 4);
  };
  /** The shortest retrograde burn (to 2 ms) that, as commanded, comes down `within` this time (one orbit). */
  const deorbitEdge = (start = 3000, v = 7668, within = 1.5 * HOUR) => {
    const down = (d: number) => { const { seed: _s, ...b } = raise(0, [-1, 0, 0], d, start, v).burns[0]; void _s; return truth({ ...raise(0, [-1, 0, 0], d, start, v), burns: [b] }).result.finalT < START + start + 290 + within; };
    let [lo, hi] = [50, 290];
    expect([down(lo), down(hi)]).toEqual([false, true]);
    while (hi - lo > 0.002) { const m = (lo + hi) / 2; if (down(m)) hi = m; else lo = m; }
    return hi;
  };
  const truth = (p: MissionPlan) => { engine!.setTracking(null); return engine!.replayFull(p, 'sandbox', null, 4); };

  it('has the truth in its band as often as it should, narrows, and arrives at the truth', () => {
    const after = [0, 5, 10, 20, 30].map((m) => m * 60);
    const N = 100;
    const inside = after.map(() => [0, 0, 0]); // within 1 and 2 sigma of what is left, and the band itself
    const width = after.map(() => 0), miss = after.map(() => 0);
    const t = START + CUT + 6 * HOUR; // compared where the paths have drifted apart: the same place for every `now`
    for (let i = 0; i < N; i++) {
      const p = raise(i);
      const real = at(truth(p).samples, t);
      const tracker = new Tracker(engine!);
      after.forEach((h, j) => {
        const { flight, tracking } = fly(p, CUT + h, tracker);
        expect(tracking!.levels[0]).toBeGreaterThanOrEqual(j);
        const est = at(flight.samples, t);
        // The band's 8 corners: +-3.46 of what is left on each axis. Half the differences across an axis are its vectors.
        const c = Array.from({ length: 8 }, (_, r) => at(engine!.cone(p, 0, r, t + 600, 50_000, 4, 8)!, t));
        const off = c.map((x) => minus(x, est));
        const axes = boxAxes(off);
        const g = solve(axes, minus(real, est)).map((v) => Math.abs(v) * 2 * Math.sqrt(3));
        inside[j][0] += g.filter((v) => v < 1).length;
        inside[j][1] += g.filter((v) => v < 2).length;
        inside[j][2] += g.filter((v) => v < 2 * Math.sqrt(3)).length;
        width[j] += Math.max(...off.map((o) => Math.hypot(...o))) / N;
        miss[j] += Math.hypot(...minus(real, est)) / N;
      });
      expect(tracker.flights).toBe(1);
    }
    console.log(`TRACKING minutes after cutoff ${after.map((h) => h / 60)}: band ${width.map((w) => (w / 1e3).toFixed(1))} km, mean miss ${miss.map((w) => (w / 1e3).toFixed(2))} km, within 1, 2, 3.46 sigma ${inside.map((x) => x.map((v) => (v / (3 * N)).toFixed(3)).join('/'))}`);
    after.forEach((_, j) => {
      const [one, two, band] = inside[j].map((v) => v / (3 * N));
      // 300 draws each: the standard error of the first is 0.027.
      expect(one).toBeGreaterThan(0.58);
      expect(one).toBeLessThan(0.78);
      expect(two).toBeGreaterThan(0.91);
      expect(band).toBeGreaterThanOrEqual(0.99);
      if (j) {
        expect(width[j]).toBeLessThan(0.8 * width[j - 1]);
        expect(miss[j]).toBeLessThan(0.85 * miss[j - 1]);
      }
    });
    expect(width[4]).toBeLessThan(0.08 * width[0]);
  });

  it('shows nothing of the error at cutoff: whatever the seed, the picture is the same', () => {
    const shown = [1, 2, 3].map((i) => {
      const { flight, tracking } = fly(raise(i), CUT + 1);
      expect(tracking!.levels).toEqual([0]);
      return { samples: flight.samples, known: tracking!.knownAt, events: JSON.stringify(flight.result.events), burns: JSON.stringify(flight.result.burns), corner: engine!.cone(raise(i), 0, 3, START + 40_000, 50_000, 4, 8)! };
    });
    const { seed: _s, ...asPlanned } = raise(1).burns[0];
    void _s;
    const planned = truth({ ...raise(1), burns: [asPlanned] });
    for (const x of shown) {
      expect(x.samples).toEqual(planned.samples); // the burn as commanded
      expect(x.events).toBe(JSON.stringify(planned.result.events));
      expect(x.known).not.toBeNull();
      expect(x.known).toBe(shown[0].known); // when it will be known, too
      expect(x.burns).toBe(shown[0].burns);
      expect(x.corner).toEqual(shown[0].corner);
    }
    expect(truth(raise(1)).samples).not.toEqual(truth(raise(2)).samples);
  });

  it('is the same after a reload, and is the true flight once everything is known or the flight is over', () => {
    const p = raise(7);
    const tracker = new Tracker(engine!);
    fly(p, CUT + 10, tracker);
    const a = fly(p, CUT + 0.25 * HOUR, tracker), b = fly(p, CUT + 0.25 * HOUR);
    expect(a.tracking).toEqual(b.tracking);
    expect(a.flight.samples).toEqual(b.flight.samples);
    const real = truth(p);
    expect(a.flight.samples).not.toEqual(real.samples);
    for (const now of [allKnownAt(a.tracking!.times)! + 1, p.duration]) {
      const c = fly(p, now, tracker);
      expect(c.tracking).toBeNull();
      expect(c.flight.result.digest).toBe(real.result.digest);
      expect(c.flight.samples).toEqual(real.samples);
    }
    // Rewound to a moment earlier in the same flight: what was known then.
    expect(fly(p, CUT + 10, tracker).tracking!.levels).toEqual([0]);
  });

  it('says when the error will be known from the estimate: an impact ahead does not show', () => {
    // A deorbit burn near the edge: true flights that come down and ones that do not, all shown alike at cutoff.
    const edge = deorbitEdge();
    const seen = new Set<string>(), truths = new Set<boolean>();
    for (let i = 0; i < 40; i++) {
      const p = raise(i, [-1, 0, 0], edge);
      const t = fly(p, 3000 + edge + 1).tracking!;
      truths.add(allKnownAt(t.times) === null);
      seen.add(String(t.knownAt));
    }
    expect(truths.size).toBe(2);
    expect(seen.size).toBe(1);
  });

  it('never ends before now while the craft flies on', () => {
    // A deorbit burn that only just does it, or not: the estimate (as commanded at first) comes down, some true flights do not.
    // Late in an orbit that is already low, so that it is decided before tracking has found the error out.
    let saw = 0;
    const late = [2000, 7600] as const; // ignition, speed at the start
    const edge = deorbitEdge(...late, 0.5 * HOUR), cut = late[0] + edge;
    for (let i = 0; i < 40; i++) {
      const p = raise(i, [-1, 0, 0], edge, ...late);
      const real = truth(p);
      const end = real.result.finalT - START;
      for (let now = cut + 60; now < Math.min(end, cut + HOUR); now += 60) {
        const { flight, tracking } = fly(p, now);
        expect(flight.result.finalT - START).toBeGreaterThanOrEqual(now - 1e-3);
        if (tracking && tracking.levels[0] !== tracking.base[0]) saw++;
        if (tracking) expect(tracking.end).toBeCloseTo(Math.min(end, p.duration), 3); // where the clock stops
        if (allKnown(tracking)) break;
      }
    }
    console.log(`TRACKING estimates that ended before now: ${saw}`);
    expect(saw).toBeGreaterThan(0);
  });
});

/** The box's three half-axes from its 8 corners (any order of signs): the corners pair up into opposite ones; three edges from one corner. */
function boxAxes(c: number[][]): number[][] {
  // Corner r of the design has sign bit a of r on axis a (dispersion.rs sample_draws, one burn).
  return [0, 1, 2].map((a) => [0, 1, 2].map((x) => c.reduce((s, p, r) => s + ((r >> a) & 1 ? 1 : -1) * p[x], 0) / 8));
}
function solve(m: number[][], v: number[]): number[] {
  const det = (a: number[], b: number[], c: number[]) => a[0] * (b[1] * c[2] - b[2] * c[1]) - b[0] * (a[1] * c[2] - a[2] * c[1]) + c[0] * (a[1] * b[2] - a[2] * b[1]);
  const d = det(m[0], m[1], m[2]);
  return [det(v, m[1], m[2]) / d, det(m[0], v, m[2]) / d, det(m[0], m[1], v) / d];
}
