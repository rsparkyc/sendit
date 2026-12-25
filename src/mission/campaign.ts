/**
 * The campaign: twelve authored missions on the real ephemeris, in rising
 * difficulty, each teaching one idea. Complete definitions (start, rules,
 * vehicle, spacecraft, limits, scoring), so the editor and a leaderboard
 * need nothing else; a leaderboard keys on `id` + `version`.
 *
 * Each mission is written in data/missions/<id>.json (format:
 * docs/mission-format.md) and resolved by mission-file.ts, which adds the
 * generated par, limits and sites. The play order is each file's `order`;
 * mission-index.ts, generated, lists them. A file may offer variants of its
 * mission; each is a complete mission here, with its own id, par and limits.
 * This file keeps the reasons behind the numbers.
 *
 * LAUNCH VEHICLES (version 4; plane-change version 3). Every mission flies a
 * staged vehicle: a catalog launcher (vehicles.ts, unmodified, bit for bit)
 * below the mission's spacecraft (rules.vehicle). The ascent is computed by
 * the ascent model (ascent.ts) and charged: what the upper stage has left at
 * insertion depends on the site (Earth's rotation), the azimuth (inclination)
 * and the parking altitude, which the player chooses inside PARKING_BAND
 * (180-1 000 km). Scoring and the delta-v limits are on the total delta-v
 * (ReplayResult.totalDeltaV: the ascent plus everything flown after it).
 * The spacecraft masses were sized with the ascent model so that from the
 * default site, launched well (lowest sensible inclination, low orbit), the
 * upper stage can fly the departure with a margin that shrinks through the
 * campaign; launched badly it runs short and the spacecraft has to finish the
 * burn (a split across the separation), from a spacecraft whose own reserve
 * also shrinks through the campaign. What each choice teaches:
 *  - plane-change, Soyuz-2.1b + 7.5 t (25 kN): inclination is cheap in the
 *    ascent (~8 m/s per degree at the Cape) and dear in orbit (~134 m/s per
 *    degree): use the corridor's edge, then let the upper stage turn the last
 *    ~5°. Launching to 180 km and turning in the circularisation at 400 km
 *    (10 066 m/s) beats launching straight to 400 km and turning there
 *    (10 135 m/s), which only just fits the limit (10 140 m/s); a pure in-orbit
 *    plane change fails by kilometers per second (mission-campaign-solve.test.ts).
 *    The briefing asks the question and does not answer it.
 *  - geo-from-leo, Ariane 5 ECA + 10 t: the hydrogen upper stage flies the
 *    transfer burn (GTO) with ~10 % to spare from Kourou; the satellite
 *    circularises and removes the inclination. A site near the equator pays twice.
 *    From Baikonur the reference goes by way of an apogee of 80,000 km (#252):
 *    turning the plane there takes about 160 m/s less than the best flight that
 *    turns at geostationary height, which leaves the satellite 57 m/s. The briefing asks the question and does not
 *    answer it. Only delta-v is scored: the way round takes over a day longer.
 *  - geo-from-leo.comsat, Soyuz-2.1b + 3.1 t (425 N): a real comsat's mass and
 *    apogee engine (ArianeGroup S400-15). The insertion takes two and a half to
 *    three and a half hours of burning, split over three or four apogees. The
 *    Soyuz has propellant to spare, so every site but Vandenberg (63°: ~2.8 km/s
 *    at geostationary height, over the satellite's 2.5; by way of a higher
 *    apogee it could be done) is offered. The upper stage's cutoff
 *    error moves apogee by about 100 km (1 sigma); a small burn at the next perigee
 *    mends it. Only delta-v is scored, as propellant is what a satellite's life
 *    is made of. One long burn is allowed, as in real flights (the maker reports
 *    over 140 minutes, https://www.ecosimpro.com/wp-content/uploads/2015/02/SP2014_2968951_Wolf.pdf):
 *    it costs 10 to 60 m/s more than the reference and is about a day faster.
 *  - earth-escape, Soyuz-2.1b + 5 t (5 kN): a strong first kick, then a weak
 *    stage that must split the rest over perigee passes.
 *  - lunar-flyby / free-return, Falcon 9 + 6.5 t: the upper stage flies the
 *    injection with ~8 % to spare if launched into the Moon's plane.
 *  - lunar-orbit, Ariane 5 ECA + 7.4 t: the low-thrust ESC-A makes the
 *    injection a ten-minute burn; the spacecraft brakes at periselene.
 *  - venus-flyby, Atlas V 401 + 2.75 t: the Centaur has ~6 % over the
 *    departure; the 35° asymptote costs the ascent rotation credit; the probe
 *    carries ~1 km/s.
 *  - mars-flyby, Falcon 9 + 4.85 t: ~6 % reserve, a probe with ~800 m/s.
 *  - mars-orbit, Falcon 9 + 5.1 t orbiter: every m/s the upper stage falls
 *    short comes out of the capture margin (orbiter ~1.7 km/s for a ~1.2 km/s
 *    capture).
 *  - venus-to-mercury, Atlas V 401 + 1.4 t: a C3 ~20 departure (version 5,
 *    Mariner 10 style) leaves the Centaur ~6 % of its propellant; a probe
 *    with ~480 m/s trims after Venus (20-173 m/s in the references).
 *  - solar-escape / jupiter-saturn, Ariane 5 ECA + 8 t kick stage (30 kN):
 *    no launcher does these departures alone: the upper stage burns out,
 *    separates, and the kick stage finishes the same burn.
 *
 * INSERTION TIME (an approximation, kept for now). Whatever the vehicle and
 * the chosen altitude, the spacecraft appears in its parking orbit 540 s
 * after liftoff, 13.5° downrange (DEFAULT_ASCENT_TIME_S, DEFAULT_DOWNRANGE_DEG,
 * fixed by rules.vehicle). The ascent model decides the energy (what the
 * upper stage has left), not the timing: a real ascent to 1 000 km would
 * coast for longer and insert further downrange. This shifts only the phase
 * of the parking orbit (when the player reaches a node), not what any orbit
 * costs, and is the same for every player, so it does not favor one plan.
 *
 * HOW THE NUMBERS WERE SET. Every (mission, site) pair was solved through the
 * plan -> replay path with the campaign solver's strategies (the parking
 * altitude chosen with the ascent model, the departure flown by the upper
 * stage and split across a separation when it runs dry, the upper stage
 * dropped after the departure); the plans are kept only in
 * test/fixtures/campaign-solutions.json. From each solution, by
 * the rules in each file's `limits`:
 *  - max delta-v = ascent + flight x 1.08, rounded up to 10 m/s: the 8 % is
 *    room for finite-burn losses and a player's less precise timing on the
 *    FLIGHT (as before); on the ascent the site's own reference already
 *    allows for the site, and 8 % of a 9 km/s ascent (over 700 m/s) would
 *    allow a different launch altogether. The three sample missions keep
 *    their original ratios (geo 1.145, lunar flyby 1.105, free return 1.042,
 *    tight by design: the budget covers the injection only);
 *  - max time = par x 1.25 near Earth (rounded up to 10 minutes; the samples
 *    keep their flat limits), x 1.15 for interplanetary missions (rounded up
 *    to the day), never above maxDuration;
 *  - par (scoring refs) = the best offered site's reference (lowest total
 *    delta-v; parSite), total delta-v and time, weights 1:1 unless the
 *    mission's file has its own (`scoring`: geo-from-leo and its comsat, delta-v only), stored in the
 *    leaderboard's quantised units (delta-v rounded up to 0.1 m/s, time up
 *    to the second, as core delta_v_key / time_key), so flying the reference scores
 *    exactly PAR_SCORE (10 000); each mission
 *    opens at that site. plane-change: the Cape, the site it is about.
 *
 * HEADROOM PAR LEAVES. The references drop the upper stage ten minutes after
 * the departure with what it has left (a player can spend it and beat par).
 * Left in the upper stage in the par reference, and its delta-v with the
 * spacecraft still attached:
 *    plane-change 463 kg (~160 m/s)       geo-from-leo 913 kg (~265 m/s)
 *    earth-escape 0 (burnt out)           lunar-flyby 765 kg (~240 m/s)
 *    lunar-free-return 697 kg (~220 m/s)  lunar-orbit 496 kg (~180 m/s)
 *    venus-flyby 319 kg (~270 m/s)        mars-flyby 840 kg (~310 m/s)
 *    mars-orbit 569 kg (~210 m/s)         venus-to-mercury 1144 kg (~1190 m/s)
 *    solar-escape, jupiter-saturn 0 (the upper stage burns out; the kick
 *    stage finishes the departure)
 * Altitudes in objectives are above each body's reference (equatorial)
 * radius (mission-file.ts); inclination is measured against the pole the
 * physics uses at that time.
 *
 * LAUNCH SITES. The player chooses the site: latitude decides the reachable
 * inclinations, the range-safety corridor the azimuths, longitude the
 * timing, and now the ascent too (rotation credit). `launchSites`
 * (campaign-sites.ts) lists every site with its own reference solution and
 * limits, or why it is not offered; `rules.sites` is the offered list and the
 * max-delta-v / max-time objectives carry the loosest offered limits
 * (evaluate applies the plan's own site's). Scoring keeps ONE par per mission
 * for every site, so the all-sites leaderboard compares sites directly and a
 * better site scores better. plane-change stays at Cape Canaveral: its lesson
 * is the Cape's corridor.
 */
import { listMissions, resolveMissions, type MissionListing } from './mission-file';
import { MISSION_FILES } from './mission-index';
import type { CompleteMission } from './objectives';

export { utcTdb } from './mission-file';

/** The campaign in play order (rising difficulty), every variant included. */
export const CAMPAIGN: readonly CompleteMission[] = resolveMissions(MISSION_FILES);

/** The missions as the game lists them, in play order: one entry per mission file, with its chapter and its variants. */
export const CAMPAIGN_LISTING: readonly MissionListing[] = listMissions(MISSION_FILES);

/** A campaign mission by id. */
export function campaignMission(id: string): CompleteMission | undefined {
  return CAMPAIGN.find((m) => m.id === id);
}
