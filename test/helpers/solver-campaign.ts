/**
 * The campaign as the solver's tools load it: src/mission/campaign.ts, except that a mission without
 * generated rows (or with rows that no longer match its file) gets provisional ones instead of being refused.
 * Without this a new mission could never be solved: its rows come from the solver, and nothing that imports
 * the campaign loads before it has them. Only for `vi.mock` of campaign.ts, in test/campaign-solve.test.ts
 * and core/ts/gen-data.vec.ts (DRAFT=1); the game always refuses such a mission.
 */
import { allSolverSettings, listMissions, resolveMissions, utcTdb } from '../../src/mission/mission-file';
import { MISSION_FILES } from '../../src/mission/mission-index';
import type { SolverSettings } from '../../src/mission/mission-solver';

const CAMPAIGN = resolveMissions(MISSION_FILES, { unsolved: 'provisional' });

/** What replaces campaign.ts: the same exports. */
export const solverCampaign = {
  CAMPAIGN,
  CAMPAIGN_LISTING: listMissions(MISSION_FILES),
  utcTdb,
  campaignMission: (id: string) => CAMPAIGN.find((m) => m.id === id),
} satisfies typeof import('../../src/mission/campaign');

/** Each mission's solver settings, by id. */
export const SETTINGS: ReadonlyMap<string, SolverSettings> = allSolverSettings(MISSION_FILES);
