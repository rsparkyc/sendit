/**
 * TEST REFERENCE: the verifier protocol's checks without the physics, for the
 * leaderboard's unit tests (test-kit.ts). Production verifies in the Rust core
 * (engine.ts invokes core/src/bin/lambda.rs); this answers the same requests
 * with the mission layer's TypeScript decoder and rules and a stand-in `fly`
 * the test supplies, so ranking and abuse tests run in milliseconds. Nothing
 * the Lambda bundle ships imports it. The core's own answers are checked in
 * core/ts/lambda-parity.vec.ts (frozen) and by the e2e leaderboard harness.
 *
 * It owns:
 *  - the mission catalog as the leaderboard sees it (id + version), built
 *    from the mission layer's exported definitions;
 *  - the rules a plan must obey: the mission layer's own conformance check
 *    (spacecraft, duration, start kind, sites, window, altitude) plus a few
 *    server limits (dates inside the checkpoint asset, tolerance range).
 *
 * WHEN THE MISSION LAYER CHANGES. Only this file needs to follow: `catalog`
 * (where the definitions come from), `defaultCatalog`, `versionOf` and `checkRules`.
 */
import { ASSET_FIRST_DAY, ASSET_LAST_DAY } from '../../src/physics/checkpoint-asset';
import * as campaign from '../../src/mission/campaign';
import { LAUNCH_SITES } from '../../src/mission/launch';
import { allowedSites, checkPlanConformance, type MissionDefinition } from '../../src/mission/objectives';
import { decodePlan, encodePlan, LIMITS, PlanError, validatePlanIssues, type MissionPlan } from '../../src/mission/plan';
import { SEED_MODEL } from '../../src/mission/seeds';
import { SAMPLE_MISSIONS } from '../../src/mission/samples';
import { PHYSICS_MODEL, WORLD_FINGERPRINT } from '../../src/mission/world';
import type { Invoke, VerifierReply } from './engine';

/** The one definition is engine.ts's (re-exported for code that reads it from here). */
export { SCORE_HIGHER_IS_BETTER } from './engine';

const DAY = 86400;
const YEAR = 365.25 * DAY;

export interface MissionInfo {
  readonly id: string;
  /** def.version as a string when the definition has one, else 'h' + a content hash. */
  readonly version: string;
  readonly title: string;
  readonly def: MissionDefinition;
  /** Every launch site of the site table with its standing in this mission (offered first, in table order). */
  readonly sites: readonly SiteInfo[];
}

/** A launch site as the leaderboard reports it for a mission. */
export interface SiteInfo {
  readonly id: string;
  readonly name: string;
  readonly offered: boolean;
  /** Not offered: why. */
  readonly reason?: string;
  /** Offered with a reference solution (campaign missions): its delta-v (m/s) and time (s), and this site's limits. */
  readonly deltaV?: number;
  readonly time?: number;
  readonly maxDeltaV?: number;
  readonly maxTime?: number;
}

/** Board key of the site a plan launches from ('state' for a free state start, which only sandbox-like missions allow). */
export function siteOfPlan(plan: MissionPlan): string {
  return plan.start.kind === 'launch' ? plan.start.site : 'state';
}

function sitesOf(def: MissionDefinition): SiteInfo[] {
  const allowed = allowedSites(def);
  const out = LAUNCH_SITES.map((s): SiteInfo => {
    const o = def.launchSites?.find((x) => x.site === s.id);
    if (o && o.offered) return { id: s.id, name: s.name, offered: true, deltaV: o.deltaV, time: o.time, maxDeltaV: o.maxDeltaV, maxTime: o.maxTime };
    if (o) return { id: s.id, name: s.name, offered: false, reason: o.reason };
    return allowed === undefined || allowed.includes(s.id) ? { id: s.id, name: s.name, offered: true } : { id: s.id, name: s.name, offered: false, reason: 'not offered for this mission' };
  });
  return [...out.filter((s) => s.offered), ...out.filter((s) => !s.offered)];
}

/** Server limits on top of the mission's own rules. */
export interface ServerRules {
  /** Allowed start kinds when the mission says nothing (a free 'state' start could begin anywhere). */
  readonly launchOnlyByDefault: boolean;
  /** The whole flight must lie in [earliest, latest], TDB s from J2000 (checkpoint asset range: cheap, bounded chunk builds). */
  readonly earliest: number;
  readonly latest: number;
  /** Longest flight accepted when the mission sets no maxDuration, s. */
  readonly maxDuration: number;
  /** Integrator tolerance range accepted (loose tolerances could be exploited; tight ones cost steps). */
  readonly minRtol: number;
  readonly maxRtol: number;
}

export interface RuleIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

/** What the server computes for a plan. */
export interface Verdict {
  /** 'ok': flew and evaluated. Anything else: no score. */
  readonly status: 'ok' | 'timeout' | 'limit' | 'invalid' | 'error';
  readonly success: boolean;
  /** Leaderboard values: the mission layer's keys (score; delta-v to 0.1 m/s and time to 1 s, rounded up). */
  readonly score: number;
  readonly deltaV: number;
  readonly missionTime: number;
  readonly digest: string;
  readonly outcome: string;
  readonly reason: string;
  /** Objective summary for the client (kind, ok, detail). */
  readonly objectives: readonly { kind: string; ok: boolean; detail: string }[];
  readonly ms: number;
  readonly steps: number;
}

export interface VerifyOptions {
  /** Absolute Date.now() deadline: chunk building and the replay stop when it passes. */
  readonly deadline: number;
  /** Integrator step budget. */
  readonly maxSteps: number;
  /** Re-verification of stored plans made against an older physics / data version. */
  readonly allowVersionMismatch?: boolean;
}

/** Everything the service needs from the game code; tests replace `fly`. */
export interface Engine {
  readonly model: number;
  readonly fingerprint: string;
  /** `${model}.${fingerprint}`: the physics version entries are verified under. */
  readonly physicsVersion: string;
  missions(): readonly MissionInfo[];
  mission(id: string): MissionInfo | undefined;
  /** Strict decode + structural and launch validation. Throws PlanError. */
  decode(encoded: string): MissionPlan;
  /** Canonical encoding (the decoder accepts only canonical strings, so decode then encode is the identity). */
  encode(plan: MissionPlan): string;
  checkRules(plan: MissionPlan, m: MissionInfo): RuleIssue[];
  /** Number of 128-day ephemeris chunks the plan's span needs that are not built yet. */
  missingChunks(plan: MissionPlan): number;
  verify(plan: MissionPlan, m: MissionInfo, opts: VerifyOptions): Verdict;
}

// ------------------------------------------------------------------ catalog

/** Stable JSON (sorted keys) for hashing a definition. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** FNV-1a 32-bit, hex. Only a change detector for definitions without a version. */
function fnv32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

const VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/;

export function versionOf(def: MissionDefinition): string {
  const v = (def as { version?: unknown }).version;
  if ((typeof v === 'number' && Number.isInteger(v) && v >= 0) || (typeof v === 'string' && VERSION_RE.test(v))) return String(v);
  return `h${fnv32(stableJson(def))}`;
}

const isMission = (x: unknown): x is MissionDefinition =>
  typeof x === 'object' && x !== null && typeof (x as MissionDefinition).id === 'string' && Array.isArray((x as MissionDefinition).objectives) && typeof (x as MissionDefinition).scoring === 'object';

/**
 * The leaderboard's missions: the campaign's versioned definitions (every
 * exported mission object of src/mission/campaign.ts, or its exported list),
 * else the sample missions with content-hash versions.
 */
function defaultCatalog(): MissionDefinition[] {
  const found = new Map<string, MissionDefinition>();
  for (const v of Object.values(campaign as Record<string, unknown>)) {
    for (const d of Array.isArray(v) ? v : [v]) if (isMission(d) && d.version !== undefined && !found.has(d.id)) found.set(d.id, d);
  }
  return found.size > 0 ? [...found.values()] : [...SAMPLE_MISSIONS];
}

function buildCatalog(defs: readonly MissionDefinition[]): MissionInfo[] {
  const seen = new Set<string>();
  const out: MissionInfo[] = [];
  for (const def of defs) {
    if (seen.has(def.id)) throw new Error(`leaderboard: duplicate mission id ${def.id}`);
    seen.add(def.id);
    out.push({ id: def.id, version: versionOf(def), title: def.title, def, sites: sitesOf(def) });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

export const SERVER_RULES: ServerRules = {
  launchOnlyByDefault: true,
  earliest: ASSET_FIRST_DAY * DAY,
  latest: ASSET_LAST_DAY * DAY,
  // (Not plan.ts LIMITS.maxDuration, which lets a Sandbox flight last centuries: this bounds what a submission costs to verify.)
  maxDuration: 40 * 365.25 * DAY,
  minRtol: 1e-12,
  maxRtol: 1e-10,
};

/** Every reason the plan may not be submitted for this mission (empty: fine). */
export function checkRules(plan: MissionPlan, def: MissionDefinition, rules: ServerRules = SERVER_RULES): RuleIssue[] {
  const out: RuleIssue[] = checkPlanConformance(def, plan).map((i) => ({ code: i.code, path: i.path, message: i.message }));
  const add = (code: string, path: string, message: string) => out.push({ code, path, message });
  const missionSaysStart = def.rules?.launchOnly !== undefined || def.start !== undefined;
  if (rules.launchOnlyByDefault && !missionSaysStart && plan.start.kind !== 'launch') add('start-kind', 'start.kind', 'leaderboard flights must start with a launch');
  if (!(plan.epoch >= rules.earliest && plan.epoch + plan.duration <= rules.latest)) add('date', 'epoch', `the whole flight must lie between ${isoOf(rules.earliest)} and ${isoOf(rules.latest)}`);
  if (def.maxDuration === undefined) {
    const maxTime = def.objectives.find((o) => o.kind === 'max-time');
    const limit = Math.min(rules.maxDuration, maxTime && maxTime.kind === 'max-time' ? maxTime.max : Infinity);
    if (!(plan.duration <= limit)) add('duration', 'duration', `the flight may last at most ${(limit / DAY).toFixed(2)} days for this mission`);
  }
  if (!(plan.rtol >= rules.minRtol && plan.rtol <= rules.maxRtol)) add('rtol', 'rtol', `integrator tolerance must be in [${rules.minRtol}, ${rules.maxRtol}]`);
  return out;
}

/** J2000 is 2000-01-01T12:00 TT; TDB-UTC differs by about a minute, irrelevant for a message. */
function isoOf(tdb: number): string {
  return new Date(Date.UTC(2000, 0, 1, 12) + tdb * 1000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------- engine

export interface EngineOptions {
  /** The flight (a stand-in: there is no physics here). */
  readonly fly: (plan: MissionPlan, m: MissionInfo, opts: VerifyOptions) => Verdict;
  /** Replace the catalog (tests). */
  readonly catalog?: readonly MissionDefinition[];
}

export function createEngine(o: EngineOptions): Engine {
  const catalog = buildCatalog(o.catalog ?? defaultCatalog());
  const byId = new Map(catalog.map((m) => [m.id, m]));
  return {
    model: PHYSICS_MODEL,
    fingerprint: WORLD_FINGERPRINT,
    physicsVersion: `${PHYSICS_MODEL}.${WORLD_FINGERPRINT}`,
    missions: () => catalog,
    mission: (id) => byId.get(id),
    decode: (s) => {
      const plan = decodePlan(s);
      // decodePlan checks the format only; also the launch semantics (site, azimuth corridor, altitude).
      const issues = validatePlanIssues(plan);
      if (issues.length > 0) throw new PlanError(`invalid plan: ${issues.map((i) => i.message).join('; ')}`);
      return plan;
    },
    encode: encodePlan,
    checkRules: (plan, m) => checkRules(plan, m.def),
    missingChunks: () => 0,
    verify: o.fly,
  };
}

export { PlanError, LIMITS as PLAN_LIMITS, YEAR };
export type { MissionPlan };

/**
 * The reference engine behind the verifier protocol (engine.ts Invoke), as
 * core/src/bin/lambda.rs `direct` answers it: lets the unit tests run the
 * service with a fake `fly`. A 'timeout' verdict of
 * the fly throws (as a verifier that does not answer).
 */
export function tsInvoke(e: Engine): Invoke {
  return async (req) => {
    const physics = e.physicsVersion;
    const rej = (error: string, message: string, detail?: unknown): VerifierReply => ({ physics, ok: false, error: error as never, message, ...(detail === undefined ? {} : { detail }) });
    const m = e.mission(req.missionId);
    if (!m) return rej('unknown-mission', `no mission "${req.missionId.slice(0, 40)}"`);
    if (m.version !== req.missionVersion) return rej('mission-version', `mission "${req.missionId}" is now version ${m.version}; your plan was made for version ${req.missionVersion.slice(0, 32)}. Reload to get the current mission.`, { current: m.version });
    let plan: MissionPlan;
    try {
      plan = e.decode(req.plan);
    } catch (x) {
      if (x instanceof PlanError) return rej('invalid-plan', x.message);
      throw x;
    }
    if (!req.allowVersionMismatch && (plan.model !== e.model || plan.data !== e.fingerprint)) {
      return rej(
        'version-mismatch',
        `this plan was made for ${plan.model < e.model ? 'an older' : plan.model > e.model ? 'a newer' : 'a different'} version of the game (physics model ${plan.model} / data ${plan.data}); the leaderboard runs model ${e.model} / data ${e.fingerprint}. Reload the game and fly it again.`,
        { expected: { model: e.model, data: e.fingerprint }, got: { model: plan.model, data: plan.data } },
      );
    }
    // Only a flight that has been flown can be judged: an unfired burn has no error yet (verify.rs).
    const unflown = plan.model >= SEED_MODEL ? plan.burns.findIndex((b) => b.seed === undefined) : -1;
    if (unflown >= 0) return rej('not-flown', `burn ${unflown + 1} has not been flown yet; fly the whole plan before submitting it`);
    const issues = e.checkRules(plan, m);
    if (issues.length > 0) return rej('rule-violation', issues.map((i) => i.message).join('; '), { issues });
    const site = siteOfPlan(plan);
    if (req.op === 'check') return { physics, ok: true, site };
    const v = e.verify(plan, m, { deadline: Date.now() + 3_600_000, maxSteps: req.maxSteps ?? 100_000, allowVersionMismatch: req.allowVersionMismatch });
    if (v.status === 'timeout') throw new Error('timed out');
    const { ms: _ms, status, ...rest } = v;
    return { physics, ok: true, site, flight: { ...rest, status } };
  };
}
