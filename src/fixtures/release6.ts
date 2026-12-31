/**
 * The missions as the release of physics model 6 had them (finer gravity; core/fixtures/frozen/mission-data-model6.json: that
 * release's core/data/mission-data.json). The answers frozen for it (engine-full-model6.json, lambda-parity-model6.json,
 * src/fixtures/core-check-model6.json) are for these missions, as release5.ts's are for its own. Never change it.
 */
import text from '../../core/fixtures/frozen/mission-data-model6.json?raw';
import type { CompleteMission } from '../mission/objectives';

export const RELEASE6_DATA: string = text;
export const RELEASE6_MODEL = 6;
export const RELEASE6_CAMPAIGN = (JSON.parse(text) as { campaign: readonly CompleteMission[] }).campaign;
