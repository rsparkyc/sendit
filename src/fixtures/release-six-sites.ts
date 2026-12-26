/**
 * The missions as the last release of physics model 5 had them (six real launch sites;
 * core/fixtures/frozen/mission-data-six-sites.json: that release's core/data/mission-data.json). The answers frozen for it
 * (engine-full-six-sites.json, lambda-parity-six-sites.json, src/fixtures/core-check-six-sites.json) are for these missions,
 * as release5.ts's are for its own. Never change it.
 */
import text from '../../core/fixtures/frozen/mission-data-six-sites.json?raw';
import type { CompleteMission } from '../mission/objectives';

export const SIX_SITES_DATA: string = text;
export const SIX_SITES_MODEL = 5;
export const SIX_SITES_CAMPAIGN = (JSON.parse(text) as { campaign: readonly CompleteMission[] }).campaign;
