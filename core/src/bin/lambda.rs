//! The leaderboard verdict as an AWS Lambda custom runtime (`provided.al2023`,
//! arm64): `scripts/package-lambda.sh` builds this binary as `bootstrap` and
//! zips it with the checkpoint asset (`checkpoints.bin`, next to it).
//!
//! Contract: the TypeScript submit function's (server/leaderboard/http.ts and
//! service.ts `submit`), for the part that is the verification. A Lambda
//! function URL event (payload 2.0) in, a function URL response out:
//!   POST /api/leaderboard/submit, body {missionId, missionVersion, plan, name, secret}
//!   (the same field checks, body cap and error bodies / HTTP statuses as the
//!   TypeScript service up to and including the verdict), and on acceptance
//!   200 {mission, version, site, result: {score, deltaV, missionTime, digest}}:
//!   the verified part of SubmitResponse (kept for the parity test and hand
//!   checks; production sends no URL traffic here).
//!
//! Production contract: direct invocations from the TypeScript submit function
//! (`direct` below: ops "check" and "verify"), which keeps the HTTP route, the
//! store (score cache, entries, ranks), rate limits, display-name filtering
//! and the read routes. The replay budget is deterministic: MAX_STEPS
//! integrator steps (or the request's maxSteps) plus the plan layer's span
//! limits; MAX_CHUNKS bounds the chunk cache (LRU, default 160).
//!
//! Runtime client: hand-written over std::net (the Runtime API is three
//! plain HTTP/1.1 calls on localhost), so the crate keeps zero dependencies;
//! the official `lambda_runtime` crate pulls in tokio, hyper and serde
//! (~100 crates) for the same three calls.
//!
//! One Verifier is created at init and kept across invocations, so the
//! ephemeris chunks it builds stay warm.
//!
//!   bootstrap                 the Lambda loop (AWS_LAMBDA_RUNTIME_API)
//!   bootstrap --event < ev    one event from stdin, the response on stdout (local checks)

use sendit_core::json::{self, Value};
use sendit_core::mission::jsfmt::num;
use sendit_core::mission::mdata::MissionData;
use sendit_core::mission::plan::decode_plan;
use sendit_core::mission::verify::{check_rules, site_of_plan, version_of, ObjectiveSummary, Verdict, Verifier};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Instant;

const PREFIX: &str = "/api/leaderboard";
const SUBMIT_FIELDS: [&str; 5] = ["missionId", "missionVersion", "plan", "name", "secret"];

fn main() {
    let t0 = Instant::now();
    let api = std::env::var("AWS_LAMBDA_RUNTIME_API").ok();
    let local = std::env::args().nth(1).as_deref() == Some("--event");
    let mut v = match init() {
        Ok(v) => v,
        Err(e) => {
            if let (Some(api), false) = (&api, local) {
                let body = format!("{{\"errorMessage\":{},\"errorType\":\"InitError\"}}", jstr(&e));
                let _ = http(api, "POST", "/2018-06-01/runtime/init/error", &body);
            }
            eprintln!("init failed: {e}");
            std::process::exit(1);
        }
    };
    let max_body = std::env::var("MAX_BODY_BYTES").ok().and_then(|s| s.parse().ok()).unwrap_or(20000usize);
    log(&format!("{{\"level\":\"info\",\"msg\":\"cold start\",\"runtime\":\"rust\",\"initMs\":{}}}", ms(t0)));
    if local {
        let mut ev = String::new();
        std::io::stdin().read_to_string(&mut ev).expect("stdin");
        println!("{}", handle(&mut v, &ev, max_body));
        return;
    }
    let api = api.expect("AWS_LAMBDA_RUNTIME_API is not set (use --event for a local run)");
    loop {
        let (headers, ev) = match http(&api, "GET", "/2018-06-01/runtime/invocation/next", "") {
            Ok(r) => r,
            Err(e) => {
                eprintln!("runtime api: {e}");
                std::process::exit(1);
            }
        };
        let id = header(&headers, "lambda-runtime-aws-request-id").unwrap_or_default();
        let out = handle(&mut v, &ev, max_body);
        if let Err(e) = http(&api, "POST", &format!("/2018-06-01/runtime/invocation/{id}/response"), &out) {
            eprintln!("runtime api: {e}");
            std::process::exit(1);
        }
    }
}

fn init() -> Result<Verifier<'static>, String> {
    let path = match std::env::var("CHECKPOINTS") {
        Ok(p) => std::path::PathBuf::from(p),
        Err(_) => std::env::current_exe().map_err(|e| e.to_string())?.with_file_name("checkpoints.bin"),
    };
    let asset = std::fs::read(&path).map_err(|e| format!("checkpoint asset {}: {e}", path.display()))?;
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let mut v = Verifier::new(d, Some(&asset))?;
    let env = |k: &str| std::env::var(k).ok().and_then(|s| s.parse::<u64>().ok()).filter(|n| *n > 0);
    if let Some(n) = env("MAX_STEPS") {
        v.max_steps = n;
    }
    if let Some(n) = env("MAX_CHUNKS") {
        v.max_chunks = n as usize;
    }
    Ok(v)
}

fn ms(t: Instant) -> String {
    format!("{:.1}", t.elapsed().as_secs_f64() * 1e3)
}

fn log(line: &str) {
    let mut o = std::io::stderr();
    let _ = writeln!(o, "{line}");
}

// ---------------------------------------------------------------- handler

struct Reply {
    status: u16,
    body: String,
}

fn status_of(code: &str) -> u16 {
    match code {
        "bad-request" | "unexpected-field" | "bad-secret" | "bad-name" => 400,
        "body-too-large" => 413,
        "not-found" | "unknown-mission" => 404,
        "method-not-allowed" => 405,
        "mission-version" | "version-mismatch" => 409,
        "invalid-plan" | "rule-violation" | "objectives-not-met" | "replay-limit" | "site-mismatch" => 422,
        _ => 500,
    }
}

fn fail(code: &str, message: &str, detail: Option<String>) -> Reply {
    let d = detail.map(|d| format!(",\"detail\":{d}")).unwrap_or_default();
    Reply { status: status_of(code), body: format!("{{\"error\":{},\"message\":{}{d}}}", jstr(code), jstr(message)) }
}

/// One function URL event to one function URL response (JSON).
fn handle(v: &mut Verifier<'static>, ev: &str, max_body: usize) -> String {
    let t0 = Instant::now();
    let (method, path, reply) = match json::parse(ev) {
        Ok(e) if e.get("op").is_some() => return direct(v, &e, t0),
        Ok(e) => {
            let method = e.get("requestContext").and_then(|c| c.get("http")).and_then(|h| h.get("method")).and_then(|m| m.as_str()).unwrap_or("GET").to_string();
            let path = e.get("rawPath").and_then(|p| p.as_str()).unwrap_or("/").trim_end_matches('/').to_string();
            let r = route(v, &e, &method, &path, max_body);
            (method, path, r)
        }
        Err(_) => (String::new(), String::new(), fail("bad-request", "event must be JSON", None)),
    };
    let code = if reply.status == 200 { "null".to_string() } else { json::parse(&reply.body).ok().and_then(|b| b.get("error").and_then(|x| x.as_str()).map(jstr)).unwrap_or("null".into()) };
    log(&format!("{{\"level\":\"info\",\"method\":{},\"path\":{},\"status\":{},\"error\":{code},\"ms\":{}}}", jstr(&method), jstr(&path), reply.status, ms(t0)));
    format!(
        "{{\"statusCode\":{},\"headers\":{{\"content-type\":\"application/json; charset=utf-8\",\"cache-control\":\"no-store\",\"x-content-type-options\":\"nosniff\"}},\"body\":{}}}",
        reply.status,
        jstr(&reply.body)
    )
}

fn route(v: &mut Verifier<'static>, e: &Value, method: &str, path: &str, max_body: usize) -> Reply {
    if path != format!("{PREFIX}/submit") {
        return fail("not-found", "no such route", None);
    }
    if method != "POST" {
        return fail("method-not-allowed", "use POST", None);
    }
    let too_large = || fail("body-too-large", &format!("request body over {max_body} bytes"), None);
    let declared = e.get("headers").and_then(|h| h.as_object()).and_then(|h| h.iter().find(|(k, _)| k.eq_ignore_ascii_case("content-length"))).and_then(|(_, x)| x.as_str()).and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(0.0);
    if declared > max_body as f64 {
        return too_large();
    }
    let raw = e.get("body").and_then(|b| b.as_str()).unwrap_or("");
    let bytes = if e.get("isBase64Encoded").and_then(|b| b.as_bool()) == Some(true) {
        match base64(raw) {
            Some(b) => b,
            None => return fail("bad-request", "body must be UTF-8 JSON", None),
        }
    } else {
        raw.as_bytes().to_vec()
    };
    if bytes.len() > max_body {
        return too_large();
    }
    let body = match String::from_utf8(bytes).ok().and_then(|s| json::parse(&s).ok()) {
        Some(b) => b,
        None => return fail("bad-request", "body must be UTF-8 JSON", None),
    };
    submit(v, &body)
}

fn submit(v: &mut Verifier<'static>, body: &Value) -> Reply {
    let o = match body.as_object() {
        Some(o) => o,
        None => return fail("bad-request", "body must be a JSON object", None),
    };
    for (k, _) in o {
        if !SUBMIT_FIELDS.contains(&k.as_str()) {
            let short: String = k.encode_utf16().take(40).collect::<Vec<u16>>().iter().map(|&u| u).collect::<Vec<u16>>().pipe(|u| String::from_utf16_lossy(&u));
            return fail("unexpected-field", &format!("unexpected field \"{short}\": the server computes every result itself"), None);
        }
    }
    let field = |k: &str| -> Option<String> {
        match body.get(k) {
            Some(Value::Str(s)) => Some(s.clone()),
            // Mission versions are strings on the wire; a non-negative integer is accepted too.
            Some(Value::Num(x)) if k == "missionVersion" && *x >= 0.0 && *x <= 9.0e15 && (*x as u64) as f64 == *x => Some(num(*x)),
            _ => None,
        }
    };
    let mut f: Vec<String> = Vec::new();
    for k in SUBMIT_FIELDS {
        match field(k) {
            Some(s) => f.push(s),
            None => return fail("bad-request", &format!("field \"{k}\" must be a string"), None),
        }
    }
    let (id, version, plan_str, secret) = (&f[0], &f[1], &f[2], &f[4]);
    let secret_ok = (43..=64).contains(&secret.len()) && secret.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-');
    if !secret_ok {
        return fail("bad-secret", "secret must be 43-64 base64url characters", None);
    }
    let d = v_data(v);
    match v.verify(plan_str, id, version, None) {
        Verdict::Accepted { score, delta_v, mission_time, digest, site, .. } => Reply {
            status: 200,
            body: format!(
                "{{\"mission\":{},\"version\":{},\"site\":{},\"result\":{{\"score\":{},\"deltaV\":{},\"missionTime\":{},\"digest\":{}}}}}",
                jstr(id),
                jstr(version),
                jstr(&site),
                num(score),
                num(delta_v),
                num(mission_time),
                jstr(&digest)
            ),
        },
        Verdict::Rejected { code, message, flight } => fail(code, &message, detail_of(d, code, id, plan_str, flight)),
    }
}

/// A direct invocation (lambda:InvokeFunction) from the TypeScript submit
/// function (server/leaderboard/engine.ts `invokeVerifier`), which keeps the
/// HTTP route, the store, ranks, rate limits and names:
///   {op: "check", missionId, missionVersion, plan, allowVersionMismatch?}
///     the cheap checks (mission, decode, physics version, rules), no replay
///   {op: "verify", ...the same, maxSteps?}
///     the checks, then replay + evaluate within maxSteps (default MAX_STEPS)
/// Reply: {physics, ok: true, site[, flight: {status, success, score, deltaV,
/// missionTime, digest, outcome, reason, objectives, steps}], chunks, ms} or
/// {physics, ok: false, error, message[, detail]} (the leaderboard's error body).
fn direct(v: &mut Verifier<'static>, e: &Value, t0: Instant) -> String {
    let d = v_data(v);
    let op = e.get("op").and_then(|x| x.as_str()).unwrap_or("");
    let s = |k: &str| e.get(k).and_then(|x| x.as_str()).map(str::to_string);
    let physics = jstr(&format!("{}.{}", d.physics_model, d.fingerprint));
    let out = |body: String, code: &str| {
        log(&format!("{{\"level\":\"info\",\"op\":{},\"error\":{},\"ms\":{},\"chunks\":{}}}", jstr(op), if code.is_empty() { "null".into() } else { jstr(code) }, ms(t0), v_chunks()));
        format!("{{\"physics\":{physics},{body}}}")
    };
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
    CHUNKS.store(v.built_chunks(), std::sync::atomic::Ordering::Relaxed);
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
    out(format!("\"ok\":true,\"site\":{},\"flight\":{flight},\"ms\":{}", jstr(&site), ms(t0)), "")
}

static CHUNKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
fn v_chunks() -> usize {
    CHUNKS.load(std::sync::atomic::Ordering::Relaxed)
}

/// The detail object of a rejection, as service.ts sends it (JSON text), or None.
fn detail_of(d: &'static MissionData, code: &str, id: &str, plan_str: &str, flight: Option<(String, String, Vec<ObjectiveSummary>, String)>) -> Option<String> {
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

fn v_data(_v: &Verifier<'static>) -> &'static MissionData {
    // The verifier was built over the one leaked MissionData; parse-once copy for the detail fields.
    use std::sync::OnceLock;
    static D: OnceLock<&'static MissionData> = OnceLock::new();
    D.get_or_init(|| Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON))))
}

fn objectives(o: &[ObjectiveSummary]) -> String {
    let v: Vec<String> = o.iter().map(|x| format!("{{\"kind\":{},\"ok\":{},\"detail\":{}}}", jstr(&x.kind), x.ok, jstr(&x.detail))).collect();
    format!("[{}]", v.join(","))
}

trait Pipe: Sized {
    fn pipe<R>(self, f: impl FnOnce(Self) -> R) -> R {
        f(self)
    }
}
impl<T> Pipe for T {}

// ---------------------------------------------------------------- JSON and base64

/// JSON.stringify of a string.
fn jstr(s: &str) -> String {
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

fn base64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut n) = (0u32, 0u32);
    for c in s.bytes() {
        let x = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' => continue,
            _ => return None,
        } as u32;
        acc = (acc << 6) | x;
        n += 6;
        if n >= 8 {
            n -= 8;
            out.push((acc >> n) as u8);
            acc &= (1 << n) - 1;
        }
    }
    Some(out)
}

// ---------------------------------------------------------------- Runtime API client

fn header(headers: &[(String, String)], name: &str) -> Option<String> {
    headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.clone())
}

/// One HTTP/1.1 request to the Runtime API (a fresh connection each time;
/// it is localhost). Returns the response headers and body, or an error for a
/// failed connection or a non-2xx status.
fn http(host: &str, method: &str, path: &str, body: &str) -> Result<(Vec<(String, String)>, String), String> {
    let mut s = TcpStream::connect(host).map_err(|e| format!("connect {host}: {e}"))?;
    let req = format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    s.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 65536];
    let head_end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        let n = s.read(&mut chunk).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("connection closed before the response headers".into());
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.split("\r\n");
    let status: u16 = lines.next().and_then(|l| l.split(' ').nth(1)).and_then(|c| c.parse().ok()).ok_or("bad status line")?;
    let headers: Vec<(String, String)> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_string(), v.trim().to_string())).collect();
    let mut rest = buf[head_end + 4..].to_vec();
    match header(&headers, "content-length").and_then(|v| v.parse::<usize>().ok()) {
        Some(len) => {
            while rest.len() < len {
                let n = s.read(&mut chunk).map_err(|e| e.to_string())?;
                if n == 0 {
                    return Err("connection closed inside the body".into());
                }
                rest.extend_from_slice(&chunk[..n]);
            }
            rest.truncate(len);
        }
        None if header(&headers, "transfer-encoding").is_some_and(|t| t.eq_ignore_ascii_case("chunked")) => {
            s.read_to_end(&mut rest).map_err(|e| e.to_string())?;
            rest = dechunk(&rest).ok_or("bad chunked body")?;
        }
        None => {
            s.read_to_end(&mut rest).map_err(|e| e.to_string())?;
        }
    }
    let text = String::from_utf8(rest).map_err(|_| "body is not UTF-8")?;
    if !(200..300).contains(&status) {
        return Err(format!("{method} {path}: HTTP {status}: {text}"));
    }
    Ok((headers, text))
}

fn dechunk(b: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        let e = i + b[i..].windows(2).position(|w| w == b"\r\n")?;
        let size = usize::from_str_radix(std::str::from_utf8(&b[i..e]).ok()?.split(';').next()?.trim(), 16).ok()?;
        if size == 0 {
            return Some(out);
        }
        out.extend_from_slice(b.get(e + 2..e + 2 + size)?);
        i = e + 2 + size + 2;
    }
}
