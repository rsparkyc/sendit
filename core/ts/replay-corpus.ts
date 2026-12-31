/**
 * The replay corpus shared by core/ts/engine-full.vec.ts and
 * core/ts/plan-validation.vec.ts: every campaign reference plan (mission x
 * offered site), the pinned model-2 and staged fixtures, state starts, and
 * perturbed variants of the Earth-Moon references. All of it is as the release of
 * physics model 3 had it (src/fixtures/release3.ts, campaign-solutions-model3.json),
 * which the frozen results are for; the campaign as it is now is
 * currentCorpus, and as earlier releases of model 5 had it release5Corpus, highApogeeCorpus and sixSitesCorpus, and of model 6 release6Corpus. `mission` is set for the
 * plans flown for a campaign mission (references and their perturbations).
 *
 * Plans only: the replay options each case was once recorded with (sphere
 * lists, step and event limits) went with the vectors that read them
 * (export-replay.vec.ts); the engine derives a replay's options from the
 * mission (or the sandbox's, core/src/mission/sandbox.rs) itself. Case names
 * are kept as they were, since vectors are keyed by them.
 */
import { CAMPAIGN } from '../../src/mission/campaign';
import { initialMissionPlan } from '../../src/mission/objectives';
import { makePlan, type MissionPlan } from '../../src/mission/plan';
import type { CompleteMission } from '../../src/mission/objectives';
import { PHYSICS_MODEL } from '../../src/mission/world';
import { flownSolution, SOLUTIONS, SOLUTIONS_HIGH_APOGEE, SOLUTIONS_MODEL3, SOLUTIONS_MODEL5, SOLUTIONS_MODEL6, SOLUTIONS_SIX_SITES, solutionPlan } from '../../test/helpers/campaign-solutions';
import { RELEASE3_CAMPAIGN, RELEASE3_MODEL } from '../../src/fixtures/release3';
import { RELEASE5_CAMPAIGN, RELEASE5_MODEL } from '../../src/fixtures/release5';
import { HIGH_APOGEE_CAMPAIGN, HIGH_APOGEE_MODEL } from '../../src/fixtures/release-high-apogee';
import { RELEASE6_CAMPAIGN, RELEASE6_MODEL } from '../../src/fixtures/release6';
import { SIX_SITES_CAMPAIGN, SIX_SITES_MODEL } from '../../src/fixtures/release-six-sites';
import * as STAGED from '../../src/fixtures/staged-replay';
import * as M2 from '../../src/fixtures/model2-replay';

/** The model these plans were recorded with (burn errors from a hash of each burn): the frozen results are for it. Model 4's are in src/fixtures/seeded-replay.ts. */
export const CORPUS_MODEL = RELEASE3_MODEL;

export interface CorpusCase {
  readonly name: string;
  readonly plan: MissionPlan;
  readonly mission?: CompleteMission;
  /** A campaign reference plan (mission x offered site), unperturbed. */
  readonly reference?: boolean;
}

export function replayCorpus(fp: string): CorpusCase[] {
  const out: CorpusCase[] = [];
  const run = (name: string, plan: MissionPlan, mission?: CompleteMission, reference?: boolean) => out.push({ name, plan: { ...plan, model: CORPUS_MODEL }, mission, reference });

  // The pinned fixtures (model2-nospheres was the same plan without the sandbox's spheres).
  run('model2', makePlan({ ...M2.PLAN, data: fp }));
  run('staged', makePlan({ ...STAGED.PLAN, data: fp }));
  run('model2-nospheres', makePlan({ ...M2.PLAN, data: fp }));

  // State starts (format 1): a LEO orbit with inertial and orbital burns, an
  // orbital-frame burn with zero velocity relative to its body (physics-error),
  // a start inside the Earth, and an unknown frame body.
  const sc = { wetMass: 1000, dryMass: 500, engines: [{ thrust: 1000, isp: 300 }] };
  const leo = { kind: 'state' as const, center: 'earth', state: [7e6, 0, 0, 0, 7546, 0] as [number, number, number, number, number, number] };
  run('state-leo', makePlan({ data: fp, epoch: 3e8, duration: 20000, rtol: 1e-10, start: leo, spacecraft: sc,
    burns: [{ start: 1000, duration: 100, engine: 0, direction: [0, 1, 0.2], frame: { kind: 'inertial' } }, { start: 5000, duration: 300, engine: 0, direction: [-1, 0, 0], frame: { kind: 'orbital', body: 'earth' } }] }));
  run('state-degenerate', makePlan({ data: fp, epoch: 3e8, duration: 1000, rtol: 1e-10, start: { ...leo, state: [7e6, 0, 0, 0, 0, 0] }, spacecraft: sc,
    burns: [{ start: 0, duration: 10, engine: 0, direction: [1, 0, 0], frame: { kind: 'orbital', body: 'earth' } }] }));
  run('state-inside', makePlan({ data: fp, epoch: 3e8, duration: 1000, rtol: 1e-10, start: { ...leo, state: [6e6, 0, 0, 0, 7000, 0] }, spacecraft: sc, burns: [] }));
  run('state-atm', makePlan({ data: fp, epoch: 3e8, duration: 1000, rtol: 1e-10, start: { ...leo, state: [6.45e6, 0, 0, 0, 7800, 0] }, spacecraft: sc, burns: [] }));

  for (const m of RELEASE3_CAMPAIGN) {
    const sols = SOLUTIONS_MODEL3[m.id] ?? {};
    for (const site of Object.keys(sols)) {
      const base = solutionPlan(m, site, fp, SOLUTIONS_MODEL3);
      run(`${m.id}/${site}`, base, m, true);
      // Perturbations only for the Earth-Moon references (short flights).
      if (base.duration > 20 * 86400) continue;
      const b0 = base.burns[0];
      run(`${m.id}/${site}/shift`, { ...base, burns: base.burns.map((b) => ({ ...b, start: b.start + 60 })) }, m);
      run(`${m.id}/${site}/short`, { ...base, burns: [{ ...b0, duration: b0.duration * 0.5 }, ...base.burns.slice(1)] }, m);
      const deorbit = { ...base, duration: Math.min(base.duration, 86400), burns: [{ ...b0, duration: b0.duration * 0.4, direction: [-1, 0, 0] as [number, number, number], frame: { kind: 'orbital' as const, body: 'earth' } }] };
      run(`${m.id}/${site}/deorbit`, deorbit, m);
      if (site === Object.keys(sols)[0]) {
        // These once differed from the reference only in their replay options.
        run(`${m.id}/${site}/deorbit-noatm`, deorbit, m);
        run(`${m.id}/${site}/watch`, base, m);
        run(`${m.id}/${site}/steps`, base, m);
        run(`${m.id}/${site}/events`, base, m);
        run(`${m.id}/${site}/sep-early`, { ...base, separations: (base.separations ?? []).map((x) => ({ time: x.time - 100 })) }, m);
        run(`${m.id}/${site}/version`, { ...base, data: '00000000' }, m);
        run(`${m.id}/${site}/version-ok`, { ...base, data: '00000000' }, m);
        run(`${m.id}/${site}/badsphere`, base, m);
        run(`${m.id}/${site}/badbody`, base, m);
      }
    }
  }
  return out;
}

/** A campaign's every reference, flown to its end with its errors, and every mission's initial plan. */
const campaignCorpus = (campaign: readonly CompleteMission[], table: typeof SOLUTIONS, model: number, fp: string): CorpusCase[] =>
  campaign.flatMap((mission): CorpusCase[] => [
    ...Object.keys(table[mission.id] ?? {}).map((site) => ({ name: `${mission.id}/${site}`, plan: flownSolution(mission, site, fp, table), mission, reference: true })),
    { name: `${mission.id}/initial`, plan: { ...initialMissionPlan(mission, fp), model }, mission },
  ]);

/** The campaign as it is now. */
export const currentCorpus = (fp: string): CorpusCase[] => campaignCorpus(CAMPAIGN, SOLUTIONS, PHYSICS_MODEL, fp);
/** The campaign as physics model 5 was released with it (src/fixtures/release5.ts): fly it on that release's data. */
export const release5Corpus = (fp: string): CorpusCase[] => campaignCorpus(RELEASE5_CAMPAIGN, SOLUTIONS_MODEL5, RELEASE5_MODEL, fp);
/** The campaign of the release after it (src/fixtures/release-high-apogee.ts): on that release's data too. */
export const highApogeeCorpus = (fp: string): CorpusCase[] => campaignCorpus(HIGH_APOGEE_CAMPAIGN, SOLUTIONS_HIGH_APOGEE, HIGH_APOGEE_MODEL, fp);
/** The campaign of the last release of model 5 (src/fixtures/release-six-sites.ts): likewise. */
export const sixSitesCorpus = (fp: string): CorpusCase[] => campaignCorpus(SIX_SITES_CAMPAIGN, SOLUTIONS_SIX_SITES, SIX_SITES_MODEL, fp);
/** The campaign of physics model 6 (src/fixtures/release6.ts): likewise. */
export const release6Corpus = (fp: string): CorpusCase[] => campaignCorpus(RELEASE6_CAMPAIGN, SOLUTIONS_MODEL6, RELEASE6_MODEL, fp);
