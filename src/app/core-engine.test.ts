import { describe, expect, it } from 'vitest';
import { CAMPAIGN, initialMissionPlan, makePlan, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { loadTestCore } from './core-test-module';
import { canonicalDigest } from '../fixtures/canonical';
import frozen from '../fixtures/core-check.json';
import { solutionPlan } from '../../test/helpers/campaign-solutions';
import { bandRuns, positionAt } from './ahead';
import * as M2 from '../fixtures/model2-replay';
import * as STAGED from '../fixtures/staged-replay';

// The Rust core as the replay engine (Node, wasm). Skipped without a module (core-test-module.ts);
// core/scripts/test.sh runs it with CORE_WASM for the scalar and the SIMD module.
const engine = await loadTestCore();

/** The check page's cases (src/check/core-worker.ts), pinned in src/fixtures/core-check.json. */
export function checkCases(fp: string): { name: string; plan: MissionPlan; missionId: string }[] {
  return [
    { name: 'model2 (sandbox)', plan: makePlan({ ...M2.PLAN, data: fp }), missionId: 'sandbox' },
    { name: 'staged (sandbox)', plan: makePlan({ ...STAGED.PLAN, data: fp }), missionId: 'sandbox' },
    ...CAMPAIGN.filter((m) => m.maxDuration <= 12 * 86400).map((m) => ({ name: `${m.id} initial plan`, plan: initialMissionPlan(m, fp), missionId: m.id })),
  ];
}

describe.skipIf(!engine)('the Rust core as the replay engine (Node, wasm)', () => {
  it('flies the pinned fixtures and short campaign plans to the frozen V8 results, bit for bit', async () => {
    expect(frozen.data).toBe(WORLD_FINGERPRINT);
    const cases = checkCases(WORLD_FINGERPRINT);
    expect(cases.map((c) => c.name)).toEqual(Object.keys(frozen.cases));
    for (const c of cases) {
      const def = CAMPAIGN.find((m) => m.id === c.missionId) ?? null;
      const want = frozen.cases[c.name as keyof typeof frozen.cases];
      const full = engine!.replayFull(c.plan, c.missionId, def, 6);
      expect(full.result.digest, c.name).toBe(want.digest);
      // The whole ReplayResult, Evaluation and every sample (src/fixtures/canonical.ts).
      expect(await canonicalDigest({ result: full.result, evaluation: full.evaluation, samples: full.samples }), c.name).toBe(want.full);
      // The plain replay call agrees with the full one.
      const plain = engine!.replay(c.plan, c.missionId, 6);
      expect(plain.digest).toBe(want.digest);
      expect(Array.from(plain.samples)).toEqual(Array.from(full.samples));
    }
    expect(frozen.cases['model2 (sandbox)'].digest).toBe(M2.DIGEST);
    expect(frozen.cases['staged (sandbox)'].digest).toBe(STAGED.DIGEST);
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
        const edited = makePlan({ ...c.plan, burns });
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

  describe('what is ahead of the time cursor (#203)', () => {
    const S = 8;
    const def = CAMPAIGN.find((m) => m.id === 'lunar-flyby')!;
    const plan = solutionPlan(def, 'cape-canaveral', WORLD_FINGERPRINT);
    const start = (k: number) => plan.epoch + plan.burns[k].start;
    const cutoff = (k: number) => start(k) + plan.burns[k].duration;
    const upTo = (x: Float64Array, t: number) => { let n = 0; while (n < x.length && x[n] < t) n += S; return Array.from(x.subarray(0, n)); };
    const full = (from: number | null) => {
      engine!.setExactFrom(from);
      try { return engine!.replayFull(plan, def.id, def, 6); } finally { engine!.setExactFrom(null); }
    };

    it('the planned flight is the scored one up to the first burn ahead, bit for bit, and the scored one is untouched', () => {
      expect(plan.burns.length).toBeGreaterThanOrEqual(2);
      const actual = full(null);
      for (let k = 0; k <= plan.burns.length; k++) {
        const planned = full(k);
        const same = k < plan.burns.length ? start(k) : Infinity;
        const a = upTo(actual.samples, same);
        expect(a.length, `k ${k}`).toBeGreaterThan(0);
        expect(upTo(planned.samples, same), `k ${k}`).toEqual(a);
        if (k < plan.burns.length) expect(planned.result.digest).not.toBe(actual.result.digest);
        else expect(planned.result.digest).toBe(actual.result.digest);
      }
      expect(full(null).result.digest).toBe(actual.result.digest);
    }, 120_000);

    it('the coast leaves out the burns ahead; the band’s center run is the planned flight', () => {
      const planned = full(1);
      const end = cutoff(1) + 3600;
      const coast = engine!.coast(plan, 1, end + 5 * 86400, 1e5, 8)!;
      expect(coast[coast.length - 1], 'mass: burn 2 not flown').toBeGreaterThan(planned.samples[planned.samples.length - 1]);
      const p = [0, 0, 0], q = [0, 0, 0];
      const apart = (x: Float64Array, t: number) => { positionAt(x, t, p); positionAt(planned.samples, t, q); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
      expect(apart(coast, start(1)), 'at ignition').toBeLessThan(1);
      expect(apart(coast, end)).toBeGreaterThan(1000);
      expect(apart(engine!.cone(plan, 1, 8, end + 5 * 86400, 1e5, 8, 8)!, end)).toBeLessThan(1);
    }, 120_000);

    it('the band compounds: past burn 2 it holds burn 1’s error carried on plus burn 2’s own; a burn behind the cursor adds none', () => {
      const t = start(2) - 60;
      /** Root mean square distance (m) of the runs from their center at t. */
      const spread = (k: number, runs: number) => {
        full(k);
        const p = [0, 0, 0], q = [0, 0, 0];
        // Flown past t: the samples stop at the last step before the end asked for.
        const fly = (r: number) => engine!.cone(plan, k, r, start(2), 1e5, 8, runs)!;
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

    it('resumes from the planned flight’s states after the scored replay that follows it', () => {
      full(1);
      const want = Array.from(engine!.cone(plan, 1, 3, cutoff(1) + 600, 1e5)!);
      engine!.holdSnapshots(true);
      full(null);
      engine!.holdSnapshots(false);
      expect(Array.from(engine!.cone(plan, 1, 3, cutoff(1) + 600, 1e5)!)).toEqual(want);
    }, 120_000);
  });
});
