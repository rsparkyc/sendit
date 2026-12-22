/** The cases pinned in src/fixtures/core-check.json, for the check page (src/check/core-worker.ts), src/app/core-engine.test.ts and scripts/add-frozen.sh. */
import { CAMPAIGN, initialMissionPlan, makePlan, type MissionPlan } from '../app/mission-layer';
import * as M2 from './model2-replay';
import * as STAGED from './staged-replay';

export interface CheckCase {
  name: string;
  plan: MissionPlan;
  missionId: string;
}

/** The pinned model-2 and staged fixtures (sandbox spheres) and the initial plan of every campaign mission of 12 days or less. */
export function checkCases(fp: string): CheckCase[] {
  // Frozen with physics model 3 (burn errors from a hash of each burn).
  const of3 = (plan: MissionPlan): MissionPlan => ({ ...plan, model: 3 });
  return [
    { name: 'model2 (sandbox)', plan: of3(makePlan({ ...M2.PLAN, data: fp })), missionId: 'sandbox' },
    { name: 'staged (sandbox)', plan: of3(makePlan({ ...STAGED.PLAN, data: fp })), missionId: 'sandbox' },
    ...CAMPAIGN.filter((m) => m.maxDuration <= 12 * 86400).map((m) => ({ name: `${m.id} initial plan`, plan: of3(initialMissionPlan(m, fp)), missionId: m.id })),
  ];
}
