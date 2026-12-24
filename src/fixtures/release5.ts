/**
 * The missions as the release of physics model 5 had them (core/fixtures/frozen/mission-data-model5.json: that release's
 * core/data/mission-data.json), with the equatorial reference launch site that the next release removed. The answers frozen
 * for that release (engine-full-model5.json, lambda-parity-model5.json, src/fixtures/core-check-model5.json) are for these
 * missions, as release3.ts's are for model 3's: the core flies them on this data. Never change it.
 */
import text from '../../core/fixtures/frozen/mission-data-model5.json?raw';
import type { CompleteMission } from '../mission/objectives';

export const RELEASE5_DATA: string = text;
export const RELEASE5_MODEL = 5;
export const RELEASE5_CAMPAIGN = (JSON.parse(text) as { campaign: readonly CompleteMission[] }).campaign;
