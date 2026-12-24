/**
 * The missions as the release of physics model 3 had them (core/fixtures/frozen/mission-data-model3.json: that release's
 * core/data/mission-data.json, with the limits, par and versions of its campaign). The answers frozen before the
 * campaign was solved again for model 5 (core/fixtures/frozen, src/fixtures/core-check.json) are for these missions:
 * the core flies them on this data (CoreEngine.create, the MISSION_DATA of the native verifier). Never change it.
 */
import text from '../../core/fixtures/frozen/mission-data-model3.json?raw';
import type { CompleteMission } from '../mission/objectives';

export const RELEASE3_DATA: string = text;
export const RELEASE3_MODEL = 3;
export const RELEASE3_CAMPAIGN = (JSON.parse(text) as { campaign: readonly CompleteMission[] }).campaign;
