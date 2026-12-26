//! Plain WebAssembly exports (no wasm-bindgen): the parity suite and the
//! benchmark entry points, driven from JavaScript by core/scripts/run-wasm.mjs.
//! Memory protocol: JavaScript calls `alloc`, copies bytes in, passes
//! (pointer, length); results are read from exported buffers.
//!
//! The one import, `env.on_step(t, y_ptr) -> i32`, exists only to measure the
//! cost of a per-step JavaScript callback (see core/README.md).

use crate::cheb::ChebEphemeris;
use crate::fixture::World;
use crate::parity;
use crate::spacecraft::{self as sc, Burn, BurnFrame, ForceModel, PropagateOptions};
use std::cell::RefCell;

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn on_step(t: f64, y: *const f64) -> i32;
}

struct State {
    world: World,
    eph: ChebEphemeris,
    fm: ForceModel,
    pos: Vec<f64>,
    samples: Vec<f64>,
    result: [f64; 10],
}

thread_local! {
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
    static REPORT: RefCell<String> = const { RefCell::new(String::new()) };
    static FILES: RefCell<std::collections::HashMap<String, Vec<u8>>> = RefCell::new(std::collections::HashMap::new());
}

/// Install a named byte file (the checkpoint asset, chunk bins) for sections that read several files.
#[unsafe(no_mangle)]
pub extern "C" fn add_file(name: *const u8, name_len: usize, ptr: *const u8, len: usize) {
    let n = text(name, name_len).to_string();
    let b = bytes(ptr, len).to_vec();
    FILES.with(|f| f.borrow_mut().insert(n, b));
}
fn file(name: &str) -> Option<Vec<u8>> {
    FILES.with(|f| f.borrow().get(name).cloned())
}

fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    unsafe { std::slice::from_raw_parts(ptr, len) }
}
fn text<'a>(ptr: *const u8, len: usize) -> &'a str {
    std::str::from_utf8(bytes(ptr, len)).expect("utf-8")
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

#[unsafe(no_mangle)]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) }
}

/// Parse world.txt and build the ephemeris (no chunks yet) and force model.
#[unsafe(no_mangle)]
pub extern "C" fn set_world(ptr: *const u8, len: usize) {
    let world = World::parse(text(ptr, len));
    let eph = ChebEphemeris::new(world.layout.clone(), world.gm.clone(), world.t0);
    let fm = ForceModel::new(&world.gm, &world.fields, world.relativity);
    let n = world.layout.count;
    STATE.with(|s| *s.borrow_mut() = Some(State { world, eph, fm, pos: vec![0.0; 3 * n], samples: Vec::new(), result: [0.0; 10] }));
}

/// Chunk k's coefficients as little-endian float64 bytes.
#[unsafe(no_mangle)]
pub extern "C" fn add_chunk(k: i32, ptr: *const u8, len: usize) {
    STATE.with(|s| s.borrow_mut().as_mut().unwrap().eph.add_chunk(k as i64, crate::fixture::f64s_le(bytes(ptr, len))));
}

#[unsafe(no_mangle)]
pub extern "C" fn set_simd(on: i32) {
    STATE.with(|s| s.borrow_mut().as_mut().unwrap().eph.simd = on != 0);
}

/// The missions and launch sites the parity vectors were recorded with, not the current ones (add_file "objectives-mission-data.json").
fn recorded_data() -> crate::mission::mdata::MissionData {
    let md = file("objectives-mission-data.json").expect("add_file objectives-mission-data.json first");
    crate::mission::mdata::MissionData::parse(std::str::from_utf8(&md).expect("utf-8"))
}

/// Run one parity section over the fixture text; returns the number of mismatches
/// (u32::MAX if nothing was compared). The summary is in report_ptr/report_len.
/// Sections: 0 dmath, 1 dop853, 2 gravity, 3 orientation, 4 ephem, 5 golden eval,
/// 6 deriv, 7 prop, 8 corrector, 9 relativistic derivative, 10 n-body integrator,
/// 11 chunks (needs add_file: the checkpoint asset and the chunk bins), 12 plan codec, 13 launch, 14 ascent, 15 replay, 16 objectives (both need the checkpoint asset), 17 sandbox spheres (no fixture).
#[unsafe(no_mangle)]
pub extern "C" fn run_section(section: u32, ptr: *const u8, len: usize) -> u32 {
    let t = text(ptr, len);
    let r = match section {
        0 => parity::dmath(t),
        1 => parity::dop853(t),
        2 => parity::gravity(t),
        9 => parity::deriv_rel(t),
        10 => crate::parity2::nbody(t, &crate::data::world()),
        // (core/ts/plan-validation.vec.ts adds no file: it compares the browser's live checks with the core's, on the current data.)
        12 => crate::parity3::plan_codec(t, &if file("objectives-mission-data.json").is_some() { recorded_data() } else { crate::mission::mdata::MissionData::parse(crate::data::MISSION_JSON) }),
        13 => crate::parity3::launch(t, &recorded_data()),
        14 => crate::parity4::ascent(t, &recorded_data()),
        15 => {
            let asset = file("checkpoints-1950-2100.bin").expect("add_file the checkpoint asset first");
            // Recorded by the model-2 build (MissionData::as_recorded): no burn execution errors.
            crate::parity4::replay(t, &recorded_data().as_recorded(crate::mission::mdata::MissionData::FROZEN_MODEL), &asset)
        }
        16 => {
            let asset = file("checkpoints-1950-2100.bin").expect("add_file the checkpoint asset first");
            crate::parity5::objectives(t, &recorded_data(), &asset)
        }
        17 => crate::parity5::sandbox_spheres(&crate::mission::mdata::MissionData::parse(crate::data::MISSION_JSON), &crate::data::world().initial),
        11 => {
            let asset = file("checkpoints-1950-2100.bin").expect("add_file the checkpoint asset first");
            crate::parity2::chunks(t, &crate::data::world(), &asset, file)
        }
        _ => STATE.with(|s| {
            let mut g = s.borrow_mut();
            let st = g.as_mut().expect("set_world first");
            match section {
                3 => parity::orientation(t, &st.world),
                4 => parity::ephem(t, &mut st.eph),
                5 => parity::golden_eval(&mut st.eph, &st.world),
                6 => parity::deriv(t, &mut st.eph, &mut st.fm),
                7 => parity::prop(t, &mut st.eph, &mut st.fm, "propagation"),
                _ => parity::prop(t, &mut st.eph, &mut st.fm, "corrector propagations"),
            }
        }),
    };
    REPORT.with(|rep| *rep.borrow_mut() = r.summary());
    if r.checked == 0 { u32::MAX } else { r.mismatches as u32 }
}

#[unsafe(no_mangle)]
pub extern "C" fn report_ptr() -> *const u8 {
    REPORT.with(|r| r.borrow().as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn report_len() -> usize {
    REPORT.with(|r| r.borrow().len())
}

// ---------------------------------------------------------------------------
// Benchmark entry points

/// Buffer of 3N positions written by `positions`.
#[unsafe(no_mangle)]
pub extern "C" fn pos_ptr() -> *const f64 {
    STATE.with(|s| s.borrow().as_ref().unwrap().pos.as_ptr())
}

/// One positions() call per JavaScript call (measures the boundary).
#[unsafe(no_mangle)]
pub extern "C" fn positions(t: f64) {
    STATE.with(|s| {
        let mut g = s.borrow_mut();
        let st = g.as_mut().unwrap();
        let State { eph, pos, .. } = st;
        eph.positions(t, pos);
    });
}

/// positions() at n times from memory, all inside WebAssembly; returns a checksum.
#[unsafe(no_mangle)]
pub extern "C" fn positions_many(times: *const f64, n: usize) -> f64 {
    let ts = unsafe { std::slice::from_raw_parts(times, n) };
    STATE.with(|s| {
        let mut g = s.borrow_mut();
        let st = g.as_mut().unwrap();
        let State { eph, pos, .. } = st;
        let mut acc = 0.0;
        for &t in ts {
            eph.positions(t, pos);
            acc += pos[0];
        }
        acc
    })
}

/// evaluate(t, pos, vel) at n times inside WebAssembly.
#[unsafe(no_mangle)]
pub extern "C" fn evaluate_many(times: *const f64, n: usize) -> f64 {
    let ts = unsafe { std::slice::from_raw_parts(times, n) };
    STATE.with(|s| {
        let mut g = s.borrow_mut();
        let st = g.as_mut().unwrap();
        let nb = st.eph.layout.count;
        let mut vel = vec![0.0; 3 * nb];
        let State { eph, pos, .. } = st;
        let mut acc = 0.0;
        for &t in ts {
            eph.evaluate(t, pos, Some(&mut vel));
            acc += pos[0] + vel[0];
        }
        acc
    })
}

/// Burn records: 9 float64 each (tStart, duration, thrust, isp, dx, dy, dz, orbital 0/1, body).
fn read_burns(p: *const f64, n: usize) -> Vec<Burn> {
    let b = unsafe { std::slice::from_raw_parts(p, 9 * n) };
    (0..n)
        .map(|i| {
            let r = &b[9 * i..9 * i + 9];
            Burn { t_start: r[0], duration: r[1], thrust: r[2], isp: r[3], direction: [r[4], r[5], r[6]], frame: if r[7] == 1.0 { BurnFrame::Orbital { body: r[8] as usize } } else { BurnFrame::Inertial } }
        })
        .collect()
}

/// propagate() from JavaScript. mode 0: no callback; 1: call env.on_step for every
/// accepted step (the per-step boundary crossing); 2: record (t, y, dense sample)
/// per step into a WebAssembly buffer read once at the end (samples_ptr/len).
/// Result (t, y[7], accepted, rejected) in result_ptr; returns 0, or 1 on error.
#[unsafe(no_mangle)]
pub extern "C" fn propagate(y0: *const f64, t0: f64, t1: f64, rtol: f64, dry: f64, burns: *const f64, nb: usize, mode: u32) -> u32 {
    let y0 = unsafe { std::slice::from_raw_parts(y0, 7) }.to_vec();
    let burns = read_burns(burns, nb);
    STATE.with(|s| {
        let mut g = s.borrow_mut();
        let st = g.as_mut().unwrap();
        let State { eph, fm, samples, result, .. } = st;
        samples.clear();
        let opts = PropagateOptions { rtol, dry_mass: dry };
        let res = match mode {
            0 => sc::propagate(eph, fm, &y0, t0, t1, &burns, &opts, None),
            1 => {
                let mut cb = |v: &mut sc::StepView<'_, '_, ChebEphemeris>| unsafe { on_step(v.t(), v.y().as_ptr()) != 0 };
                sc::propagate(eph, fm, &y0, t0, t1, &burns, &opts, Some(&mut cb))
            }
            _ => {
                let mut cb = |v: &mut sc::StepView<'_, '_, ChebEphemeris>| {
                    let t = v.t();
                    let tp = v.t_prev();
                    samples.push(t);
                    samples.extend_from_slice(v.y());
                    let mut tmp = [0.0; 7];
                    v.interpolate(tp + (t - tp) * 0.37, &mut tmp).unwrap();
                    samples.extend_from_slice(&tmp);
                    true
                };
                sc::propagate(eph, fm, &y0, t0, t1, &burns, &opts, Some(&mut cb))
            }
        };
        match res {
            Ok(r) => {
                result[0] = r.t;
                result[1..8].copy_from_slice(&r.y);
                result[8] = r.accepted as f64;
                result[9] = r.rejected as f64;
                0
            }
            Err(e) => {
                REPORT.with(|rep| *rep.borrow_mut() = format!("{e:?}"));
                1
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn result_ptr() -> *const f64 {
    STATE.with(|s| s.borrow().as_ref().unwrap().result.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn samples_ptr() -> *const f64 {
    STATE.with(|s| s.borrow().as_ref().unwrap().samples.as_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn samples_len() -> usize {
    STATE.with(|s| s.borrow().as_ref().unwrap().samples.len())
}

// ---------------------------------------------------------------------------
// The leaderboard verifier (phase-four shape): one call per submission.

fn mission_data() -> &'static crate::mission::mdata::MissionData {
    static D: std::sync::OnceLock<crate::mission::mdata::MissionData> = std::sync::OnceLock::new();
    D.get_or_init(|| crate::mission::mdata::MissionData::parse(crate::data::MISSION_JSON))
}

/// The mission data of a new verifier or engine: a "mission-data.json" file (add_file) replaces the built-in one. The
/// browser tests' in-process leaderboard serves variant catalogs (a mission updated, stricter rules) with it, and the
/// checks against frozen answers fly the missions of the release that gave them (core/ts/release3.ts).
fn given_mission_data() -> &'static crate::mission::mdata::MissionData {
    match file("mission-data.json") {
        Some(b) => Box::leak(Box::new(crate::mission::mdata::MissionData::parse(std::str::from_utf8(&b).expect("utf-8")))),
        None => mission_data(),
    }
}

thread_local! {
    static VERIFIER: RefCell<Option<crate::mission::verify::Verifier<'static>>> = const { RefCell::new(None) };
}

/// A fresh verifier (checkpoint asset from add_file; no chunks built yet).
#[unsafe(no_mangle)]
pub extern "C" fn verifier_new() {
    let asset = file("checkpoints-1950-2100.bin").expect("add_file the checkpoint asset first");
    let d = given_mission_data();
    let v = crate::mission::verify::Verifier::new(d, Some(&asset)).expect("verifier");
    VERIFIER.with(|x| *x.borrow_mut() = Some(v));
}

/// A direct request of the leaderboard's verifier protocol (mission/direct.rs, JSON in);
/// the reply JSON in report_ptr/report_len. Returns 0 (ok) or 1 (rejected).
#[unsafe(no_mangle)]
pub extern "C" fn verifier_direct(ptr: *const u8, len: usize) -> u32 {
    let (body, code) = match crate::json::parse(text(ptr, len)) {
        Ok(e) => VERIFIER.with(|x| crate::mission::direct::direct(x.borrow_mut().as_mut().expect("verifier_new first"), &e)),
        Err(_) => ("{\"physics\":\"\",\"ok\":false,\"error\":\"bad-request\",\"message\":\"request must be JSON\"}".to_string(), "bad-request".to_string()),
    };
    REPORT.with(|rep| *rep.borrow_mut() = body);
    if code.is_empty() { 0 } else { 1 }
}

/// Verify a submission: the input is "plan\nmission id\nversion\nsite" (site "-": the plan's own).
/// Returns 0 accepted, 1 rejected; the verdict as text in report_ptr/report_len.
#[unsafe(no_mangle)]
pub extern "C" fn verifier_verify(ptr: *const u8, len: usize) -> u32 {
    let t = text(ptr, len);
    let f: Vec<&str> = t.split('\n').collect();
    let site = if f[3] == "-" { None } else { Some(f[3]) };
    let v = VERIFIER.with(|x| x.borrow_mut().as_mut().expect("verifier_new first").verify(f[0], f[1], f[2], site));
    let code = if matches!(v, crate::mission::verify::Verdict::Accepted { .. }) { 0 } else { 1 };
    REPORT.with(|rep| *rep.borrow_mut() = format!("{v:?}"));
    code
}

/// Replay a plan for a campaign mission with the verifier's world (chunks stay warm); returns the step count.
#[unsafe(no_mangle)]
pub extern "C" fn verifier_replay(ptr: *const u8, len: usize) -> u32 {
    let t = text(ptr, len);
    let f: Vec<&str> = t.split('\n').collect();
    let d = mission_data();
    let m = d.mission(f[1]).expect("mission");
    let p = crate::mission::plan::decode_plan(f[0], d).expect("plan");
    let o = crate::mission::objectives::mission_replay_options(m);
    VERIFIER.with(|x| {
        let mut g = x.borrow_mut();
        let v = g.as_mut().expect("verifier_new first");
        let r = crate::mission::replay::replay(&p, &mut v.world, &o, None, None);
        REPORT.with(|rep| *rep.borrow_mut() = r.digest.clone());
        r.steps as u32
    })
}

/// Build chunk k cold: a fresh ephemeris from the checkpoint asset (asset decode included).
#[unsafe(no_mangle)]
pub extern "C" fn chunk_cold(k: i32) -> u32 {
    let asset = file("checkpoints-1950-2100.bin").expect("add_file the checkpoint asset first");
    let (mut eph, _) = crate::data::ephemeris(&crate::data::world(), Some(&asset), None).expect("ephemeris");
    eph.ensure_chunk(k as i64);
    eph.has_chunk(k as i64) as u32
}

// ---------------------------------------------------------------------------
// The browser engine (phase three): the app's replay worker's call, behind
// its feature flag. One MissionWorld per instance; chunks are built from the
// checkpoint asset or handed in (bit-identical either way).

struct Engine {
    world: crate::mission::replay::MissionWorld<'static>,
    state0: Vec<f64>,
    samples: Vec<f64>,
    poles: crate::mission::objectives::Poles,
    /// engine_propagate's result: t, y[7], accepted, rejected.
    result: [f64; 10],
    /// Snapshots the last engine_replay_full took while coasting before its plan's last burn, and that
    /// plan's burn start times (engine_preview_begin resumes from one).
    snaps: Vec<crate::mission::engine::Snapshot>,
    snap_starts: Vec<f64>,
    /// The drag preview in progress (engine_preview_begin / engine_preview_step).
    preview: Option<crate::mission::engine::Preview>,
    /// The state at the start of that flight, for a burn with no snapshot before it (display only).
    start_snap: Option<crate::mission::engine::Snapshot>,
    /// engine_set_exact: replays and previews fly the burns from this index on without execution errors.
    exact_from: Option<usize>,
    /// engine_set_tracking: they, and the flights ahead of now, fly the flown burns as tracking makes them out.
    tracking: Option<crate::mission::dispersion::Tracking>,
    /// engine_relative's result.
    rel: Vec<f64>,
}

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
}

/// A fresh engine over the built-in world, with the checkpoint asset if add_file
/// gave one. Returns 0, or 1 with the reason in report_ptr/report_len.
#[unsafe(no_mangle)]
pub extern "C" fn engine_new() -> u32 {
    let d = given_mission_data();
    let w = crate::data::world();
    let asset = file("checkpoints-1950-2100.bin");
    match crate::data::ephemeris(&w, asset.as_deref(), Some(&d.checkpoint_version)) {
        Ok((eph, fm)) => {
            ENGINE.with(|e| *e.borrow_mut() = Some(Engine { world: crate::mission::replay::MissionWorld { eph, fm, d }, state0: w.initial.clone(), samples: Vec::new(), poles: crate::mission::objectives::Poles::new(&w, d), result: [0.0; 10], snaps: Vec::new(), snap_starts: Vec::new(), preview: None, start_snap: None, exact_from: None, tracking: None, rel: Vec::new() }));
            0
        }
        Err(m) => {
            REPORT.with(|rep| *rep.borrow_mut() = m);
            1
        }
    }
}

/// Install chunk k (little-endian float64 bytes), unless the engine has it.
#[unsafe(no_mangle)]
pub extern "C" fn engine_add_chunk(k: i32, ptr: *const u8, len: usize) {
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let en = g.as_mut().expect("engine_new first");
        if !en.world.eph.has_chunk(k as i64) {
            en.world.eph.add_chunk(k as i64, crate::fixture::f64s_le(bytes(ptr, len)));
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_has_chunk(k: i32) -> u32 {
    ENGINE.with(|e| e.borrow().as_ref().expect("engine_new first").world.eph.has_chunk(k as i64) as u32)
}

/// replayWithSamples(plan, world, replayOptions(mission), perStep). Input:
/// "mission id\nper step\nencoded plan". Returns 0 replayed, 1 the plan did not
/// decode. Report lines: outcome, digest, steps, final t (hex bits), final state
/// (hex bits, comma separated), reason (the rest). Samples: engine_samples_ptr/len.
#[unsafe(no_mangle)]
pub extern "C" fn engine_replay(ptr: *const u8, len: usize) -> u32 {
    let t = text(ptr, len);
    let mut f = t.splitn(3, '\n');
    let (mission, per_step, plan) = (f.next().unwrap_or(""), f.next().unwrap_or("12"), f.next().unwrap_or(""));
    let per_step: u32 = per_step.parse().unwrap_or(12).max(1);
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let en = g.as_mut().expect("engine_new first");
        let d = en.world.d;
        let p = match crate::mission::plan::decode_plan(plan, d) {
            Ok(p) => p,
            Err(m) => {
                REPORT.with(|rep| *rep.borrow_mut() = m);
                en.samples.clear();
                return 1;
            }
        };
        let mut o = crate::mission::engine::replay_options_for(d, mission, &en.state0);
        o.exact_from = en.exact_from;
        let (r, s) = crate::mission::engine::replay_with_samples(&p, &mut en.world, &o, per_step);
        en.samples = s;
        let fs: Vec<String> = r.final_state.iter().map(|v| format!("{:016x}", v.to_bits())).collect();
        REPORT.with(|rep| *rep.borrow_mut() = format!("{}\n{}\n{}\n{:016x}\n{}\n{}", r.outcome, r.digest, r.steps, r.final_t.to_bits(), fs.join(","), r.reason));
        0
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_samples_ptr() -> *const f64 {
    ENGINE.with(|e| e.borrow().as_ref().map_or(std::ptr::null(), |en| en.samples.as_ptr()))
}
#[unsafe(no_mangle)]
pub extern "C" fn engine_samples_len() -> usize {
    ENGINE.with(|e| e.borrow().as_ref().map_or(0, |en| en.samples.len()))
}

/// engine_replay, the full result: the report is JSON
/// {"result": ReplayResult, "evaluation": Evaluation | null} in the
/// TypeScript's shapes (src/mission/wire.rs); the evaluation is the
/// campaign mission's (evaluate(mission, result, world, plan.epoch, plan)),
/// null for any other id. Samples as engine_replay. Returns 0, or 1 when the
/// plan did not decode (the reason in the report).
#[unsafe(no_mangle)]
pub extern "C" fn engine_replay_full(ptr: *const u8, len: usize) -> u32 {
    let t = text(ptr, len);
    let mut f = t.splitn(3, '\n');
    let (mission, per_step, plan) = (f.next().unwrap_or(""), f.next().unwrap_or("12"), f.next().unwrap_or(""));
    let per_step: u32 = per_step.parse().unwrap_or(12).max(1);
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let en = g.as_mut().expect("engine_new first");
        let d = en.world.d;
        let p = match crate::mission::plan::decode_plan(plan, d) {
            Ok(p) => p,
            Err(m) => {
                REPORT.with(|rep| *rep.borrow_mut() = m);
                en.samples.clear();
                return 1;
            }
        };
        let mut o = crate::mission::engine::replay_options_for(d, mission, &en.state0);
        o.exact_from = en.exact_from;
        o.tracking = en.tracking.clone();
        let starts: Vec<f64> = p.burns.iter().map(|b| p.epoch + b.start).collect();
        let until = starts.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let (r, s, snaps) = crate::mission::engine::replay_with_snapshots(&p, &mut en.world, &o, per_step, until);
        let (n, first) = (crate::mission::engine::STRIDE, per_step as usize * crate::mission::engine::STRIDE);
        en.start_snap = (s.len() > first).then(|| {
            let stages = p.stages();
            let stage = r.ascent.as_ref().map_or(0, |a| a.upper_stage);
            let mut y = [0.0; 7];
            y.copy_from_slice(&s[1..n]);
            let dry_mass = crate::mission::ascent::mass_above(&stages, stage as isize) + stages[stage].dry_mass;
            crate::mission::engine::Snapshot { t: s[0], y, h: s[first] - s[0], dry_mass, stage }
        });
        en.snaps = snaps;
        en.snap_starts = starts;
        en.samples = s;
        let ev = match d.mission(mission) {
            Some(m) => crate::mission::wire::evaluation(&crate::mission::objectives::evaluate(m, &r, &mut en.world, &mut en.poles, p.epoch, Some(&p))),
            None => "null".into(),
        };
        let json = format!("{{\"result\":{},\"evaluation\":{}}}", crate::mission::wire::replay_result(&r), ev);
        REPORT.with(|rep| *rep.borrow_mut() = json);
        0
    })
}

/// Start a drag preview (mission/engine.rs Preview): input "per step\nburn index\nencoded plan". It resumes
/// from the last snapshot the last engine_replay_full took before that burn's start (in its plan and in this
/// one), so it is valid only when everything else before the burn is what that replay flew (the caller checks).
/// Returns 0 started (the snapshot's time in engine_result_ptr[0]), 1 the plan did not decode or the preview
/// cannot start there (reason in the report), 2 no snapshot before that burn's start.
#[unsafe(no_mangle)]
pub extern "C" fn engine_preview_begin(ptr: *const u8, len: usize) -> u32 {
    let t = text(ptr, len);
    let mut f = t.splitn(3, '\n');
    let (per_step, k, plan) = (f.next().unwrap_or("12"), f.next().unwrap_or(""), f.next().unwrap_or(""));
    let per_step: u32 = per_step.parse().unwrap_or(12).max(1);
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let en = g.as_mut().expect("engine_new first");
        en.preview = None;
        en.samples.clear();
        let p = match crate::mission::plan::decode_plan(plan, en.world.d) {
            Ok(p) => p,
            Err(m) => {
                REPORT.with(|rep| *rep.borrow_mut() = m);
                return 1;
            }
        };
        let Some(b) = k.parse::<usize>().ok().and_then(|k| p.burns.get(k)) else {
            REPORT.with(|rep| *rep.borrow_mut() = format!("no burn {k}"));
            return 1;
        };
        let k: usize = k.parse().unwrap_or(0);
        let Some(&base) = en.snap_starts.get(k) else { return 2 };
        let limit = (p.epoch + b.start).min(base);
        let Some(snap) = en.snaps.iter().rev().find(|s| s.t < limit).copied() else { return 2 };
        match crate::mission::engine::Preview::start_with(&p, &mut en.world, &snap, per_step, crate::mission::dispersion::Dispersion::of(en.exact_from, en.tracking.as_ref())) {
            Ok(pv) => {
                en.preview = Some(pv);
                en.result[0] = snap.t;
                0
            }
            Err(m) => {
                REPORT.with(|rep| *rep.borrow_mut() = m);
                1
            }
        }
    })
}

/// Advance the drag preview by up to max_steps integrator steps; its new samples (STRIDE numbers each) replace
/// engine_samples_ptr/len, the time reached is in engine_result_ptr[0]. Returns 0 more to fly, 1 done, 2 no
/// preview, 3 a propagation error (reason in the report; the preview is dropped).
#[unsafe(no_mangle)]
pub extern "C" fn engine_preview_step(max_steps: u32) -> u32 {
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let en = g.as_mut().expect("engine_new first");
        let Engine { world, samples, result, preview, .. } = en;
        samples.clear();
        let Some(pv) = preview.as_mut() else { return 2 };
        let r = pv.advance(world, max_steps as u64, samples);
        result[0] = pv.t();
        match r {
            Ok(false) => 0,
            Ok(true) => {
                *preview = None;
                1
            }
            Err(m) => {
                *preview = None;
                REPORT.with(|rep| *rep.borrow_mut() = m);
                3
            }
        }
    })
}

/// Display and reference tooling only: engine_replay, engine_replay_full and the drag preview fly the burns from
/// index `from` on exactly as commanded, without their execution errors (mission/dispersion.rs): the map's planned
/// path, whose burns behind the time cursor keep their errors; 0 is the whole plan (test/helpers/dispersion-repair.ts).
/// Negative (the default) flies every burn as the scoring replay and the verifier do.
#[unsafe(no_mangle)]
pub extern "C" fn engine_set_exact(from: i32) {
    ENGINE.with(|e| e.borrow_mut().as_mut().expect("engine_new first").exact_from = usize::try_from(from).ok())
}

/// Display and planning aids only (issue #206): engine_replay_full, the drag preview and engine_ahead fly the flown
/// burns with the errors tracking makes out so far (mission/dispersion.rs Tracking), not their actual ones. Input
/// "q\nlevel,level,...", one level per burn from the first (negative: known); empty input: the actual errors again
/// (the default; the scoring replay and the verifier never fly otherwise).
#[unsafe(no_mangle)]
pub extern "C" fn engine_set_tracking(ptr: *const u8, len: usize) {
    let t = text(ptr, len);
    let tracking = t.split_once('\n').map(|(q, l)| crate::mission::dispersion::Tracking { q: q.parse().expect("q"), levels: l.split(',').filter(|x| !x.is_empty()).map(|x| x.parse().expect("level")).collect() });
    ENGINE.with(|e| e.borrow_mut().as_mut().expect("engine_new first").tracking = tracking);
}

/// The flight in engine_samples_ptr relative to a body (display only): at most `max` of its samples with t0 <= t <= t1,
/// evenly thinned and with the last one, as 7 floats each (t, position, velocity) at engine_relative_ptr. Returns
/// how many.
#[unsafe(no_mangle)]
pub extern "C" fn engine_relative(body: usize, t0: f64, t1: f64, max: usize) -> usize {
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let Engine { world, samples, rel, .. } = g.as_mut().expect("engine_new first");
        rel.clear();
        let s: Vec<&[f64]> = samples.chunks_exact(crate::mission::engine::STRIDE).filter(|x| x[0] >= t0 && x[0] <= t1).collect();
        let step = s.len().div_ceil(max.max(2) - 1).max(1);
        let mut b = [0.0f64; 6];
        for (i, x) in s.iter().enumerate() {
            if i % step != 0 && i != s.len() - 1 {
                continue;
            }
            sc::Ephemeris::body_state(&mut world.eph, body, x[0], &mut b);
            rel.push(x[0]);
            rel.extend((0..6).map(|j| x[1 + j] - b[j]));
        }
        rel.len() / 7
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn engine_relative_ptr() -> *const f64 {
    ENGINE.with(|e| e.borrow().as_ref().map_or(std::ptr::null(), |en| en.rel.as_ptr()))
}

/// One flight of what is ahead of now (display only): input "per step\nfirst burn ahead\nrun\nruns\nt stop
/// (absolute s)\nmax steps\nencoded plan". Flies the plan from the last snapshot the last engine_replay_full took
/// before that burn's start (the caller passes the same plan), or from the start of the flight when there is none,
/// with the actual execution errors of the burns before it, up to t stop or max steps. The burns from it on take
/// their errors from run `run` of the error band's `runs`-run design (mission/dispersion.rs sample_draws; run >= runs:
/// none, the planned path), a flown one of them its estimated error plus the run's share of what tracking has left
/// open (engine_set_tracking); with runs 0 they are not flown at all (the path with no further burns). Samples (STRIDE
/// numbers each, t <= t stop) in engine_samples_ptr/len. Returns 0, 1 the plan did not decode or the flight failed
/// (reason in the report), 2 no state before that burn.
#[unsafe(no_mangle)]
pub extern "C" fn engine_ahead(ptr: *const u8, len: usize) -> u32 {
    let t = text(ptr, len);
    let mut f = t.splitn(7, '\n');
    let per_step: u32 = f.next().unwrap_or("2").parse().unwrap_or(2).max(1);
    let k: usize = f.next().unwrap_or("").parse().unwrap_or(usize::MAX);
    let run: u32 = f.next().unwrap_or("0").parse().unwrap_or(0);
    let runs: u32 = f.next().unwrap_or("0").parse().unwrap_or(0);
    let t_stop: f64 = f.next().unwrap_or("").parse().unwrap_or(f64::INFINITY);
    let max_steps: u64 = f.next().unwrap_or("").parse().unwrap_or(20_000);
    let plan = f.next().unwrap_or("");
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let en = g.as_mut().expect("engine_new first");
        en.samples.clear();
        let mut p = match crate::mission::plan::decode_plan(plan, en.world.d) {
            Ok(p) => p,
            Err(m) => {
                REPORT.with(|rep| *rep.borrow_mut() = m);
                return 1;
            }
        };
        let Some(b) = p.burns.get(k) else {
            REPORT.with(|rep| *rep.borrow_mut() = format!("no burn {k}"));
            return 1;
        };
        let start = p.epoch + b.start;
        let Some(snap) = en.snaps.iter().rev().find(|s| s.t < start).copied().or(en.start_snap.filter(|s| s.t <= start)) else { return 2 };
        let mode = crate::mission::dispersion::Dispersion::Sample { from: k, run, runs, known: en.tracking.clone().unwrap_or_default() };
        if runs == 0 {
            p.burns.truncate(k);
        }
        let mut pv = match crate::mission::engine::Preview::start_with(&p, &mut en.world, &snap, per_step, mode) {
            Ok(pv) => pv,
            Err(m) => {
                REPORT.with(|rep| *rep.borrow_mut() = m);
                return 1;
            }
        };
        // From the state it resumes at: the coast's first step may already end past the ignition it skips.
        let mut out: Vec<f64> = std::iter::once(snap.t).chain(snap.y).collect();
        let mut left = max_steps;
        while left > 0 && pv.t() < t_stop {
            let n = left.min(500);
            left -= n;
            match pv.advance(&mut en.world, n, &mut out) {
                Ok(false) => {}
                Ok(true) => break,
                Err(m) => {
                    REPORT.with(|rep| *rep.borrow_mut() = m);
                    break;
                }
            }
        }
        let stride = crate::mission::engine::STRIDE;
        let mut n = out.len() / stride;
        while n > 0 && out[(n - 1) * stride] > t_stop {
            n -= 1;
        }
        out.truncate(n * stride);
        en.samples = out;
        0
    })
}

/// Make chunk k present (built from the nearest checkpoint, with any chunks
/// between). The report lists every chunk present afterwards, comma separated.
#[unsafe(no_mangle)]
pub extern "C" fn engine_ensure_chunk(k: i32) {
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let en = g.as_mut().expect("engine_new first");
        en.world.eph.ensure_chunk(k as i64);
        let v: Vec<String> = en.world.eph.built_chunks().iter().map(|k| k.to_string()).collect();
        REPORT.with(|rep| *rep.borrow_mut() = v.join(","));
    })
}

thread_local! {
    static DETERMINISM: RefCell<[f64; 7]> = const { RefCell::new([0.0; 7]) };
}

/// The canonical determinism scenario (parity::determinism_scenario): 7 floats at
/// determinism_ptr; returns 0, or 1 on error (report_ptr). Needs no engine or world.
#[unsafe(no_mangle)]
pub extern "C" fn determinism() -> u32 {
    match parity::determinism_scenario() {
        Ok(y) => {
            DETERMINISM.with(|r| *r.borrow_mut() = y);
            0
        }
        Err(e) => {
            REPORT.with(|rep| *rep.borrow_mut() = format!("{e:?}"));
            1
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn determinism_ptr() -> *const f64 {
    DETERMINISM.with(|r| r.as_ptr() as *const f64)
}

/// Chunk k's coefficients (float64), null / 0 when absent.
#[unsafe(no_mangle)]
pub extern "C" fn engine_chunk_ptr(k: i32) -> *const f64 {
    ENGINE.with(|e| e.borrow().as_ref().and_then(|en| en.world.eph.get_chunk(k as i64).map(|c| c.as_ptr())).unwrap_or(std::ptr::null()))
}
#[unsafe(no_mangle)]
pub extern "C" fn engine_chunk_len(k: i32) -> usize {
    ENGINE.with(|e| e.borrow().as_ref().and_then(|en| en.world.eph.get_chunk(k as i64).map(|c| c.len())).unwrap_or(0))
}

/// Drop chunk k (ReplayEphemeris.evict: checkpoints stay, so it rebuilds bit-identically). Returns 1 if it was present.
#[unsafe(no_mangle)]
pub extern "C" fn engine_evict(k: i32) -> u32 {
    ENGINE.with(|e| e.borrow_mut().as_mut().expect("engine_new first").world.eph.evict(&[k as i64]) as u32)
}

/// Floats per step record of engine_propagate: t, tPrev, y[7], yOld[7], dense (0/1), h, F[7 * 7] (h and F zero when dense is 0).
pub const STEP_RECORD: usize = 4 + 7 + 7 + 7 * 7;

/// The planner's propagate (src/physics/spacecraft.ts propagate) in one call,
/// over the engine's world (its ephemeris and force model are the replay's,
/// which is what the planner worker's ReplayEphemeris is). y0: 7 floats;
/// burns: 9 floats each as read_burns. Chunks covering [t0, t1] are built
/// first (from the checkpoint asset) unless present.
///
/// record 0: no step records (no onStep). record 1: one STEP_RECORD per
/// accepted step into engine_samples_ptr/len, so JavaScript can run its
/// onStep after the fact; the dense-output polynomial (Dop853::dense) is
/// included for steps with t >= dense_from or containing one of the n_at
/// times at dense_at (tPrev < q <= t), zeros (dense 0) elsewhere.
/// Result (t, y[7], accepted, rejected) in engine_result_ptr. Returns 0, or 1
/// on a propagation error (InvalidBurn, the integrator, a dense-output stage),
/// the reason in the report.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn engine_propagate(y0: *const f64, t0: f64, t1: f64, rtol: f64, dry: f64, burns: *const f64, nb: usize, record: u32, dense_from: f64, dense_at: *const f64, n_at: usize) -> u32 {
    let y0 = unsafe { std::slice::from_raw_parts(y0, 7) }.to_vec();
    let burns = read_burns(burns, nb);
    let at: Vec<f64> = if n_at == 0 { Vec::new() } else { unsafe { std::slice::from_raw_parts(dense_at, n_at) }.to_vec() };
    ENGINE.with(|e| {
        let mut g = e.borrow_mut();
        let en = g.as_mut().expect("engine_new first");
        let Engine { world, samples, result, .. } = en;
        samples.clear();
        world.eph.ensure(t0.min(t1), t0.max(t1));
        let opts = PropagateOptions { rtol, dry_mass: dry };
        let mut dense_err: Option<String> = None;
        let res = if record == 0 {
            sc::propagate(&mut world.eph, &mut world.fm, &y0, t0, t1, &burns, &opts, None)
        } else {
            let mut cb = |v: &mut sc::StepView<'_, '_, ChebEphemeris>| {
                let t = v.t();
                let tp = v.t_prev();
                let want = t >= dense_from || at.iter().any(|&q| q > tp && q <= t);
                samples.push(t);
                samples.push(tp);
                samples.extend_from_slice(v.y());
                samples.extend_from_slice(v.y_old());
                if want {
                    match v.dense() {
                        Ok((h, f)) => {
                            samples.push(1.0);
                            samples.push(h);
                            samples.extend_from_slice(f);
                        }
                        Err(e) => {
                            dense_err = Some(format!("{e:?}"));
                            return false;
                        }
                    }
                } else {
                    samples.push(0.0);
                    samples.extend(std::iter::repeat_n(0.0, 1 + 7 * 7));
                }
                true
            };
            sc::propagate(&mut world.eph, &mut world.fm, &y0, t0, t1, &burns, &opts, Some(&mut cb))
        };
        if let Some(m) = dense_err {
            REPORT.with(|rep| *rep.borrow_mut() = m);
            return 1;
        }
        match res {
            Ok(r) => {
                result[0] = r.t;
                result[1..8].copy_from_slice(&r.y);
                result[8] = r.accepted as f64;
                result[9] = r.rejected as f64;
                0
            }
            Err(e) => {
                REPORT.with(|rep| *rep.borrow_mut() = propagate_message(&e));
                1
            }
        }
    })
}

/// A propagation error as the planning code reports it (the retired TypeScript
/// propagator's Error messages, numbers as JavaScript prints them).
fn propagate_message(e: &sc::PropagateError) -> String {
    use crate::dop853::DopError as D;
    use crate::mission::jsfmt::num;
    match e {
        sc::PropagateError::InvalidBurn(m) => m.clone(),
        sc::PropagateError::Integrator(d) => match d {
            D::NonFiniteState { t, h } => format!("non-finite state in step at t={}, h={}: state or derivative is not finite", num(*t), num(*h)),
            D::NonFiniteErrorNorm { t, h } => format!("non-finite error norm at t={}, h={}: state or derivative is not finite", num(*t), num(*h)),
            D::StepUnderflow { t } => format!("step size underflow at t={}", num(*t)),
            D::TEndNotAfter => "step: tEnd must be after current time".into(),
            D::Rhs(m) => m.clone(),
            other => format!("{other:?}"),
        },
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn engine_result_ptr() -> *const f64 {
    ENGINE.with(|e| e.borrow().as_ref().map_or(std::ptr::null(), |en| en.result.as_ptr()))
}

thread_local! {
    static ASCENT_BODIES: crate::mission::mdata::MissionData = crate::mission::mdata::MissionData::parse(crate::data::MISSION_JSON);
}

/// The analytic ascent alone (mission::ascent compute_ascent / compute_direct_ascent),
/// for the editor's preview and launch charts (src/app/core-ascent.ts). Needs no
/// engine or world. Input: n float64 at ptr:
///   mode (0 parking, 1 direct), body (0 earth, 1 moon), gm, radius,
///   x1, x2 (parking: altitudeM, unused; direct: c3, injectionAltitudeM),
///   alongTrack, crossTrack, stage count, then per stage wetMass, dryMass,
///   engine count, then per engine thrust, isp, restartable, throttleable
///   (flags: 0 absent, 1 false, 2 true).
/// Returns 0 with the result as JSON in the report (wire::parking / wire::direct,
/// or {"ok":false,"reason","liftoffTW"}), or 1 with the error in the report (what
/// the TypeScript threw: exactLn / exactExp out of domain, or malformed input).
#[unsafe(no_mangle)]
pub extern "C" fn ascent(ptr: *const f64, n: usize) -> u32 {
    use crate::mission::ascent::{compute_ascent, compute_direct_ascent, Ascent, Geometry};
    use crate::mission::plan::{Engine, Stage};
    use crate::mission::wire;
    let x: &[f64] = if n == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, n) } };
    let mut i = 0usize;
    let mut next = || -> Result<f64, String> {
        let v = *x.get(i).ok_or("ascent: input too short")?;
        i += 1;
        Ok(v)
    };
    let run = |next: &mut dyn FnMut() -> Result<f64, String>| -> Result<String, String> {
        let count = |v: f64| -> Result<usize, String> { if (0.0..=1e6).contains(&v) && (v as usize) as f64 == v { Ok(v as usize) } else { Err(format!("ascent: bad count {v}")) } };
        let flag = |v: f64| if v == 0.0 { None } else { Some(v == 2.0) };
        let mode = next()?;
        let body_id = next()?;
        let (gm, radius, x1, x2) = (next()?, next()?, next()?, next()?);
        let geom = Geometry { along_track: next()?, cross_track: next()? };
        let ns = count(next()?)?;
        let mut stages = Vec::with_capacity(ns.min(64));
        for _ in 0..ns {
            let (wet_mass, dry_mass) = (next()?, next()?);
            let ne = count(next()?)?;
            let mut engines = Vec::with_capacity(ne.min(64));
            for _ in 0..ne {
                engines.push(Engine { thrust: next()?, isp: next()?, restartable: flag(next()?), throttleable: flag(next()?) });
            }
            stages.push(Stage { wet_mass, dry_mass, engines });
        }
        ASCENT_BODIES.with(|d| {
            let body = if body_id == 1.0 { &d.ascent_moon } else { &d.ascent_earth };
            let refused = |reason: &str, tw: f64| format!("{{\"ok\":false,\"reason\":{},\"liftoffTW\":{}}}", wire::s(reason), wire::n(tw));
            Ok(if mode == 1.0 {
                match compute_direct_ascent(&stages, gm, radius, x1, x2, geom, body)? {
                    Ascent::Ok(a) => wire::direct(&a),
                    Ascent::Refused { reason, liftoff_tw } => refused(&reason, liftoff_tw),
                }
            } else {
                match compute_ascent(&stages, gm, radius, x1, geom, body)? {
                    Ascent::Ok(a) => wire::parking(&a),
                    Ascent::Refused { reason, liftoff_tw } => refused(&reason, liftoff_tw),
                }
            })
        })
    };
    let (code, text) = match run(&mut next) {
        Ok(j) => (0, j),
        Err(e) => (1, e),
    };
    REPORT.with(|rep| *rep.borrow_mut() = text);
    code
}

/// The sandbox replay spheres of influence (mission::sandbox, from the embedded
/// mission data and the world's initial states): the app's drawn spheres, event
/// list and planner (src/app/core-ascent.ts sandboxSpheres). Writes
/// [{"body","radius"},...] (body-table order, wire numbers) to the report; returns 0.
#[unsafe(no_mangle)]
pub extern "C" fn sandbox_spheres() -> u32 {
    use crate::mission::wire;
    let text = ASCENT_BODIES.with(|d| {
        let items: Vec<String> = crate::mission::sandbox::sandbox_spheres(d, &crate::data::world().initial)
            .iter()
            .map(|(b, r)| format!("{{\"body\":{},\"radius\":{}}}", wire::s(b), wire::n(*r)))
            .collect();
        format!("[{}]", items.join(","))
    });
    REPORT.with(|rep| *rep.borrow_mut() = text);
    0
}

/// Issue #281's timings (feature `lab`, never in a shipped build; core/scripts/lunar-wasm.mjs). The text is
/// "config altitude_km rtol days max_steps": a replay of a coast at the Moon, chunks warm. Returns steps
/// (lab_seconds: the time they took, by the host's `lab_now`). Needs add_file: the checkpoint asset, "coefficients".
#[cfg(feature = "lab")]
#[unsafe(no_mangle)]
pub extern "C" fn lab_replay(ptr: *const u8, len: usize) -> u32 {
    use crate::lunar_lab as lab;
    let t: Vec<String> = text(ptr, len).split(' ').map(String::from).collect();
    let f = |i: usize| t[i].parse::<f64>().unwrap();
    let c = lab::parse_coefficients(std::str::from_utf8(&file("coefficients").unwrap()).unwrap());
    let l = lab::lab(&file("checkpoints-1950-2100.bin").unwrap(), Some(&c), &t[0]);
    let k = lab::Case { label: String::new(), hp: f(1) * 1e3, ha: f(1) * 1e3, inc: 60.0, node: 40.0, argp: 0.0, nu: 0.0, days: f(3) };
    let r = lab::time_replay(l, "moon", &k, 852984000.0, f(2), f(4) as u64, &mut || unsafe { lab_now() });
    LAB_SECONDS.with(|s| s.set(r.1));
    REPORT.with(|p| *p.borrow_mut() = r.5.clone());
    r.0 as u32
}
#[cfg(feature = "lab")]
thread_local!(static LAB_SECONDS: std::cell::Cell<f64> = const { std::cell::Cell::new(0.0) });
#[cfg(feature = "lab")]
#[unsafe(no_mangle)]
pub extern "C" fn lab_seconds() -> f64 {
    LAB_SECONDS.with(|s| s.get())
}
#[cfg(feature = "lab")]
#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn lab_now() -> f64;
}
