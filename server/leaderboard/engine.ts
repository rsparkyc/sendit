/**
 * The leaderboard's engine: the mission catalog and the verdict on a plan.
 * The verdict comes from the Rust core's native verifier (core/src/bin/lambda.rs,
 * its own Lambda function), invoked synchronously; this file holds no physics
 * and imports nothing from src/physics or src/mission.
 *
 *  - catalog: the campaign definitions as the core embeds them
 *    (core/data/mission-data.json: id, version, title, launch sites), so the
 *    read routes and the mission/version check need no invocation;
 *  - check: the cheap part of the verdict (decode, launch validation, physics
 *    version, leaderboard rules), before the rate limits;
 *  - verify: check + replay + objectives within a deterministic step budget.
 *
 * The transport is an `Invoke` function: Lambda Invoke in production
 * (lambda-invoke.ts), the binary through a local Runtime API in tests
 * (native-verifier.ts), or the test reference (check-engine.ts, test
 * only) through `tsInvoke` in the unit tests.
 */
import type { ErrorCode } from '../../src/leaderboard/api';
import missionData from '../../core/data/mission-data.json';

/**
 * True if a higher score is better (objectives.ts: "Combined score (higher is
 * better)"). If the scoring ever becomes a cost, flip this one constant (and
 * bump every mission version).
 */
export const SCORE_HIGHER_IS_BETTER = true;

/** The parts of a mission definition the leaderboard reads (a structural subset of src/mission's MissionDefinition). */
export interface MissionDef {
  readonly id: string;
  readonly title: string;
  readonly version?: number | string;
  readonly rules?: { readonly sites?: readonly string[] };
  readonly launchSites?: readonly ({ readonly site: string; readonly offered: true; readonly deltaV: number; readonly time: number; readonly maxDeltaV: number; readonly maxTime: number } | { readonly site: string; readonly offered: false; readonly reason: string })[];
}

export interface MissionInfo {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly def: MissionDef;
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

/** A refusal, as the leaderboard returns it (service.ts `fail`). */
export interface Rejection {
  readonly ok: false;
  readonly error: ErrorCode;
  readonly message: string;
  readonly detail?: unknown;
}

export interface Checked {
  readonly ok: true;
  /** Board key of the site the plan launches from ('state' for a free state start). */
  readonly site: string;
}

/** The flight's result, as the score cache keeps it. */
export interface Verdict {
  /** 'ok': flew and evaluated. 'timeout': the verifier did not answer in time (not cached). Anything else: no score. */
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
  readonly steps: number;
}

export interface VerifyOptions {
  /** Integrator step budget (deterministic: the verdict does not depend on the machine). */
  readonly maxSteps: number;
  /** Re-verification of stored plans made against an older physics / data version. */
  readonly allowVersionMismatch?: boolean;
}

/** The verifier's request (core/src/bin/lambda.rs `direct`). */
export interface VerifierRequest {
  readonly op: 'check' | 'verify';
  readonly missionId: string;
  readonly missionVersion: string;
  readonly plan: string;
  readonly maxSteps?: number;
  readonly allowVersionMismatch?: boolean;
  /** A definition outside the core's catalog (a stored mission, missions.ts): checked against instead of a lookup by id. */
  readonly mission?: MissionDef;
}

/** The verifier's reply. `physics`: model.fingerprint of the build that answered. */
export type VerifierReply = { readonly physics: string } & (Rejection | (Checked & { readonly flight?: Omit<Verdict, 'status'> & { status: Exclude<Verdict['status'], 'timeout'> } }));

/** One call to the verifier. Throws when it cannot answer (unreachable, timed out, crashed). */
export type Invoke = (req: VerifierRequest) => Promise<VerifierReply>;

/** Everything the service needs to judge plans. */
export interface Engine {
  readonly model: number;
  readonly fingerprint: string;
  /** `${model}.${fingerprint}`: the physics version entries are verified under. */
  readonly physicsVersion: string;
  missions(): readonly MissionInfo[];
  mission(id: string): MissionInfo | undefined;
  /** Decode, launch validation, physics version (unless allowed to differ) and rules; no replay. */
  check(plan: string, m: MissionInfo, opts?: { allowVersionMismatch?: boolean }): Promise<Checked | Rejection>;
  /** check, then the replay and objectives. A verifier that cannot answer gives status 'timeout'. */
  verify(plan: string, m: MissionInfo, opts: VerifyOptions): Promise<Rejection | (Checked & { readonly verdict: Verdict })>;
}

// ------------------------------------------------------------------ catalog

interface DataSite {
  readonly id: string;
  readonly name: string;
}

const DATA = missionData as unknown as { physicsModel: number; fingerprint: string; sites: readonly DataSite[]; campaign: readonly MissionDef[] };

/** Model and data fingerprint of the physics the core embeds (core/data/mission-data.json). */
export const PHYSICS = { model: DATA.physicsModel, fingerprint: DATA.fingerprint };

const VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/;

/** The definition's version as a string, or undefined (unversioned definitions are not on the leaderboard). */
export function versionOf(def: MissionDef): string | undefined {
  const v = def.version;
  if ((typeof v === 'number' && Number.isInteger(v) && v >= 0) || (typeof v === 'string' && VERSION_RE.test(v))) return String(v);
  return undefined;
}

/** objectives.ts allowedSites: the offered sites that the rules allow. */
function allowedSites(def: MissionDef): readonly string[] | undefined {
  const offered = def.launchSites?.filter((s) => s.offered).map((s) => s.site);
  const r = def.rules?.sites;
  return offered && r ? offered.filter((x) => r.includes(x)) : (offered ?? r);
}

function sitesOf(def: MissionDef, table: readonly DataSite[]): SiteInfo[] {
  const allowed = allowedSites(def);
  const out = table.map((s): SiteInfo => {
    const o = def.launchSites?.find((x) => x.site === s.id);
    if (o && o.offered) return { id: s.id, name: s.name, offered: true, deltaV: o.deltaV, time: o.time, maxDeltaV: o.maxDeltaV, maxTime: o.maxTime };
    if (o) return { id: s.id, name: s.name, offered: false, reason: o.reason };
    return allowed === undefined || allowed.includes(s.id) ? { id: s.id, name: s.name, offered: true } : { id: s.id, name: s.name, offered: false, reason: 'not offered for this mission' };
  });
  return [...out.filter((s) => s.offered), ...out.filter((s) => !s.offered)];
}

export function buildCatalog(defs: readonly MissionDef[], table: readonly DataSite[] = DATA.sites): MissionInfo[] {
  const seen = new Set<string>();
  const out: MissionInfo[] = [];
  for (const def of defs) {
    const version = versionOf(def);
    if (version === undefined) continue;
    if (seen.has(def.id)) throw new Error(`leaderboard: duplicate mission id ${def.id}`);
    seen.add(def.id);
    out.push({ id: def.id, version, title: def.title, def, sites: sitesOf(def, table) });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

// ---------------------------------------------------------------------- engine

export interface EngineOptions {
  readonly invoke: Invoke;
  /** Replace the catalog (tests). Default: the core's campaign. */
  readonly catalog?: readonly MissionDef[];
  /** Replace the physics version (tests). Default: the core's. */
  readonly physics?: { readonly model: number; readonly fingerprint: string };
}

export function createEngine(o: EngineOptions): Engine {
  const catalog = buildCatalog(o.catalog ?? DATA.campaign);
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const { model, fingerprint } = o.physics ?? PHYSICS;
  const physicsVersion = `${model}.${fingerprint}`;
  const call = async (req: VerifierRequest): Promise<VerifierReply> => {
    const r = await o.invoke(req);
    // The verifier and this bundle come from one commit; a different build would rank under the wrong version.
    if (o.physics === undefined && r.physics !== physicsVersion) throw new Error(`verifier runs physics ${r.physics}, this server ${physicsVersion}`);
    return r;
  };
  // A mission that is not this catalog's own (a stored mission) travels with the request.
  const inline = (m: MissionInfo): { mission?: MissionDef } => (byId.get(m.id) === m ? {} : { mission: m.def });
  return {
    model,
    fingerprint,
    physicsVersion,
    missions: () => catalog,
    mission: (id) => byId.get(id),
    async check(plan, m, opts = {}) {
      const r = await call({ op: 'check', missionId: m.id, missionVersion: m.version, plan, ...(opts.allowVersionMismatch ? { allowVersionMismatch: true } : {}), ...inline(m) });
      return r.ok ? { ok: true, site: r.site } : { ok: false, error: r.error, message: r.message, ...(r.detail === undefined ? {} : { detail: r.detail }) };
    },
    async verify(plan, m, opts) {
      let r: VerifierReply;
      try {
        r = await call({ op: 'verify', missionId: m.id, missionVersion: m.version, plan, maxSteps: opts.maxSteps, ...(opts.allowVersionMismatch ? { allowVersionMismatch: true } : {}), ...inline(m) });
      } catch (e) {
        const reason = `verifier did not answer: ${(e as Error).message}`;
        return { ok: true, site: '', verdict: { status: 'timeout', success: false, score: 0, deltaV: 0, missionTime: 0, digest: '', outcome: 'timeout', reason, objectives: [], steps: 0 } };
      }
      if (!r.ok) return { ok: false, error: r.error, message: r.message, ...(r.detail === undefined ? {} : { detail: r.detail }) };
      if (!r.flight) throw new Error('verifier reply without a flight');
      const f = r.flight;
      return { ok: true, site: r.site, verdict: { status: f.status, success: f.success, score: f.score, deltaV: f.deltaV, missionTime: f.missionTime, digest: f.digest, outcome: f.outcome, reason: f.reason, objectives: f.objectives, steps: f.steps } };
    },
  };
}
