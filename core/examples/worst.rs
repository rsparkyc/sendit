//! us per accepted step of replays, for the verifier's worst case: worst <repo root> <repeats> [case].
use sendit_core::mission::{engine::{replay_options_for, replay_with_samples}, mdata::MissionData, plan::*, replay::{replay, MissionWorld}};
use std::time::Instant;
const DAY: f64 = 86400.0;
fn main() {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let root = std::env::args().nth(1).unwrap();
    let reps: usize = std::env::args().nth(2).unwrap().parse().unwrap();
    let only = std::env::args().nth(3).unwrap_or_default();
    let asset = std::fs::read(format!("{root}/src/data/checkpoints-1950-2100.bin")).unwrap();
    let w = sendit_core::data::world();
    let (eph, fm) = sendit_core::data::ephemeris(&w, Some(&asset), Some(&d.checkpoint_version)).unwrap();
    let mut world = MissionWorld { eph, fm, d };
    let code = "UwECAOpiqHYAAAAAo-GxQQAAAAAAiNNAu73X2d982z0ABWVhcnRoAAAAAPCzWkEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHq9QAAAAAAAAAAAAAAAAABAj0AAAAAAAEB_QAEAAAAAAECPQAAAAAAAwHJAAgAAAAAAAECPQAAAAAAAAFlAAAAAAAAAAAAAAAAAAAAA8D-amZmZmZnJPwAAAAAAAIizQAAAAAAAwHJAAAAAAAAAAPC_AAAAAAAAAAAAAAAAAAAAAAEFZWFydGg";
    let mut base = decode_plan(code, d).unwrap();
    base.model = 6; base.burns.clear(); base.epoch = 852e6;
    let gm = |id: &str| d.bodies.iter().find(|b| b.id == id).unwrap().gm;
    let orbit = |c: &str, r: f64, inc: f64, k: f64| { let v = k * (gm(c) / r).sqrt(); let (s, co) = (inc.to_radians().sin(), inc.to_radians().cos()); Start::State { center: c.into(), state: [r, 0.0, 0.0, 0.0, v * co, v * s] } };
    let rt = std::cell::Cell::new(1e-10);
    let mut cases = vec![];
    for rtol in [1e-12, 1e-10, 1e-8] { for (n, c, r, i, k) in [("moon200","moon",1.938e6,150.0,1.0),("earth300","earth",6.678e6,60.0,1.0),("earth300r","earth",6.678e6,150.0,1.0),("earth-ecc","earth",6.6e6,150.0,1.1),("mars200","mars",3.596e6,60.0,1.0),("mars200r","mars",3.596e6,150.0,1.0),("mars-ecc","mars",3.596e6,150.0,1.1),("venus300","venus",6.352e6,150.0,1.0),("venus-ecc","venus",6.352e6,150.0,1.1),("mercury200","mercury",2.64e6,150.0,1.0),("mercury-ecc","mercury",2.64e6,150.0,1.1)] {
        cases.push((format!("{n} {rtol:e}"), orbit(c, r, i, k), rtol)); } }
    for (name, start, rtol) in cases { let _ = &rt;
        if !name.contains(only.as_str()) { continue; }
        let mut p = base.clone(); p.start = start; p.duration = 7.0 * DAY; p.rtol = rtol; { let o = replay_options_for(d, "sandbox", &w.initial); let n = replay(&p, &mut world, &o, None, None).steps; p.duration = (7.0 * DAY * 20000.0 / n as f64).min(2000.0 * DAY); } p.now = None;
        let o = replay_options_for(d, "sandbox", &w.initial);
        let r = replay_with_samples(&p, &mut world, &o, 1).0;
        let mut ts = vec![];
        let mut n = 0;
        for _ in 0..reps { let t = Instant::now(); let q = replay(&p, &mut world, &o, None, None); ts.push(t.elapsed().as_secs_f64() * 1e6); n = q.steps; }
        ts.sort_by(f64::total_cmp);
        println!("{name}|{n}|{}|{:.3}|{:.3}|{}", r.digest, ts[0] / n as f64, ts[reps / 2] / n as f64, r.outcome);
    }
}
