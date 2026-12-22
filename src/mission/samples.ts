/**
 * The three original sample missions, picked from the campaign (campaign.ts;
 * written in data/missions/*.json). Their objectives are those of
 * the first version (test/mission-samples.test.ts flies them on simplified
 * worlds); as campaign missions they carry the
 * complete setup for the real ephemeris: a launch window from January 2027,
 * every launch site (campaign-sites.ts), and par-based scoring.
 *
 * Version 4 (launch vehicles): each flies a catalog launcher (rules.vehicle)
 * and the ascent is charged; scoring and the delta-v limits are on the total
 * delta-v (ascent + flight). geo-from-leo: a 10 t satellite on an Ariane 5
 * ECA, whose upper stage flies the transfer burn; the two lunar missions: a
 * 6.5 t probe on a Falcon 9, whose upper stage flies the injection. Each opens
 * at, and scores against, its best reference site (parSite); every offered
 * site has its own limits: ascent + flight x the mission's original ratio of
 * limit to par (geo 1.145, lunar flyby 1.105, free return 1.042, applied to
 * the flight only), and the original flat time limits (6, 7 and 12 days).
 * The reference plans live in test/fixtures/campaign-solutions.json.
 */
import { campaignMission } from './campaign';
import type { CompleteMission } from './objectives';

export const SAMPLE_MISSIONS: readonly CompleteMission[] = ['geo-from-leo', 'lunar-flyby', 'lunar-free-return'].map((id) => campaignMission(id)!);
