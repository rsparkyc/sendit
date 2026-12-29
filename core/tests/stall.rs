//! Flights that go on without getting anywhere (#331). A burn held to the orbital frame, partly radial, can turn the
//! velocity through the radius; there the frame's normal, and with it the burn's radial part, turns over, and pushes the
//! velocity back. The integrator follows every turn with steps of microseconds, millions of them: the planner's step
//! records and the replay's samples then overflowed the memory WebAssembly has, a panic. The planner's flight ends in an
//! error now, and the replay's samples are thinned; the scored result is the replay's own step limit, as it was.

use sendit_core::mission::engine::{propagate_recorded, replay_with_samples, Recorder, STEP_RECORD, STRIDE};
use sendit_core::mission::mdata::MissionData;
use sendit_core::mission::plan::{decode_plan, encode_plan, Frame, Plan, PlanBurn, Start};
use sendit_core::mission::replay::{replay, MissionWorld, ReplayOptions};
use sendit_core::spacecraft::{propagate, Burn, BurnFrame, Ephemeris, PropagateOptions, FINE_FIELD_MODEL};
use std::path::PathBuf;
use std::time::Instant;

/// Hours before a flyby of Mars, at the planner's probe (2,000 kg, 900 kg of it dry, 400 N).
const T0: f64 = 937823467.5905648;
const Y0: [f64; 7] = [16736022318.436508, -195967261017.3175, -90325248242.35571, 21694.17092803004, 3615.5412642974206, 430.13765577431496, 2000.0];
const PERIAPSIS: f64 = 937831499.8;
const MARS: usize = 5;
const OPTS: PropagateOptions = PropagateOptions { rtol: 1e-11, dry_mass: 900.0 };

fn world() -> MissionWorld<'static> {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let asset = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/data/checkpoints-1950-2100.bin")).unwrap();
    let (eph, fm) = sendit_core::data::ephemeris(&sendit_core::data::world(), Some(&asset), Some(&d.checkpoint_version)).unwrap();
    MissionWorld { eph, fm, d }
}

/// A capture burn of `duration` s centered `late` s after the closest approach, `up` parts radial to one against the motion.
fn burn(late: f64, up: f64, duration: f64) -> Burn {
    Burn { t_start: PERIAPSIS + late - duration / 2.0, duration, thrust: 400.0, isp: 320.0, direction: [-1.0, 0.0, up], frame: BurnFrame::Orbital { body: MARS } }
}

fn fly(w: &mut MissionWorld<'_>, b: &Burn, out: &mut Vec<f64>) -> Result<(u64, [f64; 7]), String> {
    let record = Recorder { from: f64::NEG_INFINITY, at: &[] };
    propagate_recorded(w, &Y0, T0, b.t_start + b.duration + 1.0, std::slice::from_ref(b), &OPTS, Some(record), out).map(|r| (r.accepted, r.y))
}

#[test]
fn a_burn_whose_frame_chatters_is_an_error() {
    let mut w = world();
    let mut out = Vec::new();
    // What it does, by propagate itself: 100,000 steps come to seconds, far outside the planet.
    let b = burn(2300.0, 3.0, 7500.0);
    let (mut ts, mut nearest) = (Vec::new(), f64::INFINITY);
    w.eph.ensure(T0, b.t_start + b.duration);
    w.fm.fly_model(w.d.physics_model);
    propagate(&mut w.eph, &mut w.fm, &Y0, T0, b.t_start + b.duration + 1.0, std::slice::from_ref(&b), &OPTS, Some(&mut |v| {
        let mut s = [0.0; 6];
        let t = v.t();
        v.body_state(MARS, t, &mut s);
        nearest = nearest.min((0..3).map(|j| (v.y()[j] - s[j]) * (v.y()[j] - s[j])).sum::<f64>().sqrt());
        ts.push(t);
        ts.len() < 101_000
    }))
    .unwrap();
    assert_eq!(ts.len(), 101_000);
    println!("100,000 steps in {:.1} s of flight, never nearer Mars than {:.0} km", ts[100_999] - ts[999], nearest / 1e3);
    assert!(ts[100_999] - ts[999] < 200.0 && nearest > 3.9e6);
    for (late, up, duration) in [(2300.0, 3.0, 7500.0), (2300.0, 30.0, 7500.0), (3000.0, 1.0, 7500.0), (5000.0, 3.0, 5800.0)] {
        let a = Instant::now();
        let e = fly(&mut w, &burn(late, up, duration), &mut out).unwrap_err();
        println!("{e}; {} ms", a.elapsed().as_millis());
        assert!(e.starts_with("the flight stalls at t="), "{e}");
        assert_eq!(out.capacity(), 0);
    }
    // Through the center of Mars: an error too, as before.
    let e = fly(&mut w, &burn(-3000.0, -3.0, 7000.0), &mut out).unwrap_err();
    assert!(e.contains("stalls") || e.contains("underflow"), "{e}");
    // An ordinary burn after all that: propagate's very numbers and steps.
    let b = burn(0.0, 0.0, 8032.0);
    let (steps, y) = fly(&mut w, &b, &mut out).unwrap();
    let r = propagate(&mut w.eph, &mut w.fm, &Y0, T0, b.t_start + b.duration + 1.0, &[b], &OPTS, None).unwrap();
    assert_eq!((steps, y.map(f64::to_bits)), (r.accepted, r.y.map(f64::to_bits)));
    assert_eq!(out.len(), steps as usize * STEP_RECORD);
}

/// No number the planner could hand over panics the core.
#[test]
fn odd_numbers_do_not_panic() {
    let mut w = world();
    let mut out = Vec::new();
    let odd = [0.0, -1.0, 1e-300, 1e20, 1e300, f64::INFINITY, f64::NEG_INFINITY, f64::NAN];
    let ok = burn(0.0, 0.0, 600.0);
    let mut errors = 0;
    let mut run = |y0: [f64; 7], t0: f64, t1: f64, b: Burn, rtol: f64, dry_mass: f64| {
        errors += propagate_recorded(&mut w, &y0, t0, t1, &[b], &PropagateOptions { rtol, dry_mass }, Some(Recorder { from: t0, at: &[t1] }), &mut out).is_err() as u32;
    };
    let t1 = PERIAPSIS + 400.0;
    for x in odd {
        for j in 0..7 {
            let mut y = Y0;
            y[j] = x;
            run(y, T0, t1, ok.clone(), 1e-11, 900.0);
        }
        run(Y0, x, t1.min(x + 1e5), ok.clone(), 1e-11, 900.0);
        run(Y0, T0, x.min(T0 + 1e5), ok.clone(), 1e-11, 900.0);
        run(Y0, x, x, ok.clone(), 1e-11, 900.0);
        run(Y0, T0, x.max(1e12), ok.clone(), 1e-11, 900.0);
        run(Y0, T0, t1, ok.clone(), 1e-11, x);
        if x != 0.0 && x != -1.0 && x != 1e-300 {
            run(Y0, T0, t1, ok.clone(), x, 900.0);
        }
        for f in [|b: &mut Burn, x| b.t_start = x, |b: &mut Burn, x| b.duration = x, |b: &mut Burn, x| b.thrust = x, |b: &mut Burn, x| b.isp = x, |b: &mut Burn, x| b.direction = [x, 0.0, 1.0]] {
            let mut b = ok.clone();
            f(&mut b, x);
            run(Y0, T0, t1, b, 1e-11, 900.0);
        }
    }
    run(Y0, T0, t1, Burn { frame: BurnFrame::Orbital { body: 9999 }, ..ok.clone() }, 1e-11, 900.0);
    println!("{errors} errors");
    assert!(errors > 50);
}

/// The burn in a plan, as a player can make it.
fn plan(w: &mut MissionWorld<'_>) -> Plan {
    let dir = std::env::var_os("SENDIT_FIXTURES").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/generated"));
    let text = std::fs::read_to_string(dir.join("replay.txt")).expect("run `sh scripts/fixtures.sh` in core/ first");
    let line = text.lines().find(|l| l.starts_with("replay state-leo ")).expect("no replay state-leo");
    let mut p = decode_plan(line.split(' ').nth(2).unwrap(), w.d).unwrap();
    let mut s = [0.0; 6];
    Ephemeris::body_state(&mut w.eph, MARS, T0, &mut s);
    let b = burn(2300.0, 3.0, 7500.0);
    p.model = FINE_FIELD_MODEL;
    p.epoch = T0;
    p.duration = 86400.0;
    p.rtol = 1e-11;
    p.start = Start::State { center: "mars".into(), state: std::array::from_fn(|j| Y0[j] - s[j]) };
    p.spacecraft.wet_mass = 2000.0;
    p.spacecraft.dry_mass = 900.0;
    p.spacecraft.engines.truncate(1);
    p.spacecraft.engines[0].thrust = b.thrust;
    p.spacecraft.engines[0].isp = b.isp;
    p.burns = vec![PlanBurn { start: b.t_start - T0, duration: b.duration, engine: 0, stage: None, direction: b.direction, frame: Frame::Orbital("mars".into()), seed: None }];
    p
}

#[test]
fn a_replay_of_it_ends_at_its_step_limit_with_thinned_samples() {
    let mut w = world();
    let p = plan(&mut w);
    println!("{}", encode_plan(&p, w.d).unwrap());
    let o = ReplayOptions::default();
    let bare = replay(&p, &mut w, &o, None, None);
    let a = Instant::now();
    let (r, s) = replay_with_samples(&p, &mut w, &o, 12);
    println!("{} ({}), {} steps, {} samples, {} ms", r.outcome, r.reason, r.steps, s.len() / STRIDE, a.elapsed().as_millis());
    assert_eq!(r.outcome, "step-limit");
    assert_eq!((&bare.outcome, &bare.digest, bare.steps, &bare.reason), (&r.outcome, &r.digest, r.steps, &r.reason));
    assert!(s.len() / STRIDE < 2_000_100);
    assert!(s.chunks_exact(STRIDE).zip(s.chunks_exact(STRIDE).skip(1)).all(|(a, b)| a[0] < b[0]));
    assert_eq!(s[0], T0);
    assert_eq!(s[s.len() - STRIDE], r.final_t);
}
