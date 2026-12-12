/**
 * Leaderboard HTTP API: request and response shapes, shared by the browser
 * client (client.ts) and the server (server/leaderboard). Types, and the ALL_SITES constant.
 *
 * Routes (same origin, under /api/leaderboard):
 *   GET  /api/leaderboard/missions                         -> MissionsResponse
 *   GET  /api/leaderboard/board?mission=&version=&board=&site=&limit=&cursor=  -> BoardResponse
 *   POST /api/leaderboard/submit   SubmitRequest            -> SubmitResponse
 *   POST /api/leaderboard/me       MeRequest                -> MeResponse
 *   POST /api/leaderboard/core-report CoreReport            -> 202 { ok: true } (telemetry, logged only)
 *   GET  /api/leaderboard/plan?mission=&version=&board=&site=&pid= -> PlanResponse (403 unless the deployment exposes plans)
 *   GET  /api/leaderboard/stored-missions                  -> StoredMissionsResponse (missions saved without a build)
 *   POST /api/leaderboard/admin/missions SaveMissionRequest -> SaveMissionResponse (operator only: a direct
 *        Lambda invocation of the submit function; refused with `forbidden` through the site, see
 *        server/leaderboard/missions.ts)
 * Every error is an ErrorResponse with the HTTP status listed at ErrorCode.
 *
 * LAUNCH SITES. Every board (combined, delta-v, time) exists per launch site
 * and for all sites together. `site` is a launch-site id (one the mission
 * offers: MissionsResponse.missions[].sites) or ALL_SITES ('all', the default,
 * so calls without `site` get the all-sites boards). A player has one row per
 * site on each site board; on an all-sites board, one row (their best over
 * every site) labeled with the site it was flown from. Every row says its site.
 */

/** The `site` value for the all-sites boards. */
export const ALL_SITES = 'all';
/** A launch-site id, or ALL_SITES. */
export type SiteFilter = string;

export type BoardId = 'combined' | 'deltaV' | 'time';

export interface SubmitRequest {
  readonly missionId: string;
  readonly missionVersion: string;
  /** Encoded plan (src/mission/plan.ts encodePlan). */
  readonly plan: string;
  /** Display name, free text (cleaned by the server; see the response for what is shown). */
  readonly name: string;
  /** The player's secret (client.ts makes and keeps it). */
  readonly secret: string;
}

export interface MeRequest {
  readonly missionId: string;
  readonly missionVersion: string;
  readonly secret: string;
  /** Launch-site id or ALL_SITES (default). */
  readonly site?: SiteFilter;
}

/**
 * POST /api/leaderboard/core-report -> 202 { ok: true }. Telemetry for the
 * Rust core (src/app/core-report.ts): a core error (the module did not load,
 * or a run failed), logged by the server (CloudWatch, "msg":"core-report"), never
 * stored. No personal data. Rate-limited per address and overall.
 */
export interface CoreReport {
  readonly kind: 'error';
  /** Always 'on' (the core is the only engine; kept for the log format). */
  readonly mode: 'on';
  /** Which part of the app ran the core. */
  readonly surface: 'replay' | 'pool' | 'planner';
  /** Mission id (a-z, 0-9, '-'), or null (sandbox, or not known). */
  readonly missionId: string | null;
  /** The flight's digest (16 hex), or null (not known). */
  readonly digest: string | null;
  /** Browser engine family (from the user agent; the UA string is not sent). */
  readonly browser: 'chromium' | 'webkit' | 'firefox' | 'other';
  /** The error message (printable ASCII, at most 200 characters). */
  readonly field: string;
}

export interface Values {
  /** Combined score as computed by the mission layer (higher is better with the current formula). */
  readonly score: number;
  /** m/s */
  readonly deltaV: number;
  /** Seconds from liftoff to the last goal. */
  readonly missionTime: number;
}

export interface PlayerInfo {
  readonly name: string;
  /** 5 characters derived from the player's secret, shown next to the name. */
  readonly tag: string;
  /** Opaque public entry id. */
  readonly pid: string;
}

export interface RankInfo extends Values {
  /** 1-based; null when beyond the server's counting cap (then `beyond` is that cap). */
  readonly rank: number | null;
  readonly beyond?: number;
  /** ISO time of the submission that set this result. */
  readonly submittedAt: string;
  /** Launch site this result was flown from. */
  readonly site: string;
}

export interface BoardEntry extends Values {
  readonly rank: number;
  readonly pid: string;
  readonly name: string;
  readonly tag: string;
  readonly submittedAt: string;
  /** Launch site this result was flown from (on an all-sites board, where the player's best came from). */
  readonly site: string;
}

/** A launch site's standing in a mission. */
export interface MissionSite {
  /** Launch-site id (src/mission/data/launch-sites.json). */
  readonly id: string;
  readonly name: string;
  /** False: plans from this site are refused (rule-violation, code launch-site); `reason` says why. */
  readonly offered: boolean;
  readonly reason?: string;
  /** Offered campaign sites: the reference solution from this site (delta-v m/s, time s) and this site's limits. */
  readonly deltaV?: number;
  readonly time?: number;
  readonly maxDeltaV?: number;
  readonly maxTime?: number;
}

export interface MissionsResponse {
  /** The physics a plan must be made with (plan.model / plan.data). */
  readonly physics: { readonly model: number; readonly data: string };
  /** `sites`: every launch site, offered ones first. */
  readonly missions: readonly { readonly id: string; readonly version: string; readonly title: string; readonly sites: readonly MissionSite[] }[];
  readonly exposePlans: boolean;
}

export interface BoardResponse {
  readonly mission: string;
  readonly version: string;
  readonly board: BoardId;
  /** Launch-site id or ALL_SITES, as requested. */
  readonly site: SiteFilter;
  readonly entries: readonly BoardEntry[];
  /** Pass as `cursor` for the next page; null at the end. */
  readonly next: string | null;
}

export interface SubmitResponse {
  readonly mission: string;
  readonly version: string;
  /** Launch site the flight was flown from. */
  readonly site: string;
  /** What the server computed (never what the client claimed). */
  readonly result: Values & { readonly digest: string };
  /** All-sites boards on which this flight became the player's best. */
  readonly improved: Readonly<Record<BoardId, boolean>>;
  readonly player: PlayerInfo;
  /** The player's all-sites ranks (each RankInfo says which site that best came from). */
  readonly ranks: Readonly<Record<BoardId, RankInfo | null>>;
  /** The same for this flight's site boards. */
  readonly siteImproved: Readonly<Record<BoardId, boolean>>;
  readonly siteRanks: Readonly<Record<BoardId, RankInfo | null>>;
}

export interface MeResponse {
  readonly mission: string;
  readonly version: string;
  /** Launch-site id or ALL_SITES, as requested. */
  readonly site: SiteFilter;
  /** Null if this secret has no entry for the mission version. */
  readonly player: PlayerInfo | null;
  /** Ranks on that site's boards (null where the player has no result there). */
  readonly ranks: Readonly<Record<BoardId, RankInfo | null>>;
}

export interface PlanResponse {
  readonly pid: string;
  readonly board: BoardId;
  readonly site: SiteFilter;
  readonly plan: string;
}

/**
 * Error codes (HTTP status):
 *  bad-request 400, unexpected-field 400 (e.g. a client-supplied score), bad-secret 400, bad-name 400,
 *  name-rejected 422, body-too-large 413, not-found 404, method-not-allowed 405,
 *  unknown-mission 404, mission-version 409 (detail.current), version-mismatch 409 (detail.expected / detail.got),
 *  invalid-plan 422, rule-violation 422 (detail.issues), objectives-not-met 422 (detail.objectives),
 *  replay-limit 422 (the flight needs more integrator steps or events than allowed),
 *  rate-limited 429 (retryAfter), replay-timeout 503 (retryAfter), plans-not-public 403, forbidden 403, server-error 500.
 */
export type ErrorCode =
  | 'bad-request'
  | 'unexpected-field'
  | 'bad-secret'
  | 'bad-name'
  | 'name-rejected'
  | 'body-too-large'
  | 'not-found'
  | 'method-not-allowed'
  | 'unknown-mission'
  | 'mission-version'
  | 'version-mismatch'
  | 'invalid-plan'
  | 'rule-violation'
  | 'objectives-not-met'
  | 'replay-limit'
  | 'rate-limited'
  | 'replay-timeout'
  | 'plans-not-public'
  | 'forbidden'
  | 'server-error';

export interface ErrorResponse {
  readonly error: ErrorCode;
  readonly message: string;
  readonly detail?: unknown;
  /** Seconds, for rate-limited and replay-timeout. */
  readonly retryAfter?: number;
}

// ------------------------------------------------------------ stored missions

/** A dated event of a stored mission (historical: the real date and altitude, shown next to the replay's). */
export interface StoredMissionEvent {
  readonly label: string;
  /** ISO UTC date of the real event. */
  readonly date: string;
  /** Real altitude, km. */
  readonly altitudeKm: number;
}

/**
 * What an operator saves (scripts/save-mission.ts): a view-only showcase like
 * the bundled historical and hypothetical missions (src/mission/historical.ts),
 * a reference plan and optional objectives the plan must meet.
 */
export interface SaveMissionRequest {
  /** a-z, 0-9 and '-', 1-48 characters; not a campaign mission's id. */
  readonly id: string;
  readonly title: string;
  /** Launch vehicle as shown (a name, not an id). */
  readonly vehicle: string;
  readonly description: string;
  /** How faithful the plan is, caveats. */
  readonly note: string;
  /** Never flown (listed under "Hypothetical missions"), else historical. */
  readonly hypothetical: boolean;
  /** The reference plan, encoded (src/mission/plan.ts encodePlan, as in a share link). */
  readonly plan: string;
  readonly events?: readonly StoredMissionEvent[];
  /** Objectives the reference plan must meet (src/mission/objectives.ts Objective); default none. */
  readonly objectives?: readonly unknown[];
}

/** A stored mission as the server keeps and serves it. */
export interface StoredMission {
  readonly id: string;
  /** 1 on the first save, +1 on each later save. */
  readonly version: number;
  readonly title: string;
  readonly vehicle: string;
  readonly description: string;
  readonly note: string;
  readonly hypothetical: boolean;
  readonly plan: string;
  readonly events: readonly StoredMissionEvent[];
  readonly objectives: readonly unknown[];
  /** The server's replay of the plan at save time. */
  readonly result: { readonly digest: string; readonly deltaV: number; readonly missionTime: number };
  /** Physics version (model.fingerprint) the plan was verified under. */
  readonly physics: string;
  /** ISO time of the save. */
  readonly savedAt: string;
}

export interface StoredMissionsResponse {
  readonly physics: { readonly model: number; readonly data: string };
  /** Only missions verified under the server's current physics, by id. */
  readonly missions: readonly StoredMission[];
}

export interface SaveMissionResponse {
  readonly mission: StoredMission;
  /** True for a new id, false when an existing mission was replaced. */
  readonly created: boolean;
}
