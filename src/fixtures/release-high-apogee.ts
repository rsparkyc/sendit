/**
 * The missions as the release after model 5's had them (geostationary by way of a higher apogee, geo-from-leo 7;
 * core/fixtures/frozen/mission-data-high-apogee.json: that release's core/data/mission-data.json). It was the last with the
 * equatorial reference launch site. The answers frozen for it (engine-full-high-apogee.json, lambda-parity-high-apogee.json,
 * src/fixtures/core-check-high-apogee.json) are for these missions, as release5.ts's are for its own. Never change it.
 */
import text from '../../core/fixtures/frozen/mission-data-high-apogee.json?raw';
import type { CompleteMission } from '../mission/objectives';

export const HIGH_APOGEE_DATA: string = text;
export const HIGH_APOGEE_MODEL = 5;
export const HIGH_APOGEE_CAMPAIGN = (JSON.parse(text) as { campaign: readonly CompleteMission[] }).campaign;
