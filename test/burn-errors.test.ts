/**
 * Burn execution errors (docs/burn-errors.md, issue #243): the 1 sigma the editor shows, the correction tool plans with and
 * the band is drawn from is the spread of the burns as flown, for long and short burns, big and small engines, solids, and
 * flights begun in model 4 with that model's errors. And the sizes are the ones real vehicles report.
 * Seeds are fixed. Flies in the Rust core: skipped without a module (core-test-module.ts).
 */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { WORLD_FINGERPRINT, makePlan, type MissionPlan } from '../src/app/mission-layer';
import { nodePrecision, nodesOf } from '../src/app/nodes';
import { BURN_ERRORS, burnPrecision } from '../src/mission/plan';

const engine = await loadTestCore();
const EPOCH = 852_076_800;
const seed = (i: number) => (BigInt(i + 1) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn).toString(16).padStart(16, '0');

interface Case { name: string; model: number; thrust: number; isp: number; wet: number; dry: number; duration: number; solid?: boolean }
const CASES: Case[] = [
  // The burn of issue #243: a third stage that burns off half its mass.
  { name: 'Soyuz third stage, long burn', model: 5, thrust: 294.3e3, isp: 359, wet: 13297, dry: 4000, duration: 79.8 },
  { name: 'the same in model 4', model: 4, thrust: 294.3e3, isp: 359, wet: 13297, dry: 4000, duration: 79.8 },
  { name: 'the same stage, 5 s', model: 5, thrust: 294.3e3, isp: 359, wet: 13297, dry: 4000, duration: 5 },
  { name: 'spacecraft engine, long burn', model: 5, thrust: 425, isp: 321, wet: 3100, dry: 1000, duration: 9000 },
  { name: 'spacecraft engine, 10 s trim', model: 5, thrust: 425, isp: 321, wet: 3100, dry: 1000, duration: 10 },
  { name: 'spacecraft engine, 10 s trim in model 4', model: 4, thrust: 425, isp: 321, wet: 3100, dry: 1000, duration: 10 },
  { name: 'solid kick stage', model: 5, thrust: 66e3, isp: 292, wet: 3000, dry: 900, duration: 91.12, solid: true },
];

const planOf = (c: Case, i: number | null): MissionPlan => {
  const p = makePlan({
    data: WORLD_FINGERPRINT, epoch: EPOCH, duration: c.duration + 200, rtol: 1e-11,
    start: { kind: 'state', center: 'earth', state: [4.2e7, 0, 0, 0, 3080, 0] },
    spacecraft: { wetMass: c.wet, dryMass: c.dry, engines: [{ thrust: c.thrust, isp: c.isp, ...(c.solid ? { throttleable: false } : {}) }] },
    burns: [{ start: 100, duration: c.duration, engine: 0, direction: [0.6, 0.8, 0], frame: { kind: 'inertial' } }],
  });
  return { ...p, model: c.model, ...(i === null ? {} : { now: 100, burns: [{ ...p.burns[0], seed: seed(i) }] }) };
};

describe.skipIf(!engine)('the displayed error is the flown one', { timeout: 300_000 }, () => {
  const fly = (p: MissionPlan) => {
    engine!.setTracking(null);
    const x = engine!.replayFull(p, 'sandbox', null, 1).samples, o = x.length / 8 - 1;
    return [x[8 * o + 4], x[8 * o + 5], x[8 * o + 6]];
  };
  it.each(CASES)('$name', (c) => {
    const N = 400;
    const planned = fly(planOf(c, null));
    const u = [0.6, 0.8, 0], side = [[-0.8, 0.6, 0], [0, 0, 1]];
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let along = 0, across = 0;
    for (let i = 0; i < N; i++) {
      const v = fly(planOf(c, i)), d = v.map((x, k) => x - planned[k]);
      along += dot(d, u) ** 2 / N;
      for (const s of side) across += dot(d, s) ** 2 / (2 * N);
    }
    const p = planOf(c, null);
    const shown = nodePrecision(p, nodesOf(p)[0]);
    console.log(`BURN ERROR ${c.name}: shown ${shown.along.toFixed(4)} along, ${shown.across.toFixed(4)} across; flown ${Math.sqrt(along).toFixed(4)}, ${Math.sqrt(across).toFixed(4)} m/s`);
    // The standard error of a sigma from 400 draws is 3.5 % (across: 2.5 %).
    expect(Math.sqrt(along) / shown.along).toBeGreaterThan(0.88);
    expect(Math.sqrt(along) / shown.along).toBeLessThan(1.12);
    expect(Math.sqrt(across) / shown.across).toBeGreaterThan(0.9);
    expect(Math.sqrt(across) / shown.across).toBeLessThan(1.1);
  });
});

describe('the sizes, against what real vehicles report (docs/burn-errors.md)', () => {
  const apogee = 61; // km of a geostationary transfer orbit's apogee per m/s at its perigee
  const gto = (thrust: number, mass: number, dv: number) => burnPrecision({ thrust }, mass, dv).along * apogee;
  it('puts an upper stage\'s transfer orbit within a factor of about two of the published 1 sigma', () => {
    for (const [name, published, got] of [
      ['Falcon 9 (500 km, 3 sigma)', 500 / 3, gto(934e3, 9500, 2450)],
      ['Atlas V (168 km, 3 sigma)', 168 / 3, gto(99.2e3, 7000, 2450)],
      ['Ariane 5 (80 km, 1 sigma)', 80, gto(64.8e3, 14600, 2450)],
    ] as const) {
      expect(got / published, name).toBeGreaterThan(0.5);
      expect(got / published, name).toBeLessThan(2.2);
    }
  });
  it('keeps a solid to its total impulse: no cutoff error, a share of the delta-v', () => {
    const p = burnPrecision({ thrust: 66e3, throttleable: false }, 1000, 2000);
    expect(p.along).toBeCloseTo(2000 * BURN_ERRORS.solid.deltaV, 9);
    expect(p.across).toBeGreaterThan(5 * burnPrecision({ thrust: 66e3 }, 1000, 2000).across);
  });
  it('a burn of the same engine and delta-v is coarser on a lighter craft', () => {
    expect(burnPrecision({ thrust: 425 }, 1000, 10).along).toBeGreaterThan(burnPrecision({ thrust: 425 }, 3000, 10).along);
  });
});
