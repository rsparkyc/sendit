/**
 * Mission catalog for the picker: sandbox plus the campaign from
 * src/mission/campaign.ts, flown in the real ephemeris world. Each keeps its
 * objectives, limits and scoring; the pre-tuned burns the samples were
 * tested with (on simplified worlds) are not used: a mission starts with a
 * default launch and spacecraft and no burns, and the player solves it.
 *
 * Also: spacecraft presets and plan factories. Pure.
 */
import { CAMPAIGN, CAMPAIGN_LISTING, checkPlanConformance, DEFAULT_ASCENT_TIME_S, findSite, initialMissionPlan, launchToParams, makePlan, type CompleteMission, type ConformanceIssue, type MissionPlan, type Spacecraft, vehicleSpec } from './mission-layer';
import { fmtForce, fmtMass } from './numfmt';
import { calendarToTdb, DAY } from './time';
import { encodePlan, HISTORICAL, PHYSICS_MODEL, type HistoricalMission } from './mission-layer';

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

/** One variant of a mission, as the picker shows it. */
export interface MissionVariant {
  id: string;
  title: string;
  /** What sets it apart from the mission's other variants: launcher, spacecraft mass and thrust, those that differ. */
  facts: readonly string[];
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
  /** The mission this is a variant of, by the id of its default variant (that one is what the mission list shows); own id for anything else. */
  mission: string;
  /** Every variant of that mission, this one included; empty for a mission without a choice. */
  variants: readonly MissionVariant[];
  /** The body whose surface frame the map opens in; null: the frame is left as it is. */
  surfaceView: string | null;
}

const JAN_2027 = calendarToTdb({ year: 2027, month: 1, day: 10, hour: 12, minute: 0, second: 0 });

/** A mission's variants with the facts that tell them apart; [] when there is only one. */
export function variantChoices(listing: (typeof CAMPAIGN_LISTING)[number], defs: readonly CompleteMission[]): MissionVariant[] {
  if (listing.variants.length < 2) return [];
  const rows = listing.variants.map((v) => {
    const { wetMass, engines } = defs.find((m) => m.id === v.id)!.spacecraft;
    // "Ariane 5 ECA (approximate)": the note is for the vehicle's own panel.
    return [vehicleSpec(v.launcher).name.replace(/ \([^)]*\)$/, ''), fmtMass(wetMass), engines.map((e) => fmtForce(e.thrust)).join(' + ')];
  });
  return listing.variants.map((v, i) => ({ id: v.id, title: v.title!, facts: rows[i].filter((fact, k) => rows.some((r) => r[k] !== fact)) }));
}

/** Sandbox, then the campaign in its authored order (a progression), a mission's variants together. The mission list shows LISTED. */
export const MISSIONS: readonly MissionEntry[] = [
  {
    id: 'sandbox',
    title: 'Sandbox',
    def: null,
    blurb: 'No objectives. Launch or start in any orbit and fly, with any spacecraft.',
    chapter: 'Sandbox',
    launch: { site: 'cape-canaveral', time: JAN_2027, azimuthDeg: 90, altitudeM: 200e3 },
    duration: 10 * DAY,
    craft: SPACECRAFT_PRESETS[0].craft,
    mission: 'sandbox',
    variants: [],
    surfaceView: null,
  },
  ...CAMPAIGN_LISTING.flatMap((l, i) => l.variants.map((v): MissionEntry => {
    const m = CAMPAIGN.find((x) => x.id === v.id)!;
    const st = m.start;
    return {
      id: m.id,
      title: `${i + 1}. ${m.title}`,
      def: m,
      blurb: m.briefing,
      chapter: l.chapter,
      launch: st.kind === 'launch' ? { site: st.site, time: m.epoch, azimuthDeg: st.azimuthDeg, altitudeM: st.altitudeM } : { site: 'cape-canaveral', time: m.epoch, azimuthDeg: 90, altitudeM: 200e3 },
      duration: m.maxDuration,
      craft: m.spacecraft,
      mission: l.id,
      variants: variantChoices(l, CAMPAIGN),
      surfaceView: l.surfaceView,
    };
  })),
  ...HISTORICAL.map((h): MissionEntry => {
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
      mission: `historical-${h.id}`,
      variants: [],
      surfaceView: null,
    };
  }),
];

/** What the mission list shows: one entry per mission, its default variant. */
export const LISTED: readonly MissionEntry[] = MISSIONS.filter((m) => m.id === m.mission);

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
  // A historical mission has been flown: its plan is a finished flight.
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
export function withStateStart(plan: MissionPlan, center: string, epoch: number, state: readonly number[]): MissionPlan {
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
 * The plan to open for a link or a save: as it came, except that a historical mission kept from an earlier physics model
 * is the flight as it is pre-built now. (It is view-only, so it was never the player's own.)
 */
export function loadedPlan(missionId: string | undefined, plan: MissionPlan): MissionPlan {
  const h = missionById(missionId ?? '')?.historical;
  return h && plan.model < PHYSICS_MODEL ? h.plan : plan;
}

/** Text shown when a plan launches from a site the game does not have. */
export const siteRemoved = (id: string): string => `This plan launches from “${id}”, a launch site that was removed from the game, so it cannot fly as it is. Pick another site in the Launch window. The burns are kept, but check them: they were made for the old site.`;

/**
 * Which mission a loaded plan (shared link, saved work) is played as. A plan
 * that does not conform to the mission (spacecraft, start rules, duration;
 * checkPlanConformance) is never scored as that mission: it opens in Sandbox
 * with a notice saying why. A launch site the game no longer has is no reason to
 * leave the mission: the plan opens with a notice, and does not fly until the player picks another.
 */
export function missionForLoadedPlan(missionId: string | undefined, plan: MissionPlan): { missionId: string; notice: string | null } {
  const entry = missionById(missionId ?? '') ?? MISSIONS[0];
  if (entry.historical) {
    // Only the exact pre-built plan is the historical mission; anything else is the player's own flight.
    if (encodePlan(plan) === encodePlan(entry.historical.plan)) return { missionId: entry.id, notice: null };
    return { missionId: 'sandbox', notice: `This plan is not the pre-built "${entry.title}" flight, so it opened in Sandbox.` };
  }
  const lost = plan.start.kind === 'launch' && !findSite(plan.start.site) ? siteRemoved(plan.start.site) : null;
  const issues = conformance(entry, plan).filter((i) => !(lost && i.code === 'launch-site'));
  if (issues.length === 0) return { missionId: entry.id, notice: lost };
  return { missionId: 'sandbox', notice: `${lost ? `${lost}\n` : ''}This plan does not follow the rules of "${entry.title}" (${issues[0].message}${issues.length > 1 ? `, and ${issues.length - 1} more` : ''}), so it opened in Sandbox and is not scored as that mission.` };
}

/** Thrust-to-weight at full tanks (Earth g0) and ideal delta-v of each engine on its own. */
export function craftPerformance(sc: Spacecraft): { engine: number; twr: number; dv: number }[] {
  const g0 = 9.80665;
  return sc.engines.map((e, engine) => ({ engine, twr: e.thrust / (sc.wetMass * g0), dv: e.isp * g0 * Math.log(sc.wetMass / sc.dryMass) }));
}

export const HISTORICAL_VIEW_ONLY = 'Historical missions are view-only: watch the pre-built flight. Pick Sandbox (or a campaign mission) to fly your own.';
