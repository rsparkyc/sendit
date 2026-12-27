//! Measurements of the planets' finer gravity (docs/planet-gravity.md), on the real engine with fields cut off at a degree:
//!   planets fly  <dir> <planet> <degrees> <reference degree> < cases    differences after 1, 7 and 30 days
//!   planets time <dir> <planet> <degrees> < cases                        replay: steps a day, us a step, ms for 30 days
//! <dir>: <planet>.txt from scripts/make-planet-gravity.py at a high degree. Degree 0: no finer field. A case: hp_km ha_km inc node argp.
use sendit_core::cheb::ChebEphemeris;
use sendit_core::data::{ephemeris_with, world, LUNAR_GRAVITY_TXT, MISSION_JSON};
use sendit_core::dmath::{sincos, DEG};
use sendit_core::mission::{mdata::MissionData, plan::*, replay};
use sendit_core::orientation::{BodyFrame, PrimeMeridianKind, POLE_NODE_SPACING};
use sendit_core::spacecraft::{propagate, Ephemeris, ForceModel, PropagateOptions, StepView};
use std::sync::Mutex;
use std::time::Instant;

const T0: f64 = 852984000.0; // 2027-01-10

fn cut(text: &str, degree: u32) -> String {
    text.lines().filter(|l| l.split(' ').next().unwrap().parse::<u32>().is_ok_and(|n| n <= degree) || !l.starts_with(|c: char| c.is_ascii_digit())).map(|l| format!("{l}\n")).collect()
}

struct Lab { eph: ChebEphemeris, fm: ForceModel, planet: usize, gm: f64, radius: f64, frame: BodyFrame }

fn lab(asset: &[u8], dir: &str, planet: &str, degree: u32) -> Lab {
    let w = world();
    let text = std::fs::read_to_string(format!("{dir}/{planet}.txt")).unwrap();
    let text = cut(&text, degree);
    let mut files = vec![("moon", LUNAR_GRAVITY_TXT)];
    if degree >= 2 { files.push((planet, text.as_str())); }
    let (eph, mut fm) = ephemeris_with(&w, Some(asset), None, &files).unwrap();
    fm.fly_model(if degree == 1 { 5 } else { 6 });
    let i = w.body(planet);
    let kind = if planet == "earth" { PrimeMeridianKind::EarthRotationAngle } else { PrimeMeridianKind::Iau };
    let radius = match planet { "earth" => 6378136.6, "mars" => 3396e3, "venus" => 6051.8e3, "mercury" => 2439.4e3, _ => panic!() };
    Lab { eph, fm, planet: i, gm: w.gm[i], radius, frame: BodyFrame::new(w.model(planet).clone(), kind, POLE_NODE_SPACING) }
}

impl Lab {
    /// The start relative to the planet: elements about its equator, the node counted from the prime meridian.
    fn start(&mut self, k: &[f64]) -> [f64; 6] {
        let (rp, ra) = (self.radius + k[0] * 1e3, self.radius + k[1] * 1e3);
        let e = (ra - rp) / (ra + rp);
        let v = (self.gm / (rp * (1.0 + e))).sqrt() * (1.0 + e);
        let ((so, co), (sn, cn), (si, ci)) = (sincos(k[4] * DEG), sincos(k[3] * DEG), sincos(k[2] * DEG));
        let a = [cn * co - sn * so * ci, sn * co + cn * so * ci, so * si];
        let b = [-cn * so - sn * co * ci, -sn * so + cn * co * ci, co * si];
        let mut m = [0.0; 9];
        self.frame.at(T0, &mut m);
        let mut y = [0.0; 6];
        for i in 0..3 {
            for j in 0..3 {
                y[i] += m[3 * i + j] * rp * a[j];
                y[i + 3] += m[3 * i + j] * v * b[j];
            }
        }
        y
    }
}

/// Positions at 1, 7 and 30 days, and the accepted steps; ends early on the ground.
fn fly(l: &mut Lab, k: &[f64], rtol: f64) -> (Vec<[f64; 3]>, u64) {
    let s = l.start(k);
    let mut b = [0.0; 6];
    Ephemeris::body_state(&mut l.eph, l.planet, T0, &mut b);
    let mut y = [0.0; 7];
    for i in 0..6 { y[i] = s[i] + b[i]; }
    y[6] = 1000.0;
    let (mut out, days, radius, planet) = (vec![], [1.0, 7.0, 30.0], l.radius, l.planet);
    let mut cb = |v: &mut StepView<'_, '_, ChebEphemeris>| {
        while out.len() < 3 && T0 + days[out.len()] * 86400.0 <= v.t() {
            let mut y = [0.0; 7];
            v.interpolate(T0 + days[out.len()] * 86400.0, &mut y).unwrap();
            out.push([y[0], y[1], y[2]]);
        }
        let (t, mut b) = (v.t(), [0.0; 6]);
        v.body_state(planet, t, &mut b);
        let y = v.y();
        (0..3).map(|i| (y[i] - b[i]) * (y[i] - b[i])).sum::<f64>().sqrt() > radius
    };
    let r = propagate(&mut l.eph, &mut l.fm, &y, T0, T0 + 30.0 * 86400.0, &[], &PropagateOptions { rtol, dry_mass: 0.0 }, Some(&mut cb)).unwrap();
    (out, r.accepted)
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let asset = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/data/checkpoints-1950-2100.bin")).unwrap();
    let degrees: Vec<u32> = a[4].split(',').map(|x| x.parse().unwrap()).collect();
    let cases: Vec<Vec<f64>> = std::io::stdin().lines().map(|l| l.unwrap().split_whitespace().map(|x| x.parse().unwrap()).collect()).collect();
    let rtol: f64 = std::env::var("RTOL").map_or(if a[1] == "fly" { 1e-12 } else { 1e-10 }, |v| v.parse().unwrap());
    if a[1] == "fly" {
        let mut all = vec![a[5].parse::<u32>().unwrap()];
        all.extend(&degrees);
        let jobs: Vec<(usize, usize)> = (0..all.len()).flat_map(|d| (0..cases.len()).map(move |c| (d, c))).collect();
        let next = std::sync::atomic::AtomicUsize::new(0);
        let res = Mutex::new(vec![None; jobs.len()]);
        let threads = std::env::var("SENDIT_LEASE_CPU").map_or(1, |v| v.parse().unwrap());
        std::thread::scope(|s| {
            for _ in 0..threads {
                s.spawn(|| {
                    let mut labs: Vec<Option<Lab>> = all.iter().map(|_| None).collect();
                    loop {
                        let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        if i >= jobs.len() { break; }
                        let (d, c) = jobs[i];
                        let l = labs[d].get_or_insert_with(|| lab(&asset, &a[2], &a[3], all[d]));
                        let r = fly(l, &cases[c], rtol);
                        res.lock().unwrap()[i] = Some(r);
                    }
                });
            }
        });
        let res = res.into_inner().unwrap();
        let at = |d: usize, c: usize| res[d * cases.len() + c].as_ref().unwrap();
        let mut heights: Vec<(f64, f64)> = vec![];
        for c in &cases { if !heights.contains(&(c[0], c[1])) { heights.push((c[0], c[1])); } }
        println!("planet altitude degree | median / largest km after 1 d | 7 d | 30 d | steps a day | flew 30 d");
        for h in heights {
            let cs: Vec<usize> = (0..cases.len()).filter(|&c| (cases[c][0], cases[c][1]) == h).collect();
            for d in 0..all.len() {
                let mut line = format!("{} {}x{} {:3} |", a[3], h.0, h.1, all[d]);
                for j in 0..3 {
                    let mut v: Vec<f64> = cs.iter().filter_map(|&c| {
                        let (p, q) = (at(0, c).0.get(j)?, at(d, c).0.get(j)?);
                        Some((0..3).map(|i| (p[i] - q[i]) * (p[i] - q[i])).sum::<f64>().sqrt() / 1e3)
                    }).collect();
                    v.sort_by(f64::total_cmp);
                    if v.is_empty() { line += " - |"; continue; }
                    line += &format!(" {:.3} / {:.3} |", v[v.len() / 2], v[v.len() - 1]);
                }
                let full: Vec<u64> = cs.iter().map(|&c| at(d, c)).filter(|r| r.0.len() == 3).map(|r| r.1).collect();
                println!("{line} {:.0} | {}/{}", full.iter().sum::<u64>() as f64 / full.len().max(1) as f64 / 30.0, full.len(), cs.len());
            }
        }
        return;
    }
    let d = MissionData::parse(MISSION_JSON);
    println!("planet case degree | steps for the flight | days | us a step (least of 7) | ms for 30 days");
    for &n in &degrees {
        for k in &cases {
            let mut l = lab(&asset, &a[2], &a[3], n);
            let state = l.start(k);
            let days = std::env::var("DAYS").map_or(30.0, |v| v.parse().unwrap());
            l.eph.ensure(T0, T0 + days * 86400.0);
            let engines = vec![Engine { thrust: 1000.0, isp: 300.0, restartable: None, throttleable: None }];
            let model = if n == 1 { 5 } else { 6 };
            let p = Plan { format: 1, model, data: d.fingerprint.clone(), epoch: T0, duration: days * 86400.0, rtol, start: Start::State { center: a[3].clone(), state }, spacecraft: Stage { wet_mass: 1000.0, dry_mass: 500.0, engines }, burns: vec![], lower_stages: None, separations: None, now: None };
            let mut world = replay::MissionWorld { eph: l.eph, fm: l.fm, d: &d };
            let o = replay::ReplayOptions { max_steps: Some(100_000), allow_version_mismatch: true, ..Default::default() };
            let mut best = f64::INFINITY;
            let mut r = None;
            for _ in 0..7 {
                let t = Instant::now();
                r = Some(replay::replay(&p, &mut world, &o, None, None));
                best = best.min(t.elapsed().as_secs_f64());
            }
            let r = r.unwrap();
            let flown = (r.final_t - T0) / 86400.0;
            println!("{} {:?} {n} | {} | {flown:.1} {} | {:.2} | {:.1}", a[3], k, r.steps, r.outcome, best * 1e6 / r.steps as f64, best * 1e3 * 30.0 / flown);
        }
    }
}
