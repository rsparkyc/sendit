//! Issue #281's measurements in the native engine (feature `lab`):
//!   lunar fly  <coefficients> <config,...;...> [epoch s] < cases   one line per case and configuration
//!   lunar time <coefficients> <configs>                            cost per step by altitude
//!   lunar taper <coefficients> <config>                            taper radii
//! Configurations (src/lunar_lab.rs `spec`) are separated by ';'. A case: label hp_km ha_km inc node argp nu days.
use sendit_core::lunar_lab::*;
use std::io::Read;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

/// 2027-01-10T12:00 UTC to about a minute: the epoch of the lunar missions.
const T0: f64 = 852984000.0;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let asset = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/data/checkpoints-1950-2100.bin")).unwrap();
    let c = parse_coefficients(&std::fs::read_to_string(&a[2]).unwrap());
    let configs: Vec<&str> = a[3].split(';').collect();
    let rtol = std::env::var("RTOL").map_or(1e-12, |v| v.parse().unwrap());
    match a[1].as_str() {
        "fly" => {
            let t0 = a.get(4).map_or(T0, |v| v.parse().unwrap());
            let mut s = String::new();
            std::io::stdin().read_to_string(&mut s).unwrap();
            let cases: Vec<Case> = s.lines().filter(|l| !l.trim().is_empty()).map(parse_case).collect();
            let n = cases.len() * configs.len();
            let next = AtomicUsize::new(0);
            let threads = std::env::var("SENDIT_LEASE_CPU").map_or(1, |v| v.parse().unwrap());
            std::thread::scope(|sc| {
                for _ in 0..threads {
                    sc.spawn(|| {
                        let mut labs: Vec<Option<Lab>> = configs.iter().map(|_| None).collect();
                        loop {
                            let i = next.fetch_add(1, Ordering::Relaxed);
                            if i >= n {
                                break;
                            }
                            let (k, q) = (&cases[i / configs.len()], i % configs.len());
                            let l = labs[q].get_or_insert_with(|| lab(&asset, Some(&c), configs[q]));
                            let w = Instant::now();
                            let f = fly(l, k, t0, &[1.0, 7.0, 30.0], rtol);
                            let p: Vec<String> = f.at.iter().map(|p| format!("{:.4},{:.4},{:.4}", p[0], p[1], p[2])).collect();
                            println!(
                                "{} {} {} {:.3} {:.3} {:.4} {} {} {:.2} {}",
                                k.label, configs[q], f.impact.map_or("-".into(), |d| format!("{d:.4}")), f.min / 1e3, f.max / 1e3, f.days, f.accepted, f.rejected, w.elapsed().as_secs_f64(), p.join(";")
                            );
                        }
                    });
                }
            });
        }
        "time" => {
            println!("config altitude_km steps/day rejected/day us/step(median of 9) us/step(min)");
            for q in &configs {
                let mut l = lab(&asset, Some(&c), q);
                for h in [30.0, 100.0, 200.0, 500.0, 1000.0, 3000.0, 10000.0, 60000.0] {
                    let days = if h < 3000.0 { 1.0 } else { 20.0 };
                    let k = Case { label: String::new(), hp: h * 1e3, ha: h * 1e3, inc: 60.0, node: 40.0, argp: 0.0, nu: 0.0, days };
                    let (mut v, mut n) = (vec![], (0, 0));
                    for r in 0..11 {
                        let w = Instant::now();
                        n = coast(&mut l, &k, T0, rtol);
                        if r > 1 {
                            v.push(w.elapsed().as_secs_f64() * 1e6 / n.0 as f64);
                        }
                    }
                    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
                    println!("{q} {h} {:.0} {:.1} {:.2} {:.2}", n.0 as f64 / days, n.1 as f64 / days, v[4], v[0]);
                }
            }
        }
        "taper" => {
            let w = sendit_core::data::world();
            let m = w.body("moon");
            let s = spec(&c, w.gm[m], w.fields[m].as_ref().unwrap().j2, configs[0]);
            for (i, t) in s.tapers.iter().enumerate() {
                println!("{} {:.4} {:.4} km {:.0} {:.0}", i + 2, t.0 / R_MOON, t.1 / R_MOON, (t.0 - R_MOON) / 1e3, (t.1 - R_MOON) / 1e3);
            }
        }
        "replays" => replays(&asset, &c, configs[0], &std::fs::read_to_string(&a[4]).unwrap(), &mut |l| println!("{l}")),
        // The leaderboard's step budget (100,000), as the replay spends it.
        "budget" => {
            let w = Instant::now();
            println!("config center alt_km steps seconds us/step events days outcome");
            for q in &configs {
                for (center, h) in [("earth", 300.0), ("moon", 100.0), ("moon", 1000.0)] {
                    let k = Case { label: String::new(), hp: h * 1e3, ha: h * 1e3, inc: 60.0, node: 40.0, argp: 0.0, nu: 0.0, days: 2500.0 };
                    let r = time_replay(lab(&asset, Some(&c), q), center, &k, T0, rtol, 100_000, &mut || w.elapsed().as_secs_f64());
                    println!("{q} {center} {h} {} {:.2} {:.1} {} {:.1} {}", r.0, r.1, r.1 * 1e6 / r.0 as f64, r.2, r.3, r.4);
                }
            }
        }
        m => panic!("unknown mode {m}"),
    }
}
