/**
 * Launch sites per campaign mission: for every site of the launch-site table
 * (data/launch-sites.json), whether the mission is offered from it, with that
 * site's reference solution (total delta-v, m/s, of which the ascent; mission
 * time, s) and limits, or why not. Plain data, shown by the game and the
 * leaderboard.
 *
 * WHERE THE NUMBERS COME FROM (physics model 6: with its burn errors and its finer gravity of the Moon and the inner planets). Each offered
 * (mission, site) pair was solved on the mission's launch vehicle with the
 * planning aids (test/campaign-solve.test.ts, scripts/solve-campaign.sh: parking
 * altitude chosen with the ascent model, the departure flown by the upper
 * stage and split across a separation when it runs short). The plans are kept
 * in test/fixtures/campaign-solutions.json and flown by
 * test/mission-campaign-sites.test.ts (interplanetary ones with SLOW=1). Each
 * mission's par is its best site's reference (parSite; plane-change: the Cape,
 * its subject). References are evidence that the mission is achievable from
 * the site, not optima: they drop the upper stage ten minutes after the
 * departure with what it has left, which a player may use.
 *
 * LIMITS per site, from that site's reference: delta-v = ascent + flight x
 * 1.08, rounded up to 10 m/s (the three sample missions: their original ratio
 * of limit to par, on the flight); time x 1.25 rounded up to 10 minutes near
 * Earth, x 1.15 rounded up to the day for interplanetary missions (the samples
 * keep their flat time limits); never above the mission's maxDuration.
 *
 * NOT OFFERED. A mission's file names the sites it is not offered from, and why
 * (launch.notOffered). The rule used for each mission's limits is there too
 * (limits). The loader refuses a file that no longer agrees with this table.
 *
 * GENERATED: CAMPAIGN_SITES is written by scripts/gen-campaign-sites.py. Its
 * helpers below take a mission's rows.
 */
import type { SiteOption } from './objectives';

const DAY = 86400;
const HOUR = 3600;

export const CAMPAIGN_SITES: Readonly<Record<string, readonly SiteOption[]>> = {
  'plane-change': [
    { site: 'cape-canaveral', offered: true, deltaV: 10076.1, ascentDeltaV: 9295.0, time: 25252, maxDeltaV: 10140, maxTime: 31800 },
    { site: 'vandenberg', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'kourou', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'baikonur', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'tanegashima', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'mahia', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
  ],
  'geo-from-leo': [
    { site: 'cape-canaveral', offered: true, deltaV: 13744.6, ascentDeltaV: 9362.3, time: 302493, maxDeltaV: 14380, maxTime: 6 * DAY },
    { site: 'vandenberg', offered: false, reason: 'its corridor’s lowest inclination is about 63°: removing that takes all that the Ariane’s upper stage and the satellite carry together, or more' },
    { site: 'kourou', offered: true, deltaV: 13302.1, ascentDeltaV: 9297.6, time: 282366, maxDeltaV: 13890, maxTime: 6 * DAY },
    { site: 'baikonur', offered: true, deltaV: 14287.3, ascentDeltaV: 9504.5, time: 383009, maxDeltaV: 14980, maxTime: 6 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 13783.1, ascentDeltaV: 9370.8, time: 323692, maxDeltaV: 14430, maxTime: 6 * DAY },
    { site: 'mahia', offered: true, deltaV: 14086.9, ascentDeltaV: 9423.4, time: 280982, maxDeltaV: 14770, maxTime: 6 * DAY },
  ],
  'geo-from-leo.comsat': [
    { site: 'cape-canaveral', offered: true, deltaV: 13230.9, ascentDeltaV: 8967.8, time: 472767, maxDeltaV: 13580, maxTime: 591000 },
    { site: 'vandenberg', offered: false, reason: 'its corridor’s lowest inclination is about 63°: removing that at geostationary height takes about 2.8 km/s, more than the satellite carries' },
    { site: 'kourou', offered: true, deltaV: 12857.9, ascentDeltaV: 8908.1, time: 419996, maxDeltaV: 13180, maxTime: 525000 },
    { site: 'baikonur', offered: true, deltaV: 13920.3, ascentDeltaV: 9099.4, time: 418666, maxDeltaV: 14310, maxTime: 523800 },
    { site: 'tanegashima', offered: true, deltaV: 13276.0, ascentDeltaV: 8977.1, time: 468909, maxDeltaV: 13620, maxTime: 586200 },
    { site: 'mahia', offered: true, deltaV: 13534.0, ascentDeltaV: 9023.0, time: 423194, maxDeltaV: 13900, maxTime: 529200 },
  ],
  'earth-escape': [
    { site: 'cape-canaveral', offered: true, deltaV: 12665.2, ascentDeltaV: 9010.2, time: 223565, maxDeltaV: 12960, maxTime: 279600 },
    { site: 'vandenberg', offered: true, deltaV: 12915.2, ascentDeltaV: 9250.9, time: 158551, maxDeltaV: 13210, maxTime: 198600 },
    { site: 'kourou', offered: true, deltaV: 12614.2, ascentDeltaV: 8951.1, time: 259811, maxDeltaV: 12910, maxTime: 325200 },
    { site: 'baikonur', offered: true, deltaV: 12814.6, ascentDeltaV: 9147.2, time: 177385, maxDeltaV: 13110, maxTime: 222000 },
    { site: 'tanegashima', offered: true, deltaV: 12684.4, ascentDeltaV: 9020.9, time: 218524, maxDeltaV: 12980, maxTime: 273600 },
    { site: 'mahia', offered: true, deltaV: 12780.6, ascentDeltaV: 9063.5, time: 201285, maxDeltaV: 13080, maxTime: 252000 },
  ],
  'lunar-flyby': [
    { site: 'cape-canaveral', offered: true, deltaV: 12165.3, ascentDeltaV: 9023.9, time: 378374, maxDeltaV: 12500, maxTime: 7 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 12399.2, ascentDeltaV: 9244.7, time: 319455, maxDeltaV: 12740, maxTime: 7 * DAY },
    { site: 'kourou', offered: true, deltaV: 12167.6, ascentDeltaV: 9018.9, time: 392470, maxDeltaV: 12500, maxTime: 7 * DAY },
    { site: 'baikonur', offered: true, deltaV: 12290.7, ascentDeltaV: 9143.7, time: 315293, maxDeltaV: 12630, maxTime: 7 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 12192.9, ascentDeltaV: 9032.6, time: 312474, maxDeltaV: 12530, maxTime: 7 * DAY },
    { site: 'mahia', offered: true, deltaV: 12232.4, ascentDeltaV: 9079.6, time: 319541, maxDeltaV: 12570, maxTime: 7 * DAY },
  ],
  'lunar-free-return': [
    { site: 'cape-canaveral', offered: true, deltaV: 12188.4, ascentDeltaV: 9023.9, time: 621738, maxDeltaV: 12330, maxTime: 12 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 12397.9, ascentDeltaV: 9244.7, time: 747433, maxDeltaV: 12540, maxTime: 12 * DAY },
    { site: 'kourou', offered: true, deltaV: 12196.7, ascentDeltaV: 9018.9, time: 599419, maxDeltaV: 12330, maxTime: 12 * DAY },
    { site: 'baikonur', offered: true, deltaV: 12303.1, ascentDeltaV: 9143.7, time: 680705, maxDeltaV: 12440, maxTime: 12 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 12183.6, ascentDeltaV: 9032.6, time: 751518, maxDeltaV: 12320, maxTime: 12 * DAY },
    { site: 'mahia', offered: true, deltaV: 12236.9, ascentDeltaV: 9079.6, time: 594492, maxDeltaV: 12370, maxTime: 12 * DAY },
  ],
  'lunar-orbit': [
    { site: 'cape-canaveral', offered: true, deltaV: 13252.7, ascentDeltaV: 9329.0, time: 294014, maxDeltaV: 13570, maxTime: 367800 },
    { site: 'vandenberg', offered: true, deltaV: 13374.7, ascentDeltaV: 9563.7, time: 378420, maxDeltaV: 13680, maxTime: 473400 },
    { site: 'kourou', offered: true, deltaV: 13492.7, ascentDeltaV: 9323.6, time: 255215, maxDeltaV: 13830, maxTime: 319200 },
    { site: 'baikonur', offered: true, deltaV: 13265.0, ascentDeltaV: 9457.5, time: 367345, maxDeltaV: 13570, maxTime: 459600 },
    { site: 'tanegashima', offered: true, deltaV: 13137.3, ascentDeltaV: 9338.3, time: 368709, maxDeltaV: 13450, maxTime: 461400 },
    { site: 'mahia', offered: true, deltaV: 13159.5, ascentDeltaV: 9384.4, time: 354618, maxDeltaV: 13470, maxTime: 443400 },
  ],
  'venus-flyby': [
    { site: 'cape-canaveral', offered: true, deltaV: 13337.6, ascentDeltaV: 9679.2, time: 14900094, maxDeltaV: 13640, maxTime: 199 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 13920.0, ascentDeltaV: 10095.7, time: 14872387, maxDeltaV: 14230, maxTime: 198 * DAY },
    { site: 'kourou', offered: true, deltaV: 13348.0, ascentDeltaV: 9681.9, time: 14934558, maxDeltaV: 13650, maxTime: 199 * DAY },
    { site: 'baikonur', offered: true, deltaV: 13728.7, ascentDeltaV: 9855.3, time: 14945909, maxDeltaV: 14040, maxTime: 199 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 13287.9, ascentDeltaV: 9637.8, time: 14874699, maxDeltaV: 13580, maxTime: 198 * DAY },
    { site: 'mahia', offered: true, deltaV: 13383.0, ascentDeltaV: 9696.7, time: 14922731, maxDeltaV: 13680, maxTime: 199 * DAY },
  ],
  'mars-flyby': [
    { site: 'cape-canaveral', offered: true, deltaV: 12662.3, ascentDeltaV: 9009.0, time: 27331504, maxDeltaV: 12960, maxTime: 364 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 13155.4, ascentDeltaV: 9229.0, time: 27376432, maxDeltaV: 13470, maxTime: 365 * DAY },
    { site: 'kourou', offered: true, deltaV: 12663.2, ascentDeltaV: 9011.8, time: 27359503, maxDeltaV: 12960, maxTime: 365 * DAY },
    { site: 'baikonur', offered: true, deltaV: 12950.3, ascentDeltaV: 9131.8, time: 27356966, maxDeltaV: 13260, maxTime: 365 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 12708.8, ascentDeltaV: 9017.6, time: 27365939, maxDeltaV: 13010, maxTime: 365 * DAY },
    { site: 'mahia', offered: true, deltaV: 12773.0, ascentDeltaV: 9064.4, time: 27340108, maxDeltaV: 13070, maxTime: 364 * DAY },
  ],
  'mars-orbit': [
    { site: 'cape-canaveral', offered: true, deltaV: 13901.9, ascentDeltaV: 9010.1, time: 26068511, maxDeltaV: 14300, maxTime: 347 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 14362.1, ascentDeltaV: 9231.4, time: 26121899, maxDeltaV: 14780, maxTime: 348 * DAY },
    { site: 'kourou', offered: true, deltaV: 13944.9, ascentDeltaV: 9013.0, time: 26099782, maxDeltaV: 14340, maxTime: 348 * DAY },
    { site: 'baikonur', offered: true, deltaV: 14230.3, ascentDeltaV: 9135.5, time: 26107068, maxDeltaV: 14640, maxTime: 348 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 14055.9, ascentDeltaV: 9019.6, time: 26110140, maxDeltaV: 14460, maxTime: 348 * DAY },
    { site: 'mahia', offered: true, deltaV: 14033.9, ascentDeltaV: 9065.2, time: 26078236, maxDeltaV: 14440, maxTime: 348 * DAY },
  ],
  'venus-to-mercury': [
    { site: 'cape-canaveral', offered: true, deltaV: 13691.8, ascentDeltaV: 9436.4, time: 25984044, maxDeltaV: 14040, maxTime: 346 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 13922.3, ascentDeltaV: 9755.1, time: 25991898, maxDeltaV: 14260, maxTime: 346 * DAY },
    { site: 'kourou', offered: true, deltaV: 13591.5, ascentDeltaV: 9400.2, time: 26020072, maxDeltaV: 13930, maxTime: 347 * DAY },
    { site: 'baikonur', offered: true, deltaV: 13803.7, ascentDeltaV: 9641.9, time: 25975350, maxDeltaV: 14140, maxTime: 346 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 13614.8, ascentDeltaV: 9452.1, time: 25972102, maxDeltaV: 13950, maxTime: 346 * DAY },
    { site: 'mahia', offered: true, deltaV: 13737.0, ascentDeltaV: 9522.8, time: 25999968, maxDeltaV: 14080, maxTime: 347 * DAY },
  ],
  'solar-escape': [
    { site: 'cape-canaveral', offered: true, deltaV: 16473.1, ascentDeltaV: 9351.1, time: 71779226, maxDeltaV: 17050, maxTime: 956 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 16670.5, ascentDeltaV: 9576.8, time: 71774032, maxDeltaV: 17240, maxTime: 956 * DAY },
    { site: 'kourou', offered: true, deltaV: 16471.5, ascentDeltaV: 9352.7, time: 71726933, maxDeltaV: 17050, maxTime: 955 * DAY },
    { site: 'baikonur', offered: true, deltaV: 16573.0, ascentDeltaV: 9472.6, time: 71754379, maxDeltaV: 17150, maxTime: 956 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 16468.4, ascentDeltaV: 9348.7, time: 71745635, maxDeltaV: 17040, maxTime: 955 * DAY },
    { site: 'mahia', offered: true, deltaV: 16495.4, ascentDeltaV: 9390.1, time: 71721931, maxDeltaV: 17070, maxTime: 955 * DAY },
  ],
  'jupiter-saturn': [
    { site: 'cape-canaveral', offered: true, deltaV: 16540.9, ascentDeltaV: 9335.8, time: 201718541, maxDeltaV: 17120, maxTime: 2685 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 16720.8, ascentDeltaV: 9577.1, time: 201736101, maxDeltaV: 17300, maxTime: 2686 * DAY },
    { site: 'kourou', offered: true, deltaV: 16437.8, ascentDeltaV: 9269.2, time: 201665547, maxDeltaV: 17020, maxTime: 2685 * DAY },
    { site: 'baikonur', offered: true, deltaV: 16650.2, ascentDeltaV: 9469.3, time: 201627662, maxDeltaV: 17230, maxTime: 2684 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 16527.0, ascentDeltaV: 9345.7, time: 201674488, maxDeltaV: 17110, maxTime: 2685 * DAY },
    { site: 'mahia', offered: true, deltaV: 16572.8, ascentDeltaV: 9393.0, time: 201676875, maxDeltaV: 17150, maxTime: 2685 * DAY },
  ],
};

/**
 * The par site of a campaign mission: the offered site whose reference
 * solution has the lowest total delta-v (ties: the earlier in the table).
 * Missions open there and score against its reference, so PAR_SCORE means
 * matching the best known launch from any site.
 */
export function parSite(rows: readonly SiteOption[]): string {
  let best: { site: string; deltaV: number } | undefined;
  for (const o of rows) if (o.offered && (!best || o.deltaV < best.deltaV)) best = o;
  if (!best) throw new Error('no offered site');
  return best.site;
}

/**
 * Par scoring of a campaign mission: the reference solution from the given
 * site (its par site, parSite, unless the mission is about one site), delta-v
 * and time, weighted as the mission's file says (`scoring`; 1:1 by default).
 * One par for every site. The table's references are
 * already in the leaderboard's quantised units (core delta_v_key / time_key: delta-v
 * rounded up to 0.1 m/s, time up to the second), so the reference scores
 * exactly PAR_SCORE.
 */
export function sitePar(rows: readonly SiteOption[], site: string, weights: { deltaVWeight: number; timeWeight: number } = { deltaVWeight: 1, timeWeight: 1 }): { deltaVRef: number; deltaVWeight: number; timeRef: number; timeWeight: number } {
  const o = rows.find((s) => s.site === site);
  if (!o || !o.offered) throw new Error(`default site ${site} is not offered`);
  return { deltaVRef: o.deltaV, deltaVWeight: weights.deltaVWeight, timeRef: o.time, timeWeight: weights.timeWeight };
}

/** Offered site ids, in table order. */
export function offeredSites(rows: readonly SiteOption[]): string[] {
  return rows.filter((s) => s.offered).map((s) => s.site);
}

/** Loosest offered limits of a campaign mission (its max-delta-v / max-time objectives). */
export function loosestLimits(rows: readonly SiteOption[]): { maxDeltaV: number; maxTime: number } {
  let maxDeltaV = 0;
  let maxTime = 0;
  for (const s of rows) {
    if (!s.offered) continue;
    maxDeltaV = Math.max(maxDeltaV, s.maxDeltaV);
    maxTime = Math.max(maxTime, s.maxTime);
  }
  return { maxDeltaV, maxTime };
}
