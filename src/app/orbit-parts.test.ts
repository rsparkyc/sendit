/** The rows under an orbit objective (#219) never disagree with the core's answer, and say which part is out and by how much. */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from './core-test-module';
import { initialPlan, MISSIONS } from './missions';
import { WORLD_FINGERPRINT, type MissionPlan, type Objective } from './mission-layer';
import { addNode } from './nodes';
import { orbitParts, stretchOf, type OrbitPart } from './orbit-parts';
import { BODIES, bodyIndex } from './physics';
import { defaultSite, flownSolution } from '../../test/helpers/campaign-solutions';
import { inclinationAt } from './status';
import { CAMPAIGN } from '../mission/campaign';

const E = bodyIndex('earth'), R = BODIES[E].refRadius, GM = BODIES[E].gm;
type Orbit = Extract<Objective, { kind: 'orbit' }>;
const o: Orbit = { kind: 'orbit', body: 'earth', periapsis: [R + 350e3, R + 450e3], apoapsis: [R + 350e3, R + 450e3], inclination: [64, 66], revolutions: 3 };

/** An apsis about Earth of the orbit rp x ra (altitudes, km), at inclination `inc` in the frame of the test. */
function apsis(kind: 'periapsis' | 'apoapsis', t: number, rp: number, ra: number, inc: number) {
  const a = R + rp * 1e3, b = R + ra * 1e3, r = kind === 'periapsis' ? a : b, v = Math.sqrt(GM * (2 / r - 2 / (a + b)));
  const i = (inc * Math.PI) / 180;
  return { kind, t, body: 'earth', distance: r, altitude: r - R, speed: v, rel: [r, 0, 0, 0, v * Math.cos(i), v * Math.sin(i)], mass: 1 } as const;
}
const orbit = (t: number, rp: number, ra: number, inc: number, n = 4) => Array.from({ length: n }, (_, i) => apsis(i % 2 ? 'apoapsis' : 'periapsis', t + i * 2700, rp, ra, inc));
const ctx = { inclinationAt: (_b: string, _t: number, s: readonly number[]) => (Math.atan2(s[5], s[4]) * 180) / Math.PI, bodyName: () => 'Earth', lastCutoff: -Infinity, soFar: null };
const flown = (events: unknown[]) => ({ events, burns: [], finalT: 1e6 }) as never;
const no = (best: string) => ({ ok: false, detail: `orbit held for at most ${best} of 3 revolutions; first extrema periapsis 6578 km` });
const show = (p: OrbitPart[]) => p.map((x) => `${x.ok ? '+' : '-'} ${x.name}: ${x.value}`);

describe('the requirements of an orbit objective', () => {
  it('says which height is out and by how much, and the inclination', () => {
    expect(show(orbitParts(o, no('0.00'), flown(orbit(0, 400, 470, 60)), ctx))).toEqual([
      '- Height: periapsis 400 km alt, apoapsis 470 km alt (20 km too high)', '- Inclination: 60.00° (4.00° too low)', '- Held: 0 of 3',
    ]);
    expect(orbitParts(o, undefined, null, ctx).map((p) => [p.name, p.target, p.ok, p.value])).toEqual([
      ['Height', '350–450 km alt', undefined, undefined], ['Inclination', '64–66°', undefined, undefined], ['Held', '3 revolutions', undefined, undefined],
    ]);
    const { inclination: _, ...bare } = o;
    void _;
    expect(orbitParts(bare, undefined, null, ctx).map((p) => p.name)).toEqual(['Height', 'Held']);
  });

  it('each part met at some time but never together: they describe the orbit the flight ends in', () => {
    const p = orbitParts(o, no('0.00'), flown([...orbit(0, 400, 400, 60), ...orbit(20_000, 200, 400, 65)]), { ...ctx, lastCutoff: 15_000 });
    expect(show(p)).toEqual(['- Height: periapsis 200 km alt (150 km too low), apoapsis 400 km alt', '+ Inclination: 65.00°', '- Held: 0 of 3']);
  });

  it('a good orbit not held long enough lacks only the revolutions, and never reads as all of them', () => {
    expect(show(orbitParts(o, no('3.00'), flown(orbit(0, 400, 410, 65)), ctx))).toEqual(['+ Height: periapsis 400 km alt, apoapsis 410 km alt', '+ Inclination: 65.00°', '- Held: 2.99 of 3']);
  });

  it('only the orbit after the last burn counts; without one of its points, from the other', () => {
    const before = orbit(0, 200, 400, 65);
    expect(show(orbitParts(o, no('0.00'), flown([...before, apsis('periapsis', 20_000, 400, 440, 65)]), { ...ctx, lastCutoff: 15_000 }))[0]).toBe('+ Height: periapsis 400 km alt, apoapsis 440 km alt');
    expect(show(orbitParts(o, no('0.00'), flown(before), { ...ctx, lastCutoff: 15_000 }))[0]).toBe('- Height: the flight ends before the new orbit’s first high or low point');
    expect(show(orbitParts(o, no('0.00'), flown([]), ctx))[0]).toBe('- Height: never in orbit around Earth');
    const pass = apsis('periapsis', 0, 400, 400, 65);
    const fast = { ...pass, rel: pass.rel.map((x, i) => (i > 2 ? 2 * x : x)) };
    expect(show(orbitParts(o, no('0.00'), flown([fast]), ctx))[0]).toBe('- Height: not in orbit around Earth');
  });

  it('met: every part is, from the stretch that met it, whatever comes after', () => {
    const good = orbit(0, 400, 410, 65, 8);
    const at = good[7].t;
    const p = orbitParts(o, { ok: true, at, detail: 'held 3 revolutions' }, flown([...good, ...orbit(40_000, 100, 900, 10)]), { ...ctx, lastCutoff: 39_000, soFar: 1.2 });
    expect(show(p)).toEqual(['+ Height: periapsis 400 km alt, apoapsis 410 km alt', '+ Inclination: 65.00°', '+ Held: 3 of 3 once flown; 1.2 so far']);
    expect(stretchOf(o, at, flown([...orbit(-20_000, 200, 900, 65), ...good]), ctx)).toMatchObject({ start: 0 });
  });
});

const engine = await loadTestCore();
describe.skipIf(!engine)('against the core', () => {
  it.each(CAMPAIGN.filter((m) => m.objectives.some((x) => x.kind === 'orbit')).map((m) => [m.id]))('%s: all parts met if and only if the objective is, along the way to it and at the end', (id) => {
    const m = MISSIONS.find((x) => x.id === id)!;
    const full = flownSolution(m.def!, defaultSite(m.def!), WORLD_FINGERPRINT);
    // The reference, the same with fewer burns, with a stronger last one, and ended early.
    const plans: MissionPlan[] = [full, { ...full, duration: full.duration * 0.9 }];
    // (A flight of months takes seconds: only without its last burn.)
    const long = full.duration > 30 * 86400;
    for (let k = long ? full.burns.length - 1 : 0; k < full.burns.length; k++) plans.push(cut(full, k));
    plans.push(addNode(full, { t: full.duration * 0.97, dv: [150, 0, 0], frame: { kind: 'orbital', body: (m.def!.objectives[0] as Orbit).body }, engine: 0 }).plan);
    if (!long) plans.push(initialPlan(m, WORLD_FINGERPRINT));
    let met = 0;
    for (const q of plans) {
      const { now: _, ...rest } = q;
      void _;
      const flownBurns = q.burns.filter((b) => b.seed !== undefined && b.start < q.duration);
      const burns = q.burns.filter((b) => b.start < q.duration);
      const p = { ...rest, burns, ...(flownBurns.length ? { now: flownBurns.at(-1)!.start } : {}) };
      const f = engine!.replayFull(p, id, m.def, 12);
      for (const r of f.evaluation?.objectives ?? []) {
        if (r.objective.kind !== 'orbit') continue;
        const last = Math.max(-Infinity, ...p.burns.map((b) => p.epoch + b.start + b.duration).filter((t) => t <= f.result.finalT));
        const parts = orbitParts(r.objective, r, f.result, { inclinationAt, bodyName: (x) => x, lastCutoff: last, soFar: null });
        expect(parts.every((x) => x.ok), JSON.stringify([r.detail, parts])).toBe(r.ok);
        if (r.ok) {
          met++;
          // What the rows show was judged by the core: inside its limits here too.
          expect(JSON.stringify(parts)).not.toMatch(/too (low|high)/);
          const h = stretchOf(r.objective, r.at!, f.result, { inclinationAt })!;
          expect((r.at! - h.start) / h.period).toBeGreaterThanOrEqual(r.objective.revolutions - 1e-6);
          expect((r.at! - h.start) / h.period).toBeLessThan(r.objective.revolutions + 1);
        }
      }
    }
    expect(met).toBeGreaterThan(0);
    expect(met).toBeLessThan(plans.length);
  });
});

/** The first k burns. */
function cut(p: MissionPlan, k: number): MissionPlan {
  const { separations, ...rest } = p;
  const end = p.burns[k].start;
  return { ...rest, burns: p.burns.slice(0, k), ...(separations ? { separations: separations.filter((s) => s.time < end) } : {}) };
}
