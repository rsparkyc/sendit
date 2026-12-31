import { describe, expect, it } from 'vitest';
import { CAMPAIGN, decodePlan, encodePlan, makePlan, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { DEFAULT_PREVIEW } from './rough-preview';
import { loadTestCore } from './core-test-module';
import { canonicalDigest } from '../fixtures/canonical';
import { checkCases } from '../fixtures/check-cases';
import frozen from '../fixtures/core-check.json';
import frozen5 from '../fixtures/core-check-model5.json';
import frozenHigh from '../fixtures/core-check-high-apogee.json';
import frozenSix from '../fixtures/core-check-six-sites.json';
import frozen6 from '../fixtures/core-check-model6.json';
import frozenNow from '../fixtures/core-check-model7.json';
import { RELEASE3_CAMPAIGN, RELEASE3_DATA } from '../fixtures/release3';
import { HIGH_APOGEE_CAMPAIGN, HIGH_APOGEE_DATA } from '../fixtures/release-high-apogee';
import { RELEASE6_CAMPAIGN, RELEASE6_DATA } from '../fixtures/release6';
import { SIX_SITES_CAMPAIGN, SIX_SITES_DATA } from '../fixtures/release-six-sites';
import { RELEASE5_CAMPAIGN, RELEASE5_DATA } from '../fixtures/release5';
import { defaultSite, flownSolution, solutionPlan, SOLUTIONS, SOLUTIONS_HIGH_APOGEE, SOLUTIONS_MODEL3, SOLUTIONS_MODEL5, SOLUTIONS_MODEL6, SOLUTIONS_SIX_SITES } from '../../test/helpers/campaign-solutions';
import { flownToEnd } from '../../test/helpers/hash-seeds';
import { bandRuns, positionAt } from './ahead';
import * as M2 from '../fixtures/model2-replay';
import * as REAL from '../fixtures/model5-replay';
import * as FINE from '../fixtures/model6-replay';
import * as MOONS from '../fixtures/model7-replay';
import * as SEEDED from '../fixtures/seeded-replay';
import * as STAGED from '../fixtures/staged-replay';

// The Rust core as the replay engine (Node, wasm). Skipped without a module (core-test-module.ts);
// core/scripts/test.sh runs it with CORE_WASM for the scalar and the SIMD module.
const engine = await loadTestCore();
/** With the missions the frozen results are for. */
const engine3 = await loadTestCore(RELEASE3_DATA);
const engineHigh = await loadTestCore(HIGH_APOGEE_DATA);
const engineSix = await loadTestCore(SIX_SITES_DATA);
const engine6 = await loadTestCore(RELEASE6_DATA);
const engine5 = await loadTestCore(RELEASE5_DATA);

describe.skipIf(!engine)('the Rust core as the replay engine (Node, wasm)', () => {
  it('flies the pinned fixtures and short campaign plans to the frozen V8 results, bit for bit', async () => {
    expect(frozen.data).toBe(WORLD_FINGERPRINT);
    const cases = checkCases(WORLD_FINGERPRINT);
    expect(cases.map((c) => c.name).sort()).toEqual(Object.keys(frozen.cases).sort());
    for (const c of cases) {
      const def = RELEASE3_CAMPAIGN.find((m) => m.id === c.missionId) ?? null;
      const want = frozen.cases[c.name as keyof typeof frozen.cases];
      const full = engine3!.replayFull(c.plan, c.missionId, def, 6);
      expect(full.result.digest, c.name).toBe(want.digest);
      // The whole ReplayResult, Evaluation and every sample (src/fixtures/canonical.ts).
      expect(await canonicalDigest({ result: full.result, evaluation: full.evaluation, samples: full.samples }), c.name).toBe(want.full);
      // The plain replay call agrees with the full one.
      const plain = engine3!.replay(c.plan, c.missionId, 6);
      expect(plain.digest).toBe(want.digest);
      expect(Array.from(plain.samples)).toEqual(Array.from(full.samples));
    }
    expect(frozen.cases['model2 (sandbox)'].digest).toBe(M2.DIGEST);
    expect(frozen.cases['staged (sandbox)'].digest).toBe(STAGED.DIGEST);
  }, 120_000);

  // The campaign as it is now, and as physics model 5 was released with it as the release after that had it and as the last release of model 5 had it, each on its own release's data.
  it.each([
    { file: 'core-check-model7.json', pinned: frozenNow, campaign: CAMPAIGN, table: SOLUTIONS, on: () => engine! },
    { file: 'core-check-model6.json', pinned: frozen6, campaign: RELEASE6_CAMPAIGN, table: SOLUTIONS_MODEL6, on: () => engine6! },
    { file: 'core-check-model5.json', pinned: frozen5, campaign: RELEASE5_CAMPAIGN, table: SOLUTIONS_MODEL5, on: () => engine5! },
    { file: 'core-check-high-apogee.json', pinned: frozenHigh, campaign: HIGH_APOGEE_CAMPAIGN, table: SOLUTIONS_HIGH_APOGEE, on: () => engineHigh! },
    { file: 'core-check-six-sites.json', pinned: frozenSix, campaign: SIX_SITES_CAMPAIGN, table: SOLUTIONS_SIX_SITES, on: () => engineSix! },
  ])('flies the campaign\'s short references to their pinned results, bit for bit (src/fixtures/$file)', async ({ pinned, campaign, table, on }) => {
    expect(pinned.data).toBe(WORLD_FINGERPRINT);
    const pins = pinned.cases as Record<string, { missionId: string; plan: string; digest: string; full: string }>;
    // A new mission: scripts/add-frozen.sh adds its case.
    const short = campaign.filter((m) => m.maxDuration <= 12 * 86400);
    expect(Object.keys(pins).sort()).toEqual(short.map((m) => `${m.id} reference`).sort());
    for (const m of short) {
      const pin = pins[`${m.id} reference`];
      const plan = decodePlan(pin.plan);
      expect(plan, m.id).toEqual(decodePlan(encodePlan(flownSolution(m, defaultSite(m), WORLD_FINGERPRINT, table))));
      const r = on().replayFull(plan, m.id, m, 6);
      expect(r.evaluation!.success, m.id).toBe(true);
      expect({ digest: r.result.digest, full: await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples }) }, m.id).toEqual({ digest: pin.digest, full: pin.full });
    }
  }, 120_000);

  it('model 4: errors come from the seeds in the plan, and a burn with none flies exactly (src/fixtures/seeded-replay.ts)', async () => {
    const fly = async (p: typeof SEEDED.PLAN | typeof SEEDED.HALF_PLAN) => {
      const plan = { ...makePlan({ ...p, data: WORLD_FINGERPRINT }), model: SEEDED.MODEL };
      const r = engine!.replayFull(plan, 'sandbox', null, 6);
      return { digest: r.result.digest, full: await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples }) };
    };
    expect(await fly(SEEDED.PLAN)).toEqual({ digest: SEEDED.DIGEST, full: SEEDED.FULL });
    expect(await fly(SEEDED.HALF_PLAN)).toEqual({ digest: SEEDED.HALF_DIGEST, full: SEEDED.HALF_FULL });
  }, 60_000);

  it('model 5: the errors of real engines, solids included (src/fixtures/model5-replay.ts)', async () => {
    const fly = async (p: typeof REAL.PLAN | typeof REAL.SOLID_PLAN) => {
      const r = engine!.replayFull({ ...makePlan({ ...p, data: WORLD_FINGERPRINT }), model: REAL.MODEL }, 'sandbox', null, 6);
      return { digest: r.result.digest, full: await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples }) };
    };
    expect(await fly(REAL.PLAN)).toEqual({ digest: REAL.DIGEST, full: REAL.FULL });
    expect(await fly(REAL.SOLID_PLAN)).toEqual({ digest: REAL.SOLID_DIGEST, full: REAL.SOLID_FULL });
  }, 60_000);

  it('model 7: past and into Phobos and Deimos (src/fixtures/model7-replay.ts), which model 6 does not know; away from Mars the two models fly the same', async () => {
    const fly = async (p: typeof MOONS.PHOBOS_PASS, model = MOONS.MODEL) => {
      const r = engine!.replayFull({ ...makePlan({ ...p, data: WORLD_FINGERPRINT }), model }, 'sandbox', null, 6);
      return { outcome: r.result.outcome, state: r.result.finalState, steps: r.result.steps, events: r.result.events, digest: r.result.digest, full: await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples }) };
    };
    for (const [name, p] of Object.entries(MOONS.CASES)) {
      const now = await fly(p.plan), before = await fly(p.plan, 6);
      expect({ outcome: now.outcome, digest: now.digest, full: now.full }, name).toEqual({ outcome: p.outcome, digest: p.digest, full: p.full });
      expect(before.events.some((e) => e.body === 'phobos' || e.body === 'deimos'), name).toBe(false);
      if (name === 'away') expect({ state: now.state, steps: now.steps, events: now.events }).toEqual({ state: before.state, steps: before.steps, events: before.events });
      else expect(now.state, name).not.toEqual(before.state);
    }
    // A plan that names them is one of model 7.
    const about = { ...MOONS.PHOBOS_PASS, start: { ...MOONS.PHOBOS_PASS.start, center: 'phobos' } };
    expect((await fly(about, 6)).outcome).toBe('invalid-plan');
  }, 60_000);

  it('model 6: the finer gravity of the Moon, low and through its fades, and of the inner planets, and the shapes of Jupiter\'s moons (src/fixtures/model6-replay.ts); an older model flies the old field', async () => {
    const fly = async (p: typeof FINE.LOW, model = FINE.MODEL) => {
      const r = engine!.replayFull({ ...makePlan({ ...p, data: WORLD_FINGERPRINT }), model }, 'sandbox', null, 6);
      expect(r.result.outcome).toBe('completed');
      return { digest: r.result.digest, full: await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples }) };
    };
    expect(await fly(FINE.LOW)).toEqual({ digest: FINE.LOW_DIGEST, full: FINE.LOW_FULL });
    expect(await fly(FINE.ECCENTRIC)).toEqual({ digest: FINE.ECCENTRIC_DIGEST, full: FINE.ECCENTRIC_FULL });
    expect(await fly(FINE.EUROPA)).toEqual({ digest: FINE.EUROPA_DIGEST, full: FINE.EUROPA_FULL });
    expect(await fly(FINE.IO_ESCAPE)).toEqual({ digest: FINE.IO_ESCAPE_DIGEST, full: FINE.IO_ESCAPE_FULL });
    expect((await fly(FINE.EUROPA, 5)).digest).not.toBe(FINE.EUROPA_DIGEST);
    for (const [name, p] of Object.entries(FINE.PLANETS)) {
      expect(await fly(p.plan), name).toEqual({ digest: p.digest, full: p.full });
      expect((await fly(p.plan, 5)).digest, name).not.toBe(p.digest);
    }
    const old = await fly(FINE.LOW, 5);
    expect(old.digest).not.toBe(FINE.LOW_DIGEST);
    // And back: the field follows the plan, whatever flew before it.
    expect((await fly(FINE.LOW)).digest).toBe(FINE.LOW_DIGEST);
    expect((await fly(FINE.LOW, 5)).digest).toBe(old.digest);
  }, 60_000);

  it('a drag preview in a coarser lunar field (rough-preview.ts) is only a drawing: replays while it is on fly the whole field', () => {
    const plan = { ...makePlan({ ...FINE.LOW, data: WORLD_FINGERPRINT }), model: FINE.MODEL };
    const fly = (p = plan) => engine!.replayFull(p, 'sandbox', null, 1).result.digest;
    const end = (p = plan) => {
      expect(engine!.previewBegin(p, 0, 1)).not.toBeNull();
      let last: number[] = [], r;
      do { r = engine!.previewStep(50)!; if (r.samples.length) last = [...r.samples.slice(-8)]; } while (!r.done);
      return last;
    };
    try {
      const digest = fly();
      const whole = end();
      engine!.setRough(DEFAULT_PREVIEW);
      const rough = end();
      expect(rough[0]).toBe(whole[0]);
      const off = Math.hypot(rough[1] - whole[1], rough[2] - whole[2], rough[3] - whole[3]);
      expect(off).toBeGreaterThan(1);
      expect(off).toBeLessThan(20e3);
      // It stays on in the page: what the page scores and saves comes from replays, which bring the whole field back.
      expect(fly()).toBe(digest);
      // Also in the middle of a preview.
      engine!.previewBegin(plan, 0, 1);
      engine!.previewStep(50);
      expect(fly()).toBe(digest);
      // Models 3 to 5 have no such field: their previews are the replay's steps, on or off.
      for (const model of [3, 4, 5]) {
        // Model 3 has no clock or seeds in its plans.
        const old = model > 3 ? { ...plan, model } : { ...makePlan({ ...FINE.LOW, now: undefined, burns: FINE.LOW.burns.map(({ seed: _, ...b }) => b), data: WORLD_FINGERPRINT }), model };
        const before = fly(old);
        const on = end(old);
        engine!.setRough(null);
        expect(end(old), `model ${model}`).toEqual(on);
        engine!.setRough(DEFAULT_PREVIEW);
        expect(fly(old)).toBe(before);
      }
      fly();
      engine!.setRough(null);
      expect(end()).toEqual(whole);
    } finally {
      engine!.setRough(null);
    }
  }, 60_000);

  it('a model-3 plan with its hashes as seeds is the same flight in model 4, bit for bit (test/helpers/hash-seeds.ts)', () => {
    let n = 0;
    for (const [id, sites] of Object.entries(SOLUTIONS_MODEL3)) {
      const m = RELEASE3_CAMPAIGN.find((x) => x.id === id);
      if (!m || m.maxDuration > 12 * 86400) continue;
      const old = solutionPlan(m, Object.keys(sites)[0], WORLD_FINGERPRINT, SOLUTIONS_MODEL3);
      const now = flownToEnd(old);
      expect(now.model).toBe(4);
      const a = engine!.replayFull(old, id, m, 12), b = engine!.replayFull(now, id, m, 12);
      expect(b.result.digest, id).toBe(a.result.digest);
      expect(b.evaluation, id).toEqual(a.evaluation);
      n++;
    }
    expect(n).toBeGreaterThan(3);
  }, 120_000);

  it('drag previews: resumed before an edited burn, in slices or at once, they fly the full replay of the edited plan bit for bit', () => {
    const S = 8;
    const fly = (plan: MissionPlan, k: number, slice: number) => {
      const from = engine!.previewBegin(plan, k, 6);
      if (from === null) return null;
      const parts: number[] = [];
      let t = from;
      for (let n = 0; n < 1e6; n++) {
        const r = engine!.previewStep(slice)!;
        parts.push(...r.samples);
        t = r.t;
        if (r.done) break;
      }
      return { from, t, samples: parts };
    };
    const between = (sm: ArrayLike<number>, a: number, b: number) => {
      const out: number[] = [];
      for (let i = 0; i < sm.length; i += S) if (sm[i] > a && sm[i] < b) for (let j = 0; j < S; j++) out.push(sm[i + j]);
      return out;
    };
    let checked = 0;
    for (const c of checkCases(WORLD_FINGERPRINT)) {
      const def = CAMPAIGN.find((m) => m.id === c.missionId) ?? null;
      c.plan.burns.forEach((b, k) => {
        // The gizmo's edit: the node (the burn's middle) stays, the burn grows 10% and so starts earlier.
        const grow = b.duration * 0.1;
        const burns = c.plan.burns.map((x, j) => (j === k ? { ...x, start: x.start - grow / 2, duration: x.duration + grow } : x));
        const edited = { ...c.plan, burns };
        engine!.replayFull(c.plan, c.missionId, def, 6);
        const sliced = fly(edited, k, 3);
        engine!.replayFull(c.plan, c.missionId, def, 6);
        const once = fly(edited, k, 1e9);
        if (!sliced || !once) return;
        expect(once.t, `${c.name} burn ${k}: end`).toBe(sliced.t);
        expect(once.samples, `${c.name} burn ${k}: slices = one call`).toEqual(sliced.samples);
        const full = engine!.replayFull(edited, c.missionId, def, 6);
        if (full.result.outcome === 'invalid-plan') return;
        const end = Math.min(once.t, full.result.finalT);
        const want = between(full.samples, once.from, end);
        expect(want.length, `${c.name} burn ${k}: samples to compare`).toBeGreaterThan(0);
        expect(between(once.samples, once.from, end), `${c.name} burn ${k}: preview = full replay`).toEqual(want);
        checked++;
      });
    }
    expect(checked).toBeGreaterThanOrEqual(2);
  }, 120_000);

  describe('what is ahead of now (#203, #205)', () => {
    const S = 8;
    const def = CAMPAIGN.find((m) => m.id === 'lunar-flyby')!;
    const plan = solutionPlan(def, 'cape-canaveral', WORLD_FINGERPRINT);
    const start = (k: number) => plan.epoch + plan.burns[k].start;
    const cutoff = (k: number) => start(k) + plan.burns[k].duration;
    const upTo = (x: Float64Array, t: number) => { let n = 0; while (n < x.length && x[n] < t) n += S; return Array.from(x.subarray(0, n)); };
    const all = flownToEnd(plan);
    /** The flight with its first k burns flown (null: all), the rest ahead of now. */
    const at = (k: number | null): MissionPlan => k === null || k >= all.burns.length ? all
      : { ...all, now: all.burns[k].start, burns: all.burns.map((b, i) => { const { seed, ...rest } = b; return i < k ? { ...rest, seed } : rest; }) };
    const full = (k: number | null) => engine!.replayFull(at(k), def.id, def, 6);
    const OLD_FROM = (k: number) => {
      engine!.setExactFrom(k);
      try { return engine!.replayFull(all, def.id, def, 6); } finally { engine!.setExactFrom(null); }
    };

    it('a flight part way is the whole one up to the next burn, bit for bit, then the burns ahead exactly as commanded', () => {
      expect(plan.burns.length).toBeGreaterThanOrEqual(2);
      const actual = full(null);
      for (let k = 0; k <= plan.burns.length; k++) {
        const planned = full(k);
        const same = k < plan.burns.length ? start(k) : Infinity;
        const a = upTo(actual.samples, same);
        expect(a.length, `k ${k}`).toBeGreaterThan(0);
        expect(upTo(planned.samples, same), `k ${k}`).toEqual(a);
        // As the finished flight goes with the errors off from burn k on.
        expect(planned.result.digest).toBe(OLD_FROM(k).result.digest);
        if (k < plan.burns.length) expect(planned.result.digest).not.toBe(actual.result.digest);
        else expect(planned.result.digest).toBe(actual.result.digest);
      }
      expect(full(null).result.digest).toBe(actual.result.digest);
    }, 120_000);

    it('the coast leaves out the burns ahead; the band’s center run is the planned flight', () => {
      const planned = full(1);
      const end = cutoff(1) + 3600;
      const coast = engine!.coast(at(1), 1, end + 5 * 86400, 1e5, 8)!;
      expect(coast[coast.length - 1], 'mass: burn 2 not flown').toBeGreaterThan(planned.samples[planned.samples.length - 1]);
      const p = [0, 0, 0], q = [0, 0, 0];
      const apart = (x: Float64Array, t: number) => { positionAt(x, t, p); positionAt(planned.samples, t, q); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
      expect(apart(coast, start(1)), 'at ignition').toBeLessThan(1);
      expect(apart(coast, end)).toBeGreaterThan(1000);
      expect(apart(engine!.cone(at(1), 1, 8, end + 5 * 86400, 1e5, 8, 8)!, end)).toBeLessThan(1);
    }, 120_000);

    it('the band compounds: past burn 2 it holds burn 1’s error carried on plus burn 2’s own; a burn already flown adds none', () => {
      const t = start(2) - 60;
      /** Root mean square distance (m) of the runs from their center at t. */
      const spread = (k: number, runs: number) => {
        full(k);
        const p = [0, 0, 0], q = [0, 0, 0];
        // Flown past t: the samples stop at the last step before the end asked for.
        const fly = (r: number) => engine!.cone(at(k), k, r, start(2), 1e5, 8, runs)!;
        positionAt(fly(runs), t, q);
        let sum = 0;
        for (let r = 0; r < runs; r++) {
          positionAt(fly(r), t, p);
          sum += (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
        }
        return Math.sqrt(sum / runs);
      };
      const both = spread(0, bandRuns(2)), second = spread(1, bandRuns(1));
      expect(second).toBeGreaterThan(0);
      expect(both).toBeGreaterThan(1.2 * second);
    }, 120_000);
  });
});
