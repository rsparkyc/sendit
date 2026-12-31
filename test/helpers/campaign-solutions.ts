/**
 * The campaign's reference solutions, one per (mission, offered site), as
 * kept in test/fixtures/campaign-solutions.json (written from
 * test/campaign-solve.test.ts by scripts/gen-campaign-sites.py). The default site's
 * solution is the mission's par (test/mission-campaign.test.ts); the others
 * are the per-site references (test/mission-campaign-sites.test.ts). They
 * live only under test/, never in the mission definitions.
 */
import { launchToParams } from '../../src/mission/launch';
import type { CompleteMission } from '../../src/mission/objectives';
import { makePlan, type MissionPlan, type PlanBurn, type PlanSeparation } from '../../src/mission/plan';
import { PHYSICS_MODEL } from '../../src/mission/world';
import { flownToEnd } from './hash-seeds';
import data from '../fixtures/campaign-solutions.json' with { type: 'json' };
import model6 from '../fixtures/campaign-solutions-model6.json' with { type: 'json' };
import sixSites from '../fixtures/campaign-solutions-six-sites.json' with { type: 'json' };
import highApogee from '../fixtures/campaign-solutions-high-apogee.json' with { type: 'json' };
import model5 from '../fixtures/campaign-solutions-model5.json' with { type: 'json' };
import model3 from '../fixtures/campaign-solutions-model3.json' with { type: 'json' };
import model2 from '../fixtures/campaign-solutions-model2.json' with { type: 'json' };

export interface Solution {
  /** [liftoff TDB s, azimuth deg, parking altitude m]. */
  params: number[];
  duration: number;
  rtol: number;
  burns: PlanBurn[];
  separations: PlanSeparation[];
}

export const SOLUTIONS = data as unknown as Record<string, Record<string, Solution>>;
/** The references of physics model 6 (src/fixtures/release6.ts), flown without Mars's moons: frozen inputs of its answers. */
export const SOLUTIONS_MODEL6 = model6 as unknown as Record<string, Record<string, Solution>>;
/** The references of the last release of physics model 5 (src/fixtures/release-six-sites.ts), flown without the Moon's finer gravity: frozen inputs of its answers. */
export const SOLUTIONS_SIX_SITES = sixSites as unknown as Record<string, Record<string, Solution>>;
/** The references of the release after model 5's (src/fixtures/release-high-apogee.ts), the last with the equatorial reference launch site: frozen inputs of its answers. */
export const SOLUTIONS_HIGH_APOGEE = highApogee as unknown as Record<string, Record<string, Solution>>;
/** The references as physics model 5 was released with them: frozen inputs of that release's answers (core/ts/replay-corpus.ts). */
export const SOLUTIONS_MODEL5 = model5 as unknown as Record<string, Record<string, Solution>>;
/** The references of physics model 3, with trims for its errors: frozen inputs of the answers recorded with them (core/ts/release3.ts). */
export const SOLUTIONS_MODEL3 = model3 as unknown as Record<string, Record<string, Solution>>;
/**
 * The references as physics model 2 had them (before the trims for burn execution errors, issue #165): frozen
 * inputs of the parity vectors recorded against the retired TypeScript (core/ts/planner.vec.ts), which fly
 * them without execution errors (CoreEngine.setExact).
 */
export const SOLUTIONS_MODEL2 = model2 as unknown as Record<string, Record<string, Solution>>;

/** The solution's plan, not begun: a vehicle launch on the mission's vehicle. An older table's plans are of the model its answers were recorded with. */
export function solutionPlan(m: CompleteMission, site: string, fingerprint: string, table = SOLUTIONS): MissionPlan {
  const s = table[m.id]?.[site];
  if (!s) throw new Error(`no solution for ${m.id} from ${site}`);
  return { ...makePlan({
    data: fingerprint, epoch: s.params[0], duration: s.duration, rtol: s.rtol,
    start: { kind: 'launch', site, params: launchToParams({ mode: 'parking-orbit', siteId: site, launchTime: s.params[0], azimuthDeg: s.params[1], altitudeM: s.params[2] }), ascent: 'vehicle' },
    spacecraft: m.spacecraft, lowerStages: m.rules.vehicle!.lowerStages, burns: s.burns, separations: s.separations,
  }), model: table === SOLUTIONS ? PHYSICS_MODEL : table === SOLUTIONS_MODEL6 ? 6 : table === SOLUTIONS_MODEL5 || table === SOLUTIONS_HIGH_APOGEE || table === SOLUTIONS_SIX_SITES ? 5 : 3 };
}

/** The solution flown to its end, with the errors it was solved with (hash-seeds.ts): what is scored as par. */
export const flownSolution = (m: CompleteMission, site: string, fingerprint: string, table = SOLUTIONS): MissionPlan => flownToEnd(solutionPlan(m, site, fingerprint, table));

/** Default (par) site of a mission. */
export const defaultSite = (m: CompleteMission): string => (m.start.kind === 'launch' ? m.start.site : '');

/**
 * The delta-v margin rule (campaign.ts): the limit leaves `ratio - 1` of the
 * reference's FLIGHT delta-v on top of its whole delta-v (ascent + flight).
 */
export const flightMargin = (limit: number, total: number, ascent: number) => (limit - ascent) / (total - ascent) - 1;
