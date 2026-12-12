/**
 * Mission catalog for the picker: sandbox plus the sample missions from
 * src/mission/samples.ts, flown in the real ephemeris world. Each keeps its
 * objectives, limits and scoring; the pre-tuned burns those samples were
 * tested with (on simplified worlds) are not used: a mission starts with a
 * default launch and spacecraft and no burns, and the player solves it.
 *
 * Also: spacecraft presets and plan factories. Pure.
 */
import { CAMPAIGN, checkPlanConformance, DEFAULT_ASCENT_TIME_S, initialMissionPlan, launchToParams, makePlan, type CompleteMission, type ConformanceIssue, type MissionPlan, type Spacecraft } from './mission-layer';
import { calendarToTdb, DAY } from './time';
import { encodePlan, HISTORICAL, type HistoricalMission } from './mission-layer';

export interface SpacecraftPreset {
  id: string;
  label: string;
  craft: Spacecraft;
}

/** Rough, rounded figures in the spirit of real vehicles; for play, not reference. */
export const SPACECRAFT_PRESETS: readonly SpacecraftPreset[] = [
  { id: 'tli-stage', label: 'Lunar injection stage (30 t, 200 kN, 450 s)', craft: { wetMass: 30000, dryMass: 12000, engines: [{ thrust: 200e3, isp: 450 }] } },
  { id: 'kick-stage', label: 'Hydrolox kick stage (23 t, 100 kN, 450 s)', craft: { wetMass: 23000, dryMass: 2500, engines: [{ thrust: 100e3, isp: 450 }] } },
  { id: 'service-module', label: 'Service module (30 t, 90 kN, 314 s + RCS)', craft: { wetMass: 30000, dryMass: 12000, engines: [{ thrust: 91e3, isp: 314 }, { thrust: 1800, isp: 280 }] } },
  { id: 'probe', label: 'Interplanetary probe (2 t, 400 N, 320 s)', craft: { wetMass: 2000, dryMass: 900, engines: [{ thrust: 400, isp: 320 }] } },
];

export interface LaunchDefaults {
  site: string;
  /** Liftoff, TDB s from J2000. */
  time: number;
  azimuthDeg: number;
  altitudeM: number;
}

export interface MissionEntry {
  id: string;
  title: string;
  /** Null for sandbox (no objectives). */
  def: CompleteMission | null;
  /** Briefing shown to the player. */
  blurb: string;
  /** Campaign chapter, for grouping the picker. */
  chapter: string;
  launch: LaunchDefaults;
  duration: number;
  craft: Spacecraft;
  /** A historical mission: a pre-built plan to watch, view-only, never scored. */
  historical?: HistoricalMission;
}

const JAN_2027 = calendarToTdb({ year: 2027, month: 1, day: 10, hour: 12, minute: 0, second: 0 });

/** Chapter of a campaign mission, from where it goes. */
function chapterOf(m: CompleteMission, index: number): string {
  if (index < 3) return 'Earth orbit';
  if (/lunar|moon/.test(m.id)) return 'The Moon';
  return 'Interplanetary';
}

/** Sandbox, then the campaign in its authored order (a progression), then the historical and hypothetical missions (stored ones join at startup: addStoredMissions). */
export const MISSIONS: MissionEntry[] = [
  {
    id: 'sandbox',
    title: 'Sandbox',
    def: null,
    blurb: 'No objectives. Launch or start in any orbit and fly, with any spacecraft.',
    chapter: 'Sandbox',
    launch: { site: 'cape-canaveral', time: JAN_2027, azimuthDeg: 90, altitudeM: 200e3 },
    duration: 10 * DAY,
    craft: SPACECRAFT_PRESETS[0].craft,
  },
  ...CAMPAIGN.map((m, i): MissionEntry => {
    const st = m.start;
    return {
      id: m.id,
      title: `${i + 1}. ${m.title}`,
      def: m,
      blurb: m.briefing,
      chapter: chapterOf(m, i),
      launch: st.kind === 'launch' ? { site: st.site, time: m.epoch, azimuthDeg: st.azimuthDeg, altitudeM: st.altitudeM } : { site: 'cape-canaveral', time: m.epoch, azimuthDeg: 90, altitudeM: 200e3 },
      duration: m.maxDuration,
      craft: m.spacecraft,
    };
  }),
  ...HISTORICAL.map(historicalEntry),
];

/** The picker entry of a historical or hypothetical mission (bundled or stored). */
function historicalEntry(h: HistoricalMission): MissionEntry {
  const st = h.plan.start;
  return {
    id: `historical-${h.id}`,
    title: h.title,
    def: null,
    blurb: h.description,
    chapter: h.hypothetical ? 'Hypothetical missions' : 'Historical missions',
    launch: st.kind === 'launch' ? { site: st.site, time: st.params[0], azimuthDeg: st.params[1], altitudeM: st.params[2] } : { site: 'cape-canaveral', time: h.plan.epoch, azimuthDeg: 90, altitudeM: 200e3 },
    duration: h.plan.duration,
    craft: h.plan.spacecraft,
    historical: h,
  };
}

const missionListeners: (() => void)[] = [];

/** Called after stored missions join MISSIONS (the picker rebuilds). */
export function onMissionsChanged(cb: () => void): void {
  missionListeners.push(cb);
}

/**
 * Add stored missions (stored-missions.ts, already converted) to MISSIONS, each
 * after the last entry of its chapter so the picker's groups stay together.
 * A bundled mission wins over a stored one with the same id. Returns the ids added.
 */
export function addStoredMissions(list: readonly HistoricalMission[]): string[] {
  const added: string[] = [];
  for (const h of list) {
    const e = historicalEntry(h);
    if (missionById(e.id)) continue;
    let at = MISSIONS.length;
    for (let i = MISSIONS.length - 1; i >= 0; i--) {
      if (MISSIONS[i].chapter === e.chapter) {
        at = i + 1;
        break;
      }
    }
    // A chapter not seen yet goes last; Historical comes before Hypothetical.
    if (at === MISSIONS.length && e.chapter === 'Historical missions') {
      const hyp = MISSIONS.findIndex((m) => m.chapter === 'Hypothetical missions');
      if (hyp >= 0) at = hyp;
    }
    MISSIONS.splice(at, 0, e);
    added.push(e.id);
  }
  if (added.length > 0) for (const cb of missionListeners) cb();
  return added;
}

/** True for a historical mission (view-only). */
export function isHistorical(id: string): boolean {
  return !!missionById(id)?.historical;
}

export function missionById(id: string): MissionEntry | undefined {
  return MISSIONS.find((m) => m.id === id);
}

export const DEFAULT_RTOL = 1e-10;

/** Launch plan params (see launch.ts launchToParams). */
export function launchParams(l: LaunchDefaults): number[] {
  return launchToParams({ mode: 'parking-orbit', siteId: l.site, launchTime: l.time, azimuthDeg: l.azimuthDeg, altitudeM: l.altitudeM, ascentTimeS: DEFAULT_ASCENT_TIME_S });
}

/** A fresh plan for a mission: its default start, spacecraft and duration, no burns. */
export function initialPlan(m: MissionEntry, fingerprint: string): MissionPlan {
  if (m.historical) return m.historical.plan;
  if (m.def) return initialMissionPlan(m.def, fingerprint);
  return makePlan({
    data: fingerprint,
    epoch: m.launch.time,
    duration: m.duration,
    rtol: DEFAULT_RTOL,
    start: { kind: 'launch', site: m.launch.site, params: launchParams(m.launch) },
    spacecraft: m.craft,
    burns: [],
  });
}

/** Launch fields of a plan with a launch start. */
export function launchOf(plan: MissionPlan): LaunchDefaults | null {
  const s = plan.start;
  if (s.kind !== 'launch') return null;
  return { site: s.site, time: s.params[0], azimuthDeg: s.params[1], altitudeM: s.params[2] };
}

/**
 * Change the launch. The epoch is liftoff (plan.ts TIME RULES), so moving the
 * liftoff moves every burn with it: burns are relative to the epoch.
 */
export function withLaunch(plan: MissionPlan, l: LaunchDefaults): MissionPlan {
  const old = plan.start.kind === 'launch' ? plan.start.params : [];
  const params = launchParams(l);
  for (let i = 3; i < old.length; i++) params[i] = old[i];
  // A vehicle launch stays one (start.ascent).
  const ascent = plan.start.kind === 'launch' && plan.start.ascent ? { ascent: plan.start.ascent } : {};
  return { ...plan, epoch: l.time, start: { kind: 'launch', site: l.site, params, ...ascent } };
}

/**
 * The plan brought into line with the mission's launch rule; unchanged for
 * sandbox, free starts and missions without one. The editor locks those
 * fields, so an older plan is brought into line this way.
 *  - rules.launch (a fixed free delivery): parking altitude, ascent time,
 *    downrange angle and circularisation set to the rule's.
 *  - rules.vehicle: a vehicle launch on the mission's lower stages, the
 *    parking altitude clamped into the rule's band, the ascent time,
 *    downrange and circularisation set to the rule's. Burns and separations
 *    are kept (a burn without a stage is the spacecraft's).
 */
export function withLaunchRule(entry: MissionEntry | undefined, plan: MissionPlan): MissionPlan {
  const R = entry?.def?.rules;
  if (!R || plan.start.kind !== 'launch') return plan;
  const p = plan.start.params;
  const L = R.launch;
  if (L) {
    const params = launchToParams({ mode: 'parking-orbit', siteId: plan.start.site, launchTime: p[0], azimuthDeg: p[1], altitudeM: L.altitudeM, ascentTimeS: L.ascentTimeS, downrangeDeg: L.downrangeDeg, circularization: L.circularization });
    return params.every((v, i) => Object.is(v, p[i])) && p.length === params.length ? plan : { ...plan, start: { ...plan.start, params } };
  }
  const V = R.vehicle;
  if (!V) return plan;
  const altitudeM = Math.min(V.altitude[1], Math.max(V.altitude[0], p[2]));
  const params = launchToParams({ mode: 'parking-orbit', siteId: plan.start.site, launchTime: p[0], azimuthDeg: p[1], altitudeM, ascentTimeS: V.ascentTimeS, downrangeDeg: V.downrangeDeg, circularization: V.circularization });
  const sameParams = params.every((v, i) => Object.is(v, p[i])) && p.length === params.length;
  const sameStages = JSON.stringify(plan.lowerStages ?? []) === JSON.stringify(V.lowerStages);
  if (sameParams && sameStages && plan.start.ascent === 'vehicle') return plan;
  const { format: _f, model, ...rest } = plan;
  void _f;
  return {
    ...makePlan({
      ...rest,
      start: { kind: 'launch', site: plan.start.site, params, ascent: 'vehicle' },
      lowerStages: V.lowerStages.map((x) => ({ ...x, engines: x.engines.map((e) => ({ ...e })) })),
    }),
    model,
  };
}

/** Free start: a state relative to `center` at `epoch`. */
export function withStateStart(plan: MissionPlan, center: string, epoch: number, state: number[]): MissionPlan {
  return { ...plan, epoch, start: { kind: 'state', center, state } };
}

/** Conformance issues of a plan for a mission entry (the mission layer's check). Sandbox: none. */
export function conformance(entry: MissionEntry, plan: MissionPlan): ConformanceIssue[] {
  return entry.def ? checkPlanConformance(entry.def, plan) : [];
}

/** Spacecraft conformance messages only. */
export function spacecraftIssues(entry: MissionEntry, plan: MissionPlan): string[] {
  return conformance(entry, plan).filter((i) => i.code === 'spacecraft').map((i) => i.message);
}

/**
 * Which mission a loaded plan (shared link, saved work) is played as. A plan
 * that does not conform to the mission (spacecraft, start rules, duration;
 * checkPlanConformance) is never scored as that mission: it opens in Sandbox
 * with a notice saying why.
 */
export function missionForLoadedPlan(missionId: string | undefined, plan: MissionPlan): { missionId: string; notice: string | null } {
  const entry = missionById(missionId ?? '') ?? MISSIONS[0];
  if (entry.historical) {
    // Only the exact pre-built plan is the historical mission; anything else is the player's own flight.
    if (encodePlan(plan) === encodePlan(entry.historical.plan)) return { missionId: entry.id, notice: null };
    return { missionId: 'sandbox', notice: `This plan is not the pre-built "${entry.title}" flight, so it opened in Sandbox.` };
  }
  const issues = conformance(entry, plan);
  if (issues.length === 0) return { missionId: entry.id, notice: null };
  return { missionId: 'sandbox', notice: `This plan does not follow the rules of "${entry.title}" (${issues[0].message}${issues.length > 1 ? `, and ${issues.length - 1} more` : ''}), so it opened in Sandbox and is not scored as that mission.` };
}

/** Thrust-to-weight at full tanks (Earth g0) and ideal delta-v of each engine on its own. */
export function craftPerformance(sc: Spacecraft): { engine: number; twr: number; dv: number }[] {
  const g0 = 9.80665;
  return sc.engines.map((e, engine) => ({ engine, twr: e.thrust / (sc.wetMass * g0), dv: e.isp * g0 * Math.log(sc.wetMass / sc.dryMass) }));
}

export const HISTORICAL_VIEW_ONLY = 'Historical missions are view-only: watch the pre-built flight. Pick Sandbox (or a campaign mission) to fly your own.';
