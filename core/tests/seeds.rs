//! Physics model 4 (issues #202, #205): a burn's execution error comes from the seed stored with it when it was
//! flown. A model-3 plan carried over with each burn's hash as its seed is the same flight bit for bit; a burn
//! without a seed flies exactly as commanded; the flight record (plan format 4) holds the clock and the seeds.

use sendit_core::mission::dispersion::{model3_seeds, SEED_MODEL};
use sendit_core::mission::mdata::MissionData;
use sendit_core::mission::plan::{decode_plan, encode_plan, validate_plan_issues, LaunchCheck, Plan};
use sendit_core::mission::replay::{plan_burns, plan_burns_with, replay, MissionWorld, ReplayOptions};
use std::path::PathBuf;

fn dir() -> PathBuf {
    std::env::var_os("SENDIT_FIXTURES").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/generated"))
}

fn plan(d: &MissionData, name: &str) -> Plan {
    let text = std::fs::read_to_string(dir().join("replay.txt")).expect("run `sh scripts/fixtures.sh` in core/ first");
    let line = text.lines().find(|l| l.starts_with(&format!("replay {name} "))).unwrap();
    let mut p = decode_plan(line.split(' ').nth(2).unwrap(), d).unwrap();
    p.model = 3;
    p
}

/// The model-3 plan as a finished model-4 flight with the same errors.
fn carried(p: &Plan) -> Plan {
    let mut q = p.clone();
    for (b, s) in q.burns.iter_mut().zip(model3_seeds(p)) {
        b.seed = Some(s);
    }
    q.model = SEED_MODEL;
    q.now = Some(q.duration);
    q
}

#[test]
fn a_model_3_flight_carried_over_is_the_same_flight() {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let asset = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/data/checkpoints-1950-2100.bin")).unwrap();
    let w = sendit_core::data::world();
    let (eph, fm) = sendit_core::data::ephemeris(&w, Some(&asset), Some(&d.checkpoint_version)).unwrap();
    let mut world = MissionWorld { eph, fm, d };
    let o = ReplayOptions::default();
    for name in ["model2", "staged", "lunar-free-return/cape-canaveral"] {
        let p = plan(d, name);
        let q = decode_plan(&encode_plan(&carried(&p), d).unwrap(), d).unwrap();
        let (a, b) = (replay(&p, &mut world, &o, None, None), replay(&q, &mut world, &o, None, None));
        assert_eq!(a.outcome, b.outcome, "{name}");
        assert_eq!(a.digest, b.digest, "{name}");
        // Another seed is another flight; no seed is the commanded one.
        let mut r = q.clone();
        r.burns[0].seed = Some(1);
        assert_ne!(replay(&r, &mut world, &o, None, None).digest, b.digest, "{name}");
    }
}

#[test]
fn the_error_comes_from_the_seed_and_the_engine_only() {
    let d = MissionData::parse(sendit_core::data::MISSION_JSON);
    let mut p = carried(&plan(&d, "staged"));
    p.burns[0].seed = Some(0x0123_4567_89ab_cdef);
    let ratio = |p: &Plan| {
        let (b, e) = (&plan_burns(p, &d).unwrap()[0], &plan_burns_with(p, &d, sendit_core::mission::dispersion::Dispersion::None).unwrap()[0]);
        ((b.thrust / e.thrust - 1.0) * b.duration, b.direction)
    };
    let (dt, dir) = ratio(&p);
    assert!(dt != 0.0);
    let mut q = p.clone();
    q.burns[0].start += 17.0;
    q.burns[0].duration += 1.0;
    let (dt2, dir2) = ratio(&q);
    assert!((dt - dt2).abs() < 1e-9, "the same cutoff error for a different burn: {dt} {dt2}");
    assert_eq!(dir, dir2);
    // Not flown yet: exactly as commanded.
    for b in &mut p.burns {
        b.seed = None;
    }
    let exact = plan_burns_with(&p, &d, sendit_core::mission::dispersion::Dispersion::None).unwrap();
    for (a, b) in plan_burns(&p, &d).unwrap().iter().zip(&exact) {
        assert_eq!((a.thrust.to_bits(), a.direction), (b.thrust.to_bits(), b.direction));
    }
}

#[test]
fn the_flight_record_round_trips_and_is_checked() {
    let d = MissionData::parse(sendit_core::data::MISSION_JSON);
    let p = plan(&d, "staged");
    // The bytes of the plan itself are unchanged inside the record; a plan not flown yet is not a record.
    let mut unflown = p.clone();
    unflown.model = SEED_MODEL;
    let plain = encode_plan(&unflown, &d).unwrap();
    assert_eq!(decode_plan(&plain, &d).unwrap(), unflown);
    let codes = |p: &Plan| validate_plan_issues(p, &d, LaunchCheck::Structural, None).iter().map(|i| i.code).collect::<Vec<_>>();
    let at = |now: f64, seeds: usize| {
        let mut q = unflown.clone();
        q.now = Some(now);
        for b in q.burns.iter_mut().take(seeds) {
            b.seed = Some(u64::MAX);
        }
        q
    };
    let (t0, t1) = (p.burns[0].start, p.burns[1].start);
    // At an ignition the burn may or may not have been fired.
    for ok in [at(t0, 0), at(t0, 1), at(t0 + 1.0, 1), at(t1, 1), at(t1, 2), at(p.duration, 2)] {
        assert_eq!(codes(&ok), Vec::<&str>::new());
        assert_eq!(decode_plan(&encode_plan(&ok, &d).unwrap(), &d).unwrap(), ok);
    }
    for (bad, code) in [(at(t0 + 1.0, 0), "seed"), (at(t0 - 1.0, 1), "seed"), (at(t1 + 1.0, 1), "seed"), (at(p.duration + 1.0, 2), "now"), (at(0.0, 0), "now"), (at(f64::NAN, 0), "now")] {
        assert_eq!(codes(&bad), vec![code]);
    }
    let mut old = at(t0 + 1.0, 1);
    old.model = 3;
    assert_eq!(codes(&old), vec!["seed"]);
    let mut lost = at(t0 + 1.0, 1);
    lost.now = None;
    assert_eq!(codes(&lost), vec!["seed"]);
}

/// Model 5 (issue #243): the errors of real engines. A burn keeps its propellant and its time; along the thrust its delta-v
/// changes by the share the draw gives, plus the cutoff error; a solid has no cutoff error. Plans of model 4 keep theirs.
#[test]
fn model_5_flies_the_errors_of_real_engines() {
    use sendit_core::mission::dispersion::{draws, Dispersion, REAL_ERRORS_MODEL};
    let d = MissionData::parse(sendit_core::data::MISSION_JSON);
    let [liquid, solid] = d.burn_errors.unwrap();
    let mut p = carried(&plan(&d, "staged"));
    let of_model_4 = plan_burns(&p, &d).unwrap();
    p.model = REAL_ERRORS_MODEL;
    p.spacecraft.engines[0].throttleable = Some(false);
    let (got, exact) = (plan_burns(&p, &d).unwrap(), plan_burns_with(&p, &d, Dispersion::None).unwrap());
    for (i, x) in [liquid, solid].iter().enumerate() {
        let (b, e, g) = (&got[i], &exact[i], draws(p.burns[i].seed.unwrap()));
        assert_eq!(b.duration, e.duration);
        let k = 1.0 + x.delta_v * g[0];
        assert!((b.isp / e.isp - k).abs() < 1e-15);
        let cutoff = 1.0 + x.cutoff_s * g[0] / e.duration;
        assert!((b.thrust / e.thrust - k * cutoff).abs() < 1e-14, "burn {i}");
        let n = e.direction.iter().map(|x| x * x).sum::<f64>().sqrt();
        let across = (0..3).map(|a| b.direction[a] - e.direction[a] / n).map(|v| v * v).sum::<f64>().sqrt();
        assert!((across - x.pointing_rad * (g[1] * g[1] + g[2] * g[2]).sqrt()).abs() < 1e-12);
    }
    assert_eq!(solid.cutoff_s, 0.0);
    // Data recorded before model 5 has no such errors, and what model 4 flies does not depend on them.
    p.model = SEED_MODEL;
    p.spacecraft.engines[0].throttleable = None;
    let mut old = MissionData::parse(sendit_core::data::MISSION_JSON);
    old.burn_errors = None;
    for (a, b) in plan_burns(&p, &old).unwrap().iter().zip(&of_model_4) {
        assert_eq!((a.thrust.to_bits(), a.isp.to_bits(), a.direction), (b.thrust.to_bits(), b.isp.to_bits(), b.direction));
    }
}
