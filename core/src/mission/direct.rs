//! The verifier's direct-invocation protocol (server/leaderboard/engine.ts
//! `VerifierRequest` / `VerifierReply`), shared by the native Lambda
//! (src/bin/lambda.rs) and the WebAssembly module (wasm.rs `verifier_direct`,
//! used by the browser tests' in-process leaderboard):
//!   {op: "check", missionId, missionVersion, plan, allowVersionMismatch?}
//!   {op: "verify", ...the same, maxSteps?}
//! Reply: {physics, ok: true, site[, flight]} or {physics, ok: false, error, message[, detail]}.

use crate::json::Value;
use crate::mission::jsfmt::num;
use crate::mission::mdata::MissionData;
use crate::mission::plan::decode_plan;
use crate::mission::verify::{check_rules, site_of_plan, version_of, ObjectiveSummary, Verdict, Verifier};

/// One request to its reply (JSON text) and the error code ("" when ok).
pub fn direct(v: &mut Verifier<'_>, e: &Value) -> (String, String) {
    let d: &MissionData = v.world.d;
    let op = e.get("op").and_then(|x| x.as_str()).unwrap_or("");
    let s = |k: &str| e.get(k).and_then(|x| x.as_str()).map(str::to_string);
    let physics = jstr(&format!("{}.{}", d.physics_model, d.fingerprint));
    let out = |body: String, code: &str| (format!("{{\"physics\":{physics},{body}}}"), code.to_string());
    let rejected = |code: &str, message: &str, detail: Option<String>| format!("\"ok\":false,\"error\":{},\"message\":{}{}", jstr(code), jstr(message), detail.map(|x| format!(",\"detail\":{x}")).unwrap_or_default());
    let (id, version, plan) = match (s("missionId"), s("missionVersion"), s("plan")) {
        (Some(a), Some(b), Some(c)) if op == "check" || op == "verify" => (a, b, c),
        _ => return out(rejected("bad-request", "op must be check or verify, with string missionId, missionVersion and plan", None), "bad-request"),
    };
    let allow = e.get("allowVersionMismatch").and_then(|x| x.as_bool()) == Some(true);
    let (p, m) = match v.check(&plan, &id, &version, allow) {
        Ok(x) => x,
        Err(Verdict::Rejected { code, message, flight }) => return out(rejected(code, &message, detail_of(d, code, &id, &plan, flight)), code),
        Err(_) => unreachable!("check only rejects"),
    };
    let site = site_of_plan(&p);
    if op == "check" {
        return out(format!("\"ok\":true,\"site\":{}", jstr(&site)), "");
    }
    let max_steps = e.get("maxSteps").and_then(|x| x.as_f64()).filter(|x| *x >= 1.0 && *x <= 1.0e9).map(|x| x as u64).unwrap_or(v.max_steps);
    let f = v.fly(&p, m, max_steps, allow);
    let flight = format!(
        "{{\"status\":{},\"success\":{},\"score\":{},\"deltaV\":{},\"missionTime\":{},\"digest\":{},\"outcome\":{},\"reason\":{},\"objectives\":{},\"steps\":{}}}",
        jstr(f.status),
        f.success,
        num(f.score),
        num(f.delta_v),
        num(f.mission_time),
        jstr(&f.digest),
        jstr(&f.outcome),
        jstr(&f.reason),
        objectives(&f.objectives),
        f.steps
    );
    out(format!("\"ok\":true,\"site\":{},\"flight\":{flight}", jstr(&site)), "")
}

/// The detail object of a rejection, as service.ts sends it (JSON text), or None.
pub fn detail_of(d: &MissionData, code: &str, id: &str, plan_str: &str, flight: Option<(String, String, Vec<ObjectiveSummary>, String)>) -> Option<String> {
    match code {
        "mission-version" => d.campaign.iter().find(|m| m.id == id).and_then(version_of).map(|c| format!("{{\"current\":{}}}", jstr(&c))),
        "version-mismatch" => decode_plan(plan_str, d).ok().map(|p| {
            format!("{{\"expected\":{{\"model\":{},\"data\":{}}},\"got\":{{\"model\":{},\"data\":{}}}}}", d.physics_model, jstr(&d.fingerprint), p.model, jstr(&p.data))
        }),
        "rule-violation" => match (decode_plan(plan_str, d), d.campaign.iter().find(|m| m.id == id)) {
            (Ok(p), Some(m)) => {
                let is: Vec<String> = check_rules(&p, m, d).iter().map(|i| format!("{{\"code\":{},\"path\":{},\"message\":{}}}", jstr(i.code), jstr(&i.path), jstr(&i.message))).collect();
                Some(format!("{{\"issues\":[{}]}}", is.join(",")))
            }
            _ => None,
        },
        "objectives-not-met" => flight.map(|(outcome, reason, objs, digest)| {
            format!("{{\"outcome\":{},\"reason\":{},\"objectives\":{},\"digest\":{}}}", jstr(&outcome), jstr(&reason), objectives(&objs), jstr(&digest))
        }),
        _ => None,
    }
}

pub fn objectives(o: &[ObjectiveSummary]) -> String {
    let v: Vec<String> = o.iter().map(|x| format!("{{\"kind\":{},\"ok\":{},\"detail\":{}}}", jstr(&x.kind), x.ok, jstr(&x.detail))).collect();
    format!("[{}]", v.join(","))
}

/// JSON.stringify of a string.
pub fn jstr(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            '\u{8}' => o.push_str("\\b"),
            '\u{c}' => o.push_str("\\f"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}
