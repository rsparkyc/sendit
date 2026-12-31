/**
 * What the app's tools do with moons that have no ordinary orbits: Mars's two, whose spheres of influence are inside them or
 * hardly larger (issue #420), and Mimas, which was the first. On the Rust core.
 */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from './core-test-module';
import { makePlan, PHYSICS_MODEL, WORLD_FINGERPRINT } from './mission-layer';
import { noOrbitsText } from './no-orbits';
import { BODIES, BODY_DATA, bodyIndex, sourcedEphemeris } from './physics';
import { plannerCore } from './planner-core';
import type { FromPlanner } from './protocol';
import { stagingOffsets } from './transfer';

const engine = await loadTestCore();
engine?.setExact(true);

describe.skipIf(!engine)('moons without a sphere of influence of their own', () => {
  it('says why no ellipse around them lasts, and of no other body', () => {
    const said = BODIES.map((b) => [b.id, noOrbitsText(b.id)] as const).filter(([, s]) => s !== null);
    expect(said.map(([id]) => id).sort()).toEqual(['deimos', 'mimas', 'phobos']);
    expect(noOrbitsText('phobos')).toMatch(/^No ellipse around Phobos lasts: it is so light that Mars's pull outweighs its own even at its surface\. A craft can still keep near it as both circle Mars\.$/);
    for (const [, s] of said) expect(s).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('are aimed at from as near as their way is nearly straight', () => {
    const { first, second } = stagingOffsets(33e3, 500, 27_554);
    expect([first, second]).toEqual([551.08, 55.108]);
    // Others as ever.
    expect(stagingOffsets(577e6, 3000)).toEqual({ first: (2 * 577e6) / 3000, second: 12 * 3600 });
  });

  it.each([['phobos', 6000e3, 20e3], ['deimos', 9000e3, 15e3]] as const)('a burn from an orbit around Mars is aimed at a pass of %s, measured in the replay', async (id, r0, altitude) => {
    const out: FromPlanner[] = [];
    const core = plannerCore(engine!, (m) => out.push(m));
    const eph = sourcedEphemeris((k) => { engine!.ensureChunk(k); return engine!.chunk(k)!; });
    const mars = bodyIndex('mars'), moon = bodyIndex(id), gm = BODY_DATA[mars].gm;
    const T = 852_100_000, p = new Float64Array(3 * BODIES.length), v = new Float64Array(3 * BODIES.length);
    eph.evaluate(T, p, v);
    const rel = (a: Float64Array) => [0, 1, 2].map((k) => a[3 * moon + k] - a[3 * mars + k]);
    const unit = (a: number[]) => a.map((x) => x / Math.hypot(...a));
    const r = rel(p), d = Math.hypot(...r), x = unit(r), w = rel(v), out1 = w[0] * x[0] + w[1] * x[1] + w[2] * x[2], y = unit(w.map((c, k) => c - out1 * x[k]));
    // Half an ellipse from a circular orbit to the moon: the burn opposite it, 3,000 s after the start.
    const a = (r0 + d) / 2, tBurn = T - Math.PI * Math.sqrt(a ** 3 / gm), vc = Math.sqrt(gm / r0), dv = Math.sqrt(gm * (2 / r0 - 1 / a)) - vc;
    const f = Math.PI - (3000 * vc) / r0, at = (c: number, s: number, m: number) => [0, 1, 2].map((k) => m * (c * x[k] + s * y[k]));
    const thrust = 5000, isp = 300, duration = (1000 * isp * 9.80665 * (1 - Math.exp(-dv / (isp * 9.80665)))) / thrust;
    const plan = makePlan({
      data: WORLD_FINGERPRINT, epoch: tBurn - 3000, duration: T - tBurn + 9000, rtol: 1e-10, now: 0,
      start: { kind: 'state', center: 'mars', state: [...at(Math.cos(f), Math.sin(f), r0), ...at(-Math.sin(f), Math.cos(f), vc)] as [number, number, number, number, number, number] },
      spacecraft: { wetMass: 1000, dryMass: 200, engines: [{ thrust, isp }] },
      burns: [{ start: 3000 - duration / 2, duration, engine: 0, direction: [1, 0, 0], frame: { kind: 'orbital', body: 'mars' } }],
    });
    expect(plan.model).toBe(PHYSICS_MODEL);
    await core.correct({ type: 'correct', id: 1, plan, missionId: 'sandbox', burn: 0, target: { body: id, altitude, theta: null, tArr: null } });
    const c = out.at(-1) as Extract<FromPlanner, { type: 'correct' }>;
    expect(c.type, JSON.stringify(c).slice(0, 300)).toBe('correct');
    expect(c.ok, c.message).toBe(true);
    expect(Math.abs(c.measured!.altitude - altitude)).toBeLessThan(2e3);
  }, 120_000);
});
