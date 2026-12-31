/// <reference lib="webworker" />
/**
 * The Rust core (WebAssembly) in this browser against the results pinned on V8
 * (src/fixtures/core-check.json, frozen from the retired TypeScript engine):
 * each case is flown with the game's call (CoreEngine.replayFull) and compared
 * by its digest and by the SHA-256 of the whole ReplayResult, Evaluation and
 * every trajectory sample (src/fixtures/canonical.ts), so one differing bit
 * anywhere fails the case.
 *
 * Cases: the pinned model-2 and staged fixtures (sandbox spheres) and the
 * initial plan of every campaign mission of 12 days or less, as the release of
 * model 3 had them (release3.ts; mission options: their spheres, stopOnAtmosphere,
 * vehicle ascents); the seeded flights of models 4 and 5 (seeded-replay.ts,
 * model5-replay.ts); flights near the Moon and the inner planets in their finer gravity and near Jupiter's moons (model 6, model6-replay.ts); flights past and into Mars's moons (model 7, model7-replay.ts); and the campaign's references of 12 days or less
 * as model 5 was released with them (core-check-model5.json, release5.ts), as
 * the release after had them (core-check-high-apogee.json, release-high-apogee.ts), as the last release of model 5 had them
 * (core-check-six-sites.json, release-six-sites.ts), as model 6 had them (core-check-model6.json, release6.ts) and as they are now (core-check-model7.json).
 */
import { CoreEngine } from '../app/core-engine';
import { CAMPAIGN, decodePlan, makePlan, WORLD_FINGERPRINT } from '../app/mission-layer';
import { canonicalDigest } from '../fixtures/canonical';
import { checkCases, type CheckCase } from '../fixtures/check-cases';
import frozen from '../fixtures/core-check.json';
import frozen5 from '../fixtures/core-check-model5.json';
import frozenHigh from '../fixtures/core-check-high-apogee.json';
import frozenSix from '../fixtures/core-check-six-sites.json';
import frozen6 from '../fixtures/core-check-model6.json';
import frozenNow from '../fixtures/core-check-model7.json';
import * as REAL from '../fixtures/model5-replay';
import * as FINE from '../fixtures/model6-replay';
import * as MOONS from '../fixtures/model7-replay';
import { RELEASE3_CAMPAIGN, RELEASE3_DATA } from '../fixtures/release3';
import { HIGH_APOGEE_CAMPAIGN, HIGH_APOGEE_DATA } from '../fixtures/release-high-apogee';
import { RELEASE6_CAMPAIGN, RELEASE6_DATA } from '../fixtures/release6';
import { SIX_SITES_CAMPAIGN, SIX_SITES_DATA } from '../fixtures/release-six-sites';
import { RELEASE5_CAMPAIGN, RELEASE5_DATA } from '../fixtures/release5';
import * as SEEDED from '../fixtures/seeded-replay';
import { onCore } from './load-core';

export type { CoreCheckInput } from './load-core';

export interface CoreCase {
  name: string;
  /** The core's digest here, and the one pinned on V8. */
  coreDigest: string;
  pinned: string;
  /** What differs from the pinned results (null: bit-identical). */
  mismatch: string | null;
  samples: number;
  coreMs: number;
}

export interface CoreCheckResult {
  cases: CoreCase[];
  /** Wall time, ms: loading (module compile on the page, asset, engine), and all of it. */
  loadMs: number;
  totalMs: number;
  moduleBytes: number;
}

/** The check page's cases: those of src/fixtures/core-check.json, then the seeded flights with their own pins. */
function cases(fp: string): (CheckCase & { pin?: { digest: string; full: string }; release?: 'model5' | 'high-apogee' | 'six-sites' | 'model6' })[] {
  const pinnedPlans = (cs: Record<string, { missionId: string; plan: string; digest: string; full: string }>) =>
    Object.entries(cs).map(([name, c]) => ({ name, plan: decodePlan(c.plan), missionId: c.missionId, pin: { digest: c.digest, full: c.full } }));
  return [
    ...checkCases(fp),
    // Physics model 4: errors from the seeds in the plan (src/fixtures/seeded-replay.ts).
    { name: 'seeded, flown to the end', plan: { ...makePlan({ ...SEEDED.PLAN, data: fp }), model: SEEDED.MODEL }, missionId: 'sandbox', pin: { digest: SEEDED.DIGEST, full: SEEDED.FULL } },
    { name: 'seeded, burn 2 not fired', plan: { ...makePlan({ ...SEEDED.HALF_PLAN, data: fp }), model: SEEDED.MODEL }, missionId: 'sandbox', pin: { digest: SEEDED.HALF_DIGEST, full: SEEDED.HALF_FULL } },
    // Physics model 5: the errors of real engines (src/fixtures/model5-replay.ts).
    { name: 'model 5', plan: { ...makePlan({ ...REAL.PLAN, data: fp }), model: REAL.MODEL }, missionId: 'sandbox', pin: { digest: REAL.DIGEST, full: REAL.FULL } },
    { name: 'model 5, a solid last stage', plan: { ...makePlan({ ...REAL.SOLID_PLAN, data: fp }), model: REAL.MODEL }, missionId: 'sandbox', pin: { digest: REAL.SOLID_DIGEST, full: REAL.SOLID_FULL } },
    // Physics model 6: the finer gravity of the Moon and the inner planets, and the shapes of Jupiter's large moons (src/fixtures/model6-replay.ts).
    { name: 'model 6, low lunar orbit', plan: { ...makePlan({ ...FINE.LOW, data: fp }), model: FINE.MODEL }, missionId: 'sandbox', pin: { digest: FINE.LOW_DIGEST, full: FINE.LOW_FULL } },
    { name: 'model 6, eccentric lunar orbit', plan: { ...makePlan({ ...FINE.ECCENTRIC, data: fp }), model: FINE.MODEL }, missionId: 'sandbox', pin: { digest: FINE.ECCENTRIC_DIGEST, full: FINE.ECCENTRIC_FULL } },
    { name: 'model 6, low Europa orbit', plan: { ...makePlan({ ...FINE.EUROPA, data: fp }), model: FINE.MODEL }, missionId: 'sandbox', pin: { digest: FINE.EUROPA_DIGEST, full: FINE.EUROPA_FULL } },
    { name: 'model 6, away from Io', plan: { ...makePlan({ ...FINE.IO_ESCAPE, data: fp }), model: FINE.MODEL }, missionId: 'sandbox', pin: { digest: FINE.IO_ESCAPE_DIGEST, full: FINE.IO_ESCAPE_FULL } },
    ...Object.entries(FINE.PLANETS).map(([name, p]) => ({ name: `model 6, low ${name} orbit`, plan: { ...makePlan({ ...p.plan, data: fp }), model: FINE.MODEL }, missionId: 'sandbox', pin: { digest: p.digest, full: p.full } })),
    // Physics model 7: past and into Mars's moons, and away from Mars (src/fixtures/model7-replay.ts).
    ...Object.entries(MOONS.CASES).map(([name, p]) => ({ name: `model 7, ${name}`, plan: { ...makePlan({ ...p.plan, data: fp }), model: MOONS.MODEL }, missionId: 'sandbox', pin: { digest: p.digest, full: p.full } })),
    ...pinnedPlans(frozen5.cases).map((c) => ({ ...c, name: `${c.name}, model 5's release`, release: 'model5' as const })),
    ...pinnedPlans(frozenHigh.cases).map((c) => ({ ...c, name: `${c.name}, high apogee's release`, release: 'high-apogee' as const })),
    ...pinnedPlans(frozenSix.cases).map((c) => ({ ...c, name: `${c.name}, model 5's last release`, release: 'six-sites' as const })),
    ...pinnedPlans(frozen6.cases).map((c) => ({ ...c, name: `${c.name}, model 6's release`, release: 'model6' as const })),
    ...pinnedPlans(frozenNow.cases),
  ];
}

onCore(async (engine, { moduleBytes, compileMs, t0, module, asset }): Promise<CoreCheckResult> => {
  const loadMs = compileMs + performance.now() - t0;
  const pinned = frozen.cases as Record<string, { digest: string; full: string }>;
  const engine3 = await CoreEngine.create(module, asset, RELEASE3_DATA);
  const engine5 = await CoreEngine.create(module, asset, RELEASE5_DATA);
  const engineHigh = await CoreEngine.create(module, asset, HIGH_APOGEE_DATA);
  const engineSix = await CoreEngine.create(module, asset, SIX_SITES_DATA);
  const engine6 = await CoreEngine.create(module, asset, RELEASE6_DATA);
  const out: CoreCase[] = [];
  if (frozen.data !== WORLD_FINGERPRINT) throw new Error(`core-check.json was frozen for data ${frozen.data}, the app's is ${WORLD_FINGERPRINT}`);
  for (const c of cases(WORLD_FINGERPRINT)) {
    const want = c.pin ?? pinned[c.name];
    if (!want) throw new Error(`core-check.json has no case "${c.name}"`);
    const [on, missions] = c.release === 'model5' ? [engine5, RELEASE5_CAMPAIGN] : c.release === 'high-apogee' ? [engineHigh, HIGH_APOGEE_CAMPAIGN] : c.release === 'six-sites' ? [engineSix, SIX_SITES_CAMPAIGN] : c.release === 'model6' ? [engine6, RELEASE6_CAMPAIGN] : c.pin ? [engine, CAMPAIGN] : [engine3, RELEASE3_CAMPAIGN];
    const def = missions.find((m) => m.id === c.missionId) ?? null;
    const a = performance.now();
    const r = on.replayFull(c.plan, c.missionId, def, 6);
    const coreMs = performance.now() - a;
    const full = await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples });
    const mismatch = r.result.digest !== want.digest ? `digest ${r.result.digest}, V8 ${want.digest}` : full !== want.full ? `result, evaluation or samples differ (sha256 ${full.slice(0, 16)}, V8 ${want.full.slice(0, 16)})` : null;
    out.push({ name: c.name, coreDigest: r.result.digest, pinned: want.digest, mismatch, samples: r.samples.length / 8, coreMs });
  }
  return { cases: out, loadMs, totalMs: compileMs + performance.now() - t0, moduleBytes };
});
