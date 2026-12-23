/**
 * Launch sites per campaign mission: for every site of the launch-site table
 * (data/launch-sites.json), whether the mission is offered from it, with that
 * site's reference solution (total delta-v, m/s, of which the ascent; mission
 * time, s) and limits, or why not. Plain data, shown by the game and the
 * leaderboard.
 *
 * WHERE THE NUMBERS COME FROM (version 4: launch vehicles). Each offered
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
    { site: 'cape-canaveral', offered: true, deltaV: 10094.6, ascentDeltaV: 9295.0, time: 25215, maxDeltaV: 10160, maxTime: 31800 },
    { site: 'vandenberg', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'kourou', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'baikonur', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'tanegashima', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'mahia', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
    { site: 'equator', offered: false, reason: 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit' },
  ],
  'geo-from-leo': [
    { site: 'cape-canaveral', offered: true, deltaV: 13747.0, ascentDeltaV: 9362.3, time: 301725, maxDeltaV: 14390, maxTime: 6 * DAY },
    { site: 'vandenberg', offered: false, reason: 'its corridor’s lowest inclination is about 56°: removing that at apogee costs more than the Ariane’s upper stage and the satellite carry together' },
    { site: 'kourou', offered: true, deltaV: 13305.3, ascentDeltaV: 9297.6, time: 319197, maxDeltaV: 13890, maxTime: 6 * DAY },
    { site: 'baikonur', offered: true, deltaV: 14505.6, ascentDeltaV: 9504.5, time: 297863, maxDeltaV: 15230, maxTime: 6 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 13786.0, ascentDeltaV: 9370.8, time: 324094, maxDeltaV: 14430, maxTime: 6 * DAY },
    { site: 'mahia', offered: true, deltaV: 14089.5, ascentDeltaV: 9423.4, time: 283468, maxDeltaV: 14770, maxTime: 6 * DAY },
    { site: 'equator', offered: true, deltaV: 13281.3, ascentDeltaV: 9295.7, time: 280561, maxDeltaV: 13860, maxTime: 6 * DAY },
  ],
  'geo-from-leo.comsat': [
    { site: 'cape-canaveral', offered: true, deltaV: 13232.6, ascentDeltaV: 8967.8, time: 471645, maxDeltaV: 13580, maxTime: 589800 },
    { site: 'vandenberg', offered: false, reason: 'its corridor’s lowest inclination is about 63°: removing that and circularizing takes about 2.8 km/s, more than the satellite carries' },
    { site: 'kourou', offered: true, deltaV: 12868.9, ascentDeltaV: 8908.1, time: 426542, maxDeltaV: 13190, maxTime: 533400 },
    { site: 'baikonur', offered: true, deltaV: 13925.0, ascentDeltaV: 9099.4, time: 419813, maxDeltaV: 14320, maxTime: 525000 },
    { site: 'tanegashima', offered: true, deltaV: 13299.3, ascentDeltaV: 8977.1, time: 469048, maxDeltaV: 13650, maxTime: 586800 },
    { site: 'mahia', offered: true, deltaV: 13534.3, ascentDeltaV: 9023.0, time: 462515, maxDeltaV: 13900, maxTime: 578400 },
    { site: 'equator', offered: true, deltaV: 12851.9, ascentDeltaV: 8905.9, time: 428284, maxDeltaV: 13170, maxTime: 535800 },
  ],
  'earth-escape': [
    { site: 'cape-canaveral', offered: true, deltaV: 12957.2, ascentDeltaV: 9010.2, time: 223565, maxDeltaV: 13280, maxTime: 279600 },
    { site: 'vandenberg', offered: true, deltaV: 12908.2, ascentDeltaV: 9250.9, time: 158551, maxDeltaV: 13210, maxTime: 198600 },
    { site: 'kourou', offered: true, deltaV: 12602.3, ascentDeltaV: 8951.1, time: 259811, maxDeltaV: 12900, maxTime: 325200 },
    { site: 'baikonur', offered: true, deltaV: 12801.1, ascentDeltaV: 9147.2, time: 177385, maxDeltaV: 13100, maxTime: 222000 },
    { site: 'tanegashima', offered: true, deltaV: 12795.4, ascentDeltaV: 9020.9, time: 218525, maxDeltaV: 13100, maxTime: 273600 },
    { site: 'mahia', offered: true, deltaV: 13001.2, ascentDeltaV: 9063.5, time: 201285, maxDeltaV: 13320, maxTime: 252000 },
    { site: 'equator', offered: true, deltaV: 12683.3, ascentDeltaV: 8948.7, time: 261698, maxDeltaV: 12990, maxTime: 327600 },
  ],
  'lunar-flyby': [
    { site: 'cape-canaveral', offered: true, deltaV: 12189.7, ascentDeltaV: 9023.9, time: 378383, maxDeltaV: 12530, maxTime: 7 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 12438.2, ascentDeltaV: 9244.7, time: 319447, maxDeltaV: 12780, maxTime: 7 * DAY },
    { site: 'kourou', offered: true, deltaV: 12252.5, ascentDeltaV: 9018.9, time: 392478, maxDeltaV: 12600, maxTime: 7 * DAY },
    { site: 'baikonur', offered: true, deltaV: 12292.7, ascentDeltaV: 9143.7, time: 315287, maxDeltaV: 12630, maxTime: 7 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 12292.0, ascentDeltaV: 9032.6, time: 312476, maxDeltaV: 12640, maxTime: 7 * DAY },
    { site: 'mahia', offered: true, deltaV: 12294.0, ascentDeltaV: 9079.6, time: 319545, maxDeltaV: 12640, maxTime: 7 * DAY },
    { site: 'equator', offered: true, deltaV: 12171.7, ascentDeltaV: 9017.3, time: 383120, maxDeltaV: 12510, maxTime: 7 * DAY },
  ],
  'lunar-free-return': [
    { site: 'cape-canaveral', offered: true, deltaV: 12206.7, ascentDeltaV: 9023.9, time: 622146, maxDeltaV: 12350, maxTime: 12 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 12423.1, ascentDeltaV: 9244.7, time: 747620, maxDeltaV: 12560, maxTime: 12 * DAY },
    { site: 'kourou', offered: true, deltaV: 12295.8, ascentDeltaV: 9018.9, time: 599616, maxDeltaV: 12440, maxTime: 12 * DAY },
    { site: 'baikonur', offered: true, deltaV: 12346.7, ascentDeltaV: 9143.7, time: 680263, maxDeltaV: 12490, maxTime: 12 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 12196.0, ascentDeltaV: 9032.6, time: 751590, maxDeltaV: 12330, maxTime: 12 * DAY },
    { site: 'mahia', offered: true, deltaV: 12286.3, ascentDeltaV: 9079.6, time: 594194, maxDeltaV: 12430, maxTime: 12 * DAY },
    { site: 'equator', offered: true, deltaV: 12233.0, ascentDeltaV: 9017.3, time: 531873, maxDeltaV: 12370, maxTime: 12 * DAY },
  ],
  'lunar-orbit': [
    { site: 'cape-canaveral', offered: true, deltaV: 13252.4, ascentDeltaV: 9329.0, time: 293841, maxDeltaV: 13570, maxTime: 367800 },
    { site: 'vandenberg', offered: true, deltaV: 13374.5, ascentDeltaV: 9563.7, time: 378451, maxDeltaV: 13680, maxTime: 473400 },
    { site: 'kourou', offered: true, deltaV: 13491.4, ascentDeltaV: 9323.6, time: 255321, maxDeltaV: 13830, maxTime: 319200 },
    { site: 'baikonur', offered: true, deltaV: 13268.4, ascentDeltaV: 9457.5, time: 367029, maxDeltaV: 13580, maxTime: 459000 },
    { site: 'tanegashima', offered: true, deltaV: 13147.7, ascentDeltaV: 9338.3, time: 376527, maxDeltaV: 13460, maxTime: 471000 },
    { site: 'mahia', offered: true, deltaV: 13153.3, ascentDeltaV: 9384.4, time: 354570, maxDeltaV: 13460, maxTime: 443400 },
    { site: 'equator', offered: true, deltaV: 13574.9, ascentDeltaV: 9323.7, time: 245981, maxDeltaV: 13920, maxTime: 307800 },
  ],
  'venus-flyby': [
    { site: 'cape-canaveral', offered: true, deltaV: 13347.5, ascentDeltaV: 9679.2, time: 14901506, maxDeltaV: 13650, maxTime: 199 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 13914.5, ascentDeltaV: 10095.7, time: 14873065, maxDeltaV: 14220, maxTime: 198 * DAY },
    { site: 'kourou', offered: true, deltaV: 13355.8, ascentDeltaV: 9681.9, time: 14938836, maxDeltaV: 13650, maxTime: 199 * DAY },
    { site: 'baikonur', offered: true, deltaV: 13727.8, ascentDeltaV: 9855.3, time: 14945793, maxDeltaV: 14040, maxTime: 199 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 13290.1, ascentDeltaV: 9637.8, time: 14873937, maxDeltaV: 13590, maxTime: 198 * DAY },
    { site: 'mahia', offered: true, deltaV: 13382.0, ascentDeltaV: 9696.7, time: 14921911, maxDeltaV: 13680, maxTime: 199 * DAY },
    { site: 'equator', offered: true, deltaV: 13344.2, ascentDeltaV: 9682.0, time: 14910031, maxDeltaV: 13640, maxTime: 199 * DAY },
  ],
  'mars-flyby': [
    { site: 'cape-canaveral', offered: true, deltaV: 12699.0, ascentDeltaV: 9009.0, time: 27331348, maxDeltaV: 13000, maxTime: 364 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 13150.6, ascentDeltaV: 9229.0, time: 27383474, maxDeltaV: 13470, maxTime: 365 * DAY },
    { site: 'kourou', offered: true, deltaV: 12727.6, ascentDeltaV: 9011.8, time: 27358593, maxDeltaV: 13030, maxTime: 365 * DAY },
    { site: 'baikonur', offered: true, deltaV: 13056.5, ascentDeltaV: 9131.8, time: 27363643, maxDeltaV: 13380, maxTime: 365 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 12739.7, ascentDeltaV: 9017.6, time: 27375875, maxDeltaV: 13040, maxTime: 365 * DAY },
    { site: 'mahia', offered: true, deltaV: 12812.4, ascentDeltaV: 9064.4, time: 27340877, maxDeltaV: 13120, maxTime: 364 * DAY },
    { site: 'equator', offered: true, deltaV: 12767.0, ascentDeltaV: 9011.9, time: 27332809, maxDeltaV: 13070, maxTime: 364 * DAY },
  ],
  'mars-orbit': [
    { site: 'cape-canaveral', offered: true, deltaV: 14369.5, ascentDeltaV: 9010.1, time: 26047283, maxDeltaV: 14800, maxTime: 347 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 14360.2, ascentDeltaV: 9231.4, time: 26120591, maxDeltaV: 14780, maxTime: 348 * DAY },
    { site: 'kourou', offered: true, deltaV: 14208.5, ascentDeltaV: 9013.0, time: 26078285, maxDeltaV: 14630, maxTime: 348 * DAY },
    { site: 'baikonur', offered: true, deltaV: 14216.8, ascentDeltaV: 9135.5, time: 26106807, maxDeltaV: 14630, maxTime: 348 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 14395.8, ascentDeltaV: 9019.6, time: 26087641, maxDeltaV: 14830, maxTime: 348 * DAY },
    { site: 'mahia', offered: true, deltaV: 14139.6, ascentDeltaV: 9065.2, time: 26051483, maxDeltaV: 14550, maxTime: 347 * DAY },
    { site: 'equator', offered: true, deltaV: 14336.4, ascentDeltaV: 9013.8, time: 26027621, maxDeltaV: 14770, maxTime: 347 * DAY },
  ],
  'venus-to-mercury': [
    { site: 'cape-canaveral', offered: true, deltaV: 13690.7, ascentDeltaV: 9436.4, time: 25983769, maxDeltaV: 14040, maxTime: 346 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 13958.0, ascentDeltaV: 9755.1, time: 25991720, maxDeltaV: 14300, maxTime: 346 * DAY },
    { site: 'kourou', offered: true, deltaV: 13716.7, ascentDeltaV: 9400.2, time: 26020274, maxDeltaV: 14070, maxTime: 347 * DAY },
    { site: 'baikonur', offered: true, deltaV: 13822.2, ascentDeltaV: 9641.9, time: 25974429, maxDeltaV: 14160, maxTime: 346 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 13610.9, ascentDeltaV: 9452.1, time: 25971872, maxDeltaV: 13950, maxTime: 346 * DAY },
    { site: 'mahia', offered: true, deltaV: 13721.4, ascentDeltaV: 9522.8, time: 25998944, maxDeltaV: 14060, maxTime: 347 * DAY },
    { site: 'equator', offered: true, deltaV: 13636.9, ascentDeltaV: 9399.1, time: 25994089, maxDeltaV: 13980, maxTime: 346 * DAY },
  ],
  'solar-escape': [
    { site: 'cape-canaveral', offered: true, deltaV: 16473.9, ascentDeltaV: 9351.1, time: 71779226, maxDeltaV: 17050, maxTime: 956 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 16666.6, ascentDeltaV: 9576.8, time: 71774032, maxDeltaV: 17240, maxTime: 956 * DAY },
    { site: 'kourou', offered: true, deltaV: 16468.5, ascentDeltaV: 9352.7, time: 71726933, maxDeltaV: 17040, maxTime: 955 * DAY },
    { site: 'baikonur', offered: true, deltaV: 16573.7, ascentDeltaV: 9472.6, time: 71754379, maxDeltaV: 17150, maxTime: 956 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 16464.9, ascentDeltaV: 9348.7, time: 71745635, maxDeltaV: 17040, maxTime: 955 * DAY },
    { site: 'mahia', offered: true, deltaV: 16490.3, ascentDeltaV: 9390.1, time: 71721931, maxDeltaV: 17060, maxTime: 955 * DAY },
    { site: 'equator', offered: true, deltaV: 16465.3, ascentDeltaV: 9350.8, time: 71741530, maxDeltaV: 17040, maxTime: 955 * DAY },
  ],
  'jupiter-saturn': [
    { site: 'cape-canaveral', offered: true, deltaV: 16551.5, ascentDeltaV: 9335.8, time: 201772652, maxDeltaV: 17130, maxTime: 2686 * DAY },
    { site: 'vandenberg', offered: true, deltaV: 16731.4, ascentDeltaV: 9577.1, time: 201767197, maxDeltaV: 17310, maxTime: 2686 * DAY },
    { site: 'kourou', offered: true, deltaV: 16435.9, ascentDeltaV: 9269.2, time: 201707861, maxDeltaV: 17010, maxTime: 2685 * DAY },
    { site: 'baikonur', offered: true, deltaV: 16649.4, ascentDeltaV: 9469.3, time: 201728784, maxDeltaV: 17230, maxTime: 2686 * DAY },
    { site: 'tanegashima', offered: true, deltaV: 16531.7, ascentDeltaV: 9345.7, time: 201709493, maxDeltaV: 17110, maxTime: 2685 * DAY },
    { site: 'mahia', offered: true, deltaV: 16571.5, ascentDeltaV: 9393.0, time: 201713127, maxDeltaV: 17150, maxTime: 2685 * DAY },
    { site: 'equator', offered: true, deltaV: 16433.6, ascentDeltaV: 9265.8, time: 201682515, maxDeltaV: 17010, maxTime: 2685 * DAY },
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
