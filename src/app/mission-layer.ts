/**
 * The app's single adapter to src/mission (as physics.ts is to src/physics).
 * Nothing else in src/app imports the mission modules.
 *
 * The replay and the objective evaluation run in the Rust core
 * (CoreEngine.replayFull in the replay worker); this layer is plan editing,
 * the mission definitions and rules, launch geometry and the ascent preview.
 */
import { DEFAULT_ASCENT_TIME_S, LAUNCH_SITES, asymptotePlaneNormals, azimuthAllowed, stellarDay, azimuthForInclination, findSite, geocentricLatitudeDeg, groundRelativeAzimuthDeg, launchFromParams, launchPlane, launchSite, launchToParams, orbitNormalOf, planeCrossings, planeNormal } from '../mission/launch';
import { allowedSites, briefingText, missionForSite, siteOption, checkPlanConformance, initialMissionPlan, missionReplayOptions, PAR_SCORE, type BriefingDistance, type CompleteMission, type ConformanceIssue, type Evaluation, type LeaderboardKeys, type MissionDefinition, type Objective, type ObjectiveResult, type SiteOption } from '../mission/objectives';
import { isoDate, LIMITS, PLAN_FORMAT, PlanError, decodePlan, isVehicleLaunch, vehicleStages, type PlanSeparation, encodePlan, makePlan, simulationStartOffset, validatePlan, validatePlanIssues, type Engine, type MissionPlan, type PlanBurn, type PlanFrame, type PlanStart, type Spacecraft } from '../mission/plan';
import { ASCENT_BODIES, type AscentResult } from '../mission/ascent';
import { ascentCore } from './core-ascent';
import { launchGeometry } from '../mission/launch';
import type { BurnReport, LaunchInsertion, Outcome, ReplayOptions, ReplayResult } from '../mission/replay';
import { SAMPLE_MISSIONS } from '../mission/samples';
import { PARKING_BAND, VEHICLES, catalogStages, vehicleSpec, type VehicleSpec } from '../mission/vehicles';
import { OLD_VERSION_MESSAGE } from '../mission/objectives';
import { snapSeparationTime, stagingIssues } from '../mission/plan';
import { BODY_DATA } from './physics';
import { CAMPAIGN, CAMPAIGN_LISTING } from '../mission/campaign';
import { HISTORICAL, type HistoricalMission, type HistoricalEvent } from '../mission/historical';
import type { EventKind, TrajectoryEvent } from '../mission/events';
import { PHYSICS_MODEL, WORLD_FINGERPRINT } from '../mission/world';
import { randomSeed, SEED_MODEL, type SeedSource } from '../mission/seeds';
import type { BodyData } from './physics';
import { EARTH_ROTATION, bodyToIcrf as earthModelToIcrf, spinRate as earthSpinRate } from '../mission/earth-orientation';

/** Earth body-fixed -> ICRF at TDB t with the launch code's own rotation model (UT1-based); returns the spin rate, rad/s. */
export function earthOrientation(t: number, out: Float64Array): number {
  earthModelToIcrf(EARTH_ROTATION, t, out);
  return earthSpinRate(EARTH_ROTATION);
}

export {
  allowedSites, briefingText, missionForSite, siteOption,
  CAMPAIGN, CAMPAIGN_LISTING, DEFAULT_ASCENT_TIME_S, LAUNCH_SITES, isoDate, LIMITS, PAR_SCORE, initialMissionPlan, missionReplayOptions, validatePlanIssues, PHYSICS_MODEL, PLAN_FORMAT, PlanError, SAMPLE_MISSIONS,
  asymptotePlaneNormals, azimuthAllowed, azimuthForInclination, checkPlanConformance, stellarDay, decodePlan, encodePlan, findSite, geocentricLatitudeDeg, groundRelativeAzimuthDeg,
  launchFromParams, launchPlane, launchSite, launchToParams, makePlan, orbitNormalOf, planeCrossings, planeNormal, simulationStartOffset, validatePlan, isVehicleLaunch, vehicleStages,
  HISTORICAL, VEHICLES, PARKING_BAND, catalogStages, vehicleSpec, OLD_VERSION_MESSAGE, snapSeparationTime, WORLD_FINGERPRINT, SEED_MODEL, randomSeed,
};
export type { SeedSource };
export type { VehicleSpec, HistoricalMission, HistoricalEvent };
export type {
  BriefingDistance, BurnReport, CompleteMission, ConformanceIssue, LaunchInsertion, LeaderboardKeys, Engine, Evaluation, EventKind, MissionDefinition, MissionPlan, Objective, ObjectiveResult, Outcome,
  AscentResult, PlanBurn, PlanFrame, PlanSeparation, PlanStart, ReplayOptions, ReplayResult, SiteOption, Spacecraft, TrajectoryEvent,
};
export type { LaunchSite } from '../mission/launch';

const ascentCache = new Map<string, AscentResult | null>();
/**
 * The ascent a vehicle-launch plan flies (the replay's own model and inputs,
 * run in the Rust core: core-ascent.ts), or null for any other start and
 * until the core is installed (onAscentCore), and from a launch site the game does not have; memoised on its inputs.
 */
export function planAscent(plan: MissionPlan, data: readonly BodyData[]): AscentResult | null {
  const st = plan.start;
  if (!isVehicleLaunch(st)) return null;
  const stages = vehicleStages(plan);
  const core = ascentCore();
  const site = findSite(st.site);
  if (!core || !site) return null;
  const key = JSON.stringify([st.site, st.params[0], st.params[1], st.params[2], stages]);
  let a = ascentCache.get(key);
  if (a === undefined) {
    const earth = data.find((b) => b.id === 'earth');
    a = earth ? core.parking(stages, { gm: earth.gm, radius: earth.referenceRadius, altitudeM: st.params[2] }, launchGeometry(site, st.params[0], st.params[1]), ASCENT_BODIES.earth) : null;
    if (ascentCache.size > 64) ascentCache.clear();
    ascentCache.set(key, a);
  }
  return a;
}

/**
 * The ascent of `stages` from a site at liftoff t, azimuth and parking
 * altitude: the replay's own model (the core's, core-ascent.ts, with
 * launchGeometry), null until the core is installed; not memoised (chart sweeps call it tens of times; 5-9 ms each).
 */
export function ascentFor(stages: readonly Spacecraft[], site: string, t: number, azimuthDeg: number, altitudeM: number, data: readonly BodyData[] = BODY_DATA): AscentResult | null {
  const earth = data.find((b) => b.id === 'earth');
  const core = ascentCore();
  if (!earth || !core) return null;
  return core.parking(stages, { gm: earth.gm, radius: earth.referenceRadius, altitudeM }, launchGeometry(launchSite(site), t, azimuthDeg), ASCENT_BODIES.earth);
}

/** Sample layout: t, x, y, z, vx, vy, vz, mass (ICRF barycentric, s, m, m/s, kg). */
export const REPLAY_SAMPLE_STRIDE = 8;

/** Number of problems in a planErrors result (zero: the plan can be replayed). */
export function errorCount(e: { plan: readonly string[]; burns: ReadonlyMap<number, unknown>; separations: ReadonlyMap<number, unknown> }): number {
  return e.plan.length + e.burns.size + e.separations.size;
}

/**
 * Validation errors grouped by the burn they belong to (validatePlanIssues'
 * `burn` field); anything else is a plan-level error.
 */
export function planErrors(plan: MissionPlan): { plan: string[]; burns: Map<number, string[]>; separations: Map<number, string[]> } {
  const out = { plan: [] as string[], burns: new Map<number, string[]>(), separations: new Map<number, string[]>() };
  const issues = validatePlanIssues(plan);
  // A vehicle launch: the stage sequence needs the stage the ascent reaches orbit in (as replay checks it).
  if (issues.length === 0 && isVehicleLaunch(plan.start)) {
    const a = planAscent(plan, BODY_DATA);
    if (a && !a.ok) out.plan.push(`ascent: ${a.reason}`);
    else if (a) issues.push(...stagingIssues(plan, a.upperStage));
  }
  for (const e of issues) {
    const sep = /^separations\[(\d+)\]/.exec(e.path);
    if (sep && e.burn === undefined) {
      const j = Number(sep[1]);
      out.separations.set(j, [...(out.separations.get(j) ?? []), e.message]);
      continue;
    }
    if (e.burn !== undefined) out.burns.set(e.burn, [...(out.burns.get(e.burn) ?? []), e.message]);
    else out.plan.push(e.message);
  }
  return out;
}
