//! The leaderboard's verification as one call: plan string, mission id,
//! mission version (and the site the caller files it under) -> accepted with
//! the leaderboard keys and digest, or rejected with the code and message
//! the leaderboard would return. Mirrors, in order, what
//! server/leaderboard/service.ts `submit` does after its field, secret, name
//! and rate-limit checks, with server/leaderboard/engine.ts as the engine:
//! missionAt (id, version), decode (decodePlan + validatePlanIssues), the
//! physics version check, checkRules (checkPlanConformance + SERVER_RULES),
//! then the replay (missionReplayOptions + the step budget) and evaluate
//! with the plan, mapped through `verdict` and submit's status checks.
//! The wall-clock deadline of the former TypeScript engine is replaced by
//! deterministic bounds (a verdict must not depend on the machine's speed):
//! the integrator step budget and the plan layer's span limits; see Verifier.
//! The leaderboard Lambda (server/leaderboard) calls `check` and `fly`
//! separately through src/bin/lambda.rs, around its rate limits and score cache.

use crate::fixture::World;
use crate::mission::jsfmt::{fixed, num};
use crate::mission::mdata::MissionData;
use crate::mission::objectives::*;
use crate::mission::plan::{decode_plan, validate_plan_issues, LaunchCheck, Plan, Start};
use crate::mission::replay::{replay, MissionWorld, ReplayOptions};

#[derive(Clone, Debug, PartialEq)]
pub struct ObjectiveSummary {
    pub kind: String,
    pub ok: bool,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Verdict {
    Accepted {
        score: f64,
        /// keys.deltaV / 10, m/s.
        delta_v: f64,
        /// keys.time, s.
        mission_time: f64,
        digest: String,
        site: String,
        steps: u64,
        objectives: Vec<ObjectiveSummary>,
    },
    Rejected {
        code: &'static str,
        message: String,
        /// objectives-not-met only: the flight's outcome, reason, objectives and digest.
        flight: Option<(String, String, Vec<ObjectiveSummary>, String)>,
    },
}

fn reject(code: &'static str, message: String) -> Verdict {
    Verdict::Rejected { code, message, flight: None }
}

/// versionOf for a versioned definition (a non-negative integer); None otherwise
/// (the content-hash versions of unversioned definitions are not ported: every
/// leaderboard mission has a version).
pub fn version_of(m: &Mission) -> Option<String> {
    match m.version {
        Some(v) if v >= 0.0 && v.floor() == v && v.is_finite() => Some(num(v)),
        _ => None,
    }
}

/// siteOfPlan.
pub fn site_of_plan(plan: &Plan) -> String {
    match &plan.start {
        Start::Launch { site, .. } => site.clone(),
        Start::State { .. } => "state".into(),
    }
}

fn slice16(s: &str, n: usize) -> String {
    let u: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&u)
}

/// `new Date(Date.UTC(2000, 0, 1, 12) + tdb * 1000).toISOString().slice(0, 10)`.
pub fn iso_date(tdb: f64) -> String {
    let ms = 946_728_000_000.0 + tdb * 1000.0;
    let days = (ms / 86_400_000.0).floor() as i64;
    // Civil date from days since 1970-01-01 (H. Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    if (0..=9999).contains(&y) { format!("{y:04}-{m:02}-{d:02}") } else { format!("{}{:06}-{m:02}-{d:02}", if y < 0 { "-" } else { "+" }, y.abs()) }
}

/// engine.ts checkRules: the conformance issues, then the server's own rules.
pub fn check_rules(plan: &Plan, def: &Mission, d: &MissionData) -> Vec<ConformanceIssue> {
    let rules = &d.leaderboard;
    let mut out = check_plan_conformance(def, plan, d.default_ascent_time_s, d.default_downrange_deg);
    // `rules.launchOnly !== undefined`: the Rust rules keep launchOnly as a bool, so a
    // definition with rules but no launchOnly counts as saying it (none in the catalog).
    let mission_says_start = def.rules.as_ref().is_some_and(|r| r.launch_only) || def.start.is_some();
    if rules.launch_only_by_default && !mission_says_start && !matches!(plan.start, Start::Launch { .. }) {
        out.push(ConformanceIssue { code: "start-kind", path: "start.kind".into(), message: "leaderboard flights must start with a launch".into() });
    }
    if !(plan.epoch >= rules.earliest && plan.epoch + plan.duration <= rules.latest) {
        out.push(ConformanceIssue { code: "date", path: "epoch".into(), message: format!("the whole flight must lie between {} and {}", iso_date(rules.earliest), iso_date(rules.latest)) });
    }
    if def.max_duration.is_none() {
        let max_time = def.objectives.iter().find_map(|o| if let Objective::MaxTime(m) = o { Some(*m) } else { None });
        let limit = js_min(rules.max_duration, max_time.unwrap_or(f64::INFINITY));
        if !(plan.duration <= limit) {
            out.push(ConformanceIssue { code: "duration", path: "duration".into(), message: format!("the flight may last at most {} days for this mission", fixed(limit / 86400.0, 2)) });
        }
    }
    if !(plan.rtol >= rules.min_rtol && plan.rtol <= rules.max_rtol) {
        out.push(ConformanceIssue { code: "rtol", path: "rtol".into(), message: format!("integrator tolerance must be in [{}, {}]", num(rules.min_rtol), num(rules.max_rtol)) });
    }
    out
}

/// The replay's own result as the leaderboard caches it (engine.ts `Verdict`
/// without the wall-clock fields): status 'ok' (flew and evaluated; `success`
/// says whether every objective was met), 'limit' (step or event budget),
/// 'invalid' (the replay refused the plan) or 'error' (physics error).
#[derive(Clone, Debug, PartialEq)]
pub struct Flight {
    pub status: &'static str,
    pub success: bool,
    pub score: f64,
    /// keys.deltaV / 10, m/s (0 without keys).
    pub delta_v: f64,
    /// keys.time, s (0 without keys).
    pub mission_time: f64,
    pub digest: String,
    pub outcome: String,
    pub reason: String,
    pub objectives: Vec<ObjectiveSummary>,
    pub steps: u64,
}

/// Most built ephemeris chunks kept between verifications by default (the
/// TypeScript engine's MAX_CHUNKS). A plan's own span (at most the plan
/// layer's maxDuration, about 116 chunks of 128 days) always fits.
pub const DEFAULT_MAX_CHUNKS: usize = 160;
const CHUNK_MARGIN: f64 = 3600.0;

/// The verifier: the world (ephemeris with chunks built on demand, from the
/// checkpoint asset when given) and the pole tables, kept across calls.
/// The work of one verification is bounded deterministically: by `max_steps`
/// integrator steps (the replay's step-limit) and by the plan layer's limits
/// on the flight's span (the chunks it can need). Built chunks are kept LRU,
/// at most `max_chunks` of them between verifications (the current plan's
/// span is never evicted; chunks rebuild bit-identically from checkpoints).
pub struct Verifier<'d> {
    pub world: MissionWorld<'d>,
    pub poles: Poles,
    pub max_steps: u64,
    pub max_chunks: usize,
    last_use: std::collections::HashMap<i64, u64>,
    clock: u64,
}

impl<'d> Verifier<'d> {
    pub fn new(d: &'d MissionData, asset: Option<&[u8]>) -> Result<Verifier<'d>, String> {
        let w: World = crate::data::world();
        let (eph, fm) = crate::data::ephemeris(&w, asset, Some(&d.checkpoint_version))?;
        let poles = Poles::new(&w, d);
        Ok(Verifier { world: MissionWorld { eph, fm, d }, poles, max_steps: d.leaderboard.max_steps, max_chunks: DEFAULT_MAX_CHUNKS, last_use: std::collections::HashMap::new(), clock: 0 })
    }

    /// Ephemeris chunks built right now.
    pub fn built_chunks(&self) -> usize {
        self.world.eph.built_chunks().len()
    }

    /// The cheap part of the verdict (no replay), in the leaderboard's order:
    /// mission id and version, strict decode + launch validation, the physics
    /// version (unless `allow_version_mismatch`: re-verification of stored
    /// plans), the leaderboard rules. The decoded plan and its mission, or the rejection.
    pub fn check(&self, plan_str: &str, mission_id: &str, mission_version: &str, allow_version_mismatch: bool) -> Result<(Plan, &'d Mission), Verdict> {
        let d = self.world.d;
        let m = match d.campaign.iter().find(|m| m.id == mission_id && version_of(m).is_some()) {
            Some(m) => m,
            None => return Err(reject("unknown-mission", format!("no mission \"{}\"", slice16(mission_id, 40)))),
        };
        let plan = self.check_mission(plan_str, m, mission_version, allow_version_mismatch)?;
        Ok((plan, m))
    }

    /// `check` against a given definition instead of the catalog's (a stored
    /// mission, server/leaderboard/missions.ts: its definition comes with the
    /// request). The same checks in the same order after the id lookup.
    pub fn check_mission(&self, plan_str: &str, m: &Mission, mission_version: &str, allow_version_mismatch: bool) -> Result<Plan, Verdict> {
        let d = self.world.d;
        let mission_id = m.id.as_str();
        let mv = match version_of(m) {
            Some(v) => v,
            None => return Err(reject("unknown-mission", format!("no mission \"{}\"", slice16(mission_id, 40)))),
        };
        if mv != mission_version {
            return Err(reject("mission-version", format!("mission \"{mission_id}\" is now version {mv}; your plan was made for version {}. Reload to get the current mission.", slice16(mission_version, 32))));
        }
        let plan = match decode_plan(plan_str, d) {
            Ok(p) => p,
            Err(e) => return Err(reject("invalid-plan", e)),
        };
        let issues = validate_plan_issues(&plan, d, LaunchCheck::Full, None);
        if !issues.is_empty() {
            return Err(reject("invalid-plan", format!("invalid plan: {}", issues.iter().map(|i| i.message.as_str()).collect::<Vec<_>>().join("; "))));
        }
        if !allow_version_mismatch && (plan.model != d.physics_model || plan.data != d.fingerprint) {
            let rel = if plan.model < d.physics_model { "an older" } else if plan.model > d.physics_model { "a newer" } else { "a different" };
            return Err(reject(
                "version-mismatch",
                format!("this plan was made for {rel} version of the game (physics model {} / data {}); the leaderboard runs model {} / data {}. Reload the game and fly it again.", plan.model, plan.data, d.physics_model, d.fingerprint),
            ));
        }
        let issues = check_rules(&plan, m, d);
        if !issues.is_empty() {
            return Err(reject("rule-violation", issues.iter().map(|i| i.message.as_str()).collect::<Vec<_>>().join("; ")));
        }
        Ok(plan)
    }

    /// Replay + evaluate a checked plan within `max_steps` (engine.ts realFly
    /// and `verdict`, without the wall-clock deadline), then trim the chunk cache.
    pub fn fly(&mut self, plan: &Plan, m: &Mission, max_steps: u64, allow_version_mismatch: bool) -> Flight {
        let mut ro: ReplayOptions = mission_replay_options(m);
        ro.max_steps = Some(max_steps);
        ro.allow_version_mismatch = allow_version_mismatch;
        let r = replay(plan, &mut self.world, &ro, None, None);
        let status = match r.outcome {
            "step-limit" | "event-limit" => "limit",
            "invalid-plan" | "version-mismatch" | "unsupported-start" => "invalid",
            "physics-error" => "error",
            _ => "ok",
        };
        let f = if status != "ok" {
            Flight { status, success: false, score: 0.0, delta_v: 0.0, mission_time: 0.0, digest: r.digest.clone(), outcome: r.outcome.to_string(), reason: r.reason.clone(), objectives: Vec::new(), steps: r.steps }
        } else {
            let ev = evaluate(m, &r, &mut self.world, &mut self.poles, plan.epoch, Some(plan));
            let mut objectives: Vec<ObjectiveSummary> = ev.objectives.iter().map(|x| ObjectiveSummary { kind: x.objective.kind().into(), ok: x.ok, detail: x.detail.clone() }).collect();
            for v in ev.rule_violations.iter().flatten() {
                objectives.push(ObjectiveSummary { kind: "rule".into(), ok: false, detail: v.clone() });
            }
            let (score, delta_v, mission_time) = match &ev.keys {
                Some(k) => (k.score, k.delta_v / 10.0, k.time),
                None => (0.0, 0.0, 0.0),
            };
            Flight { status, success: ev.success && ev.keys.is_some(), score, delta_v, mission_time, digest: r.digest.clone(), outcome: r.outcome.to_string(), reason: r.reason.clone(), objectives, steps: r.steps }
        };
        self.trim_chunks(plan);
        f
    }

    /// Keep at most `max_chunks` built chunks: evict the least recently used
    /// outside this plan's span (engine.ts `prepare`, done after the flight).
    fn trim_chunks(&mut self, plan: &Plan) {
        let eph = &mut self.world.eph;
        let a = eph.chunk_index(plan.epoch - CHUNK_MARGIN);
        let b = eph.chunk_index(plan.epoch + plan.duration + CHUNK_MARGIN);
        self.clock += 1;
        for k in a..=b {
            if eph.has_chunk(k) {
                self.last_use.insert(k, self.clock);
            }
        }
        let built = eph.built_chunks();
        if built.len() > self.max_chunks {
            let excess = built.len() - self.max_chunks;
            let mut victims: Vec<i64> = built.into_iter().filter(|&k| k < a || k > b).collect();
            victims.sort_by_key(|k| (self.last_use.get(k).copied().unwrap_or(0), *k));
            victims.truncate(excess);
            eph.evict(&victims);
            for k in &victims {
                self.last_use.remove(k);
            }
        }
    }

    /// The leaderboard's verdict on a submission. `site`: the board the caller
    /// files it under (None: the plan's own, siteOfPlan); a different site is
    /// rejected with 'site-mismatch' (the leaderboard derives the site from the plan).
    pub fn verify(&mut self, plan_str: &str, mission_id: &str, mission_version: &str, site: Option<&str>) -> Verdict {
        let (plan, m) = match self.check(plan_str, mission_id, mission_version, false) {
            Ok(x) => x,
            Err(v) => return v,
        };
        let plan_site = site_of_plan(&plan);
        if let Some(s) = site {
            if s != plan_site {
                return reject("site-mismatch", format!("the plan launches from {plan_site}, not {s}"));
            }
        }
        let f = self.fly(&plan, m, self.max_steps, false);
        match f.status {
            "limit" => reject("replay-limit", format!("the flight is too expensive to verify: {}", f.reason)),
            "invalid" => reject("invalid-plan", f.reason),
            "error" => reject("invalid-plan", format!("the physics refused this plan: {}", f.reason)),
            _ if f.success => Verdict::Accepted { score: f.score, delta_v: f.delta_v, mission_time: f.mission_time, digest: f.digest, site: plan_site, steps: f.steps, objectives: f.objectives },
            _ => Verdict::Rejected { code: "objectives-not-met", message: "the flight does not complete the mission".into(), flight: Some((f.outcome, f.reason, f.objectives, f.digest)) },
        }
    }
}
