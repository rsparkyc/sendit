//! What is kept of a flight for drawing it, taken by how much the path turns (mission/sampling.rs): nothing of the replay changes,
//! the cubic between samples stays near the path, burns keep the samples at their ends, and a long flight keeps few.
//! Plans: the replay corpus (`sh scripts/fixtures.sh`).

use sendit_core::mission::engine::{replay_drawn, replay_with_snapshots, Drawn, Preview, MARK, STRIDE};
use sendit_core::mission::mdata::MissionData;
use sendit_core::mission::plan::{decode_plan, Plan, Start};
use sendit_core::mission::replay::{MissionWorld, ReplayOptions};
use sendit_core::mission::sampling::{Sampling, ERROR, MOST_TURN};
use std::path::PathBuf;

const TURN: f64 = 0.06;
const CAP: usize = 15_000;
const BY_TURN: Sampling = Sampling::ByTurn { turn: TURN, cap: CAP };

fn world() -> MissionWorld<'static> {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let asset = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/data/checkpoints-1950-2100.bin")).unwrap();
    let (eph, fm) = sendit_core::data::ephemeris(&sendit_core::data::world(), Some(&asset), Some(&d.checkpoint_version)).unwrap();
    MissionWorld { eph, fm, d }
}

fn plan(name: &str, d: &MissionData) -> Plan {
    let dir = std::env::var_os("SENDIT_FIXTURES").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/generated"));
    let text = std::fs::read_to_string(dir.join("replay.txt")).expect("run `sh scripts/fixtures.sh` in core/ first");
    let line = text.lines().find(|l| l.starts_with(&format!("replay {name} "))).unwrap_or_else(|| panic!("no replay {name}"));
    let mut p = decode_plan(line.split(' ').nth(2).unwrap(), d).unwrap();
    p.model = sendit_core::spacecraft::FINE_FIELD_MODEL;
    p
}

/// A circular orbit about `body`, `days` long, without burns.
fn low(d: &MissionData, body: &str, r: f64, v: f64, days: f64) -> Plan {
    let mut p = plan("state-leo", d);
    p.start = Start::State { center: body.into(), state: [r, 0.0, 0.0, 0.0, 0.9 * v, 0.19f64.sqrt() * v] };
    p.duration = days * 86400.0;
    p.burns.clear();
    p.separations = None;
    p
}

/// The most the cubic Hermite through the samples `x` is from the points `dense`, m, and when.
fn worst(x: &[f64], dense: &[f64]) -> (f64, f64) {
    let mut i = 0;
    let mut most = (0.0, 0.0);
    for p in dense.chunks_exact(STRIDE) {
        while (i + 2) * STRIDE < x.len() && x[(i + 1) * STRIDE] < p[0] {
            i += 1;
        }
        let (a, b) = (&x[i * STRIDE..], &x[(i + 1) * STRIDE..]);
        let h = b[0] - a[0];
        let s = (p[0] - a[0]) / h;
        let (s2, s3) = (s * s, s * s * s);
        let mut e = 0.0;
        for k in 1..4 {
            let q = (2.0 * s3 - 3.0 * s2 + 1.0) * a[k] + (s3 - 2.0 * s2 + s) * h * a[k + 3] + (3.0 * s2 - 2.0 * s3) * b[k] + (s3 - s2) * h * b[k + 3];
            e += (q - p[k]) * (q - p[k]);
        }
        if e.sqrt() > most.0 {
            most = (e.sqrt(), p[0]);
        }
    }
    most
}

#[test]
fn the_same_flight_and_never_far_from_it() {
    let mut w = world();
    let o = ReplayOptions::default();
    for name in ["model2-nospheres", "staged", "lunar-free-return/cape-canaveral", "venus-flyby/cape-canaveral", "geo-from-leo/cape-canaveral", "plane-change/cape-canaveral"] {
        let p = plan(name, w.d);
        let until = p.burns.iter().map(|b| p.epoch + b.start).fold(f64::NEG_INFINITY, f64::max);
        let (r, dense, snaps) = replay_with_snapshots(&p, &mut w, &o, 12, until);
        let Drawn { result, samples, snaps: s2, first, marks } = replay_drawn(&p, &mut w, &o, BY_TURN, until);
        assert_eq!(result.digest, r.digest, "{name}");
        assert_eq!(snaps.len(), s2.len(), "{name}");
        assert!(snaps.iter().zip(&s2).all(|(a, b)| a.t.to_bits() == b.t.to_bits() && a.h.to_bits() == b.h.to_bits()), "{name}: snapshots");
        assert_eq!(first, Some(dense[12 * STRIDE]), "{name}");
        assert_eq!(marks.len() as u64, r.steps as u64 / MARK as u64, "{name}");
        // From the same start to the same end, in order.
        assert_eq!(samples[..STRIDE], dense[..STRIDE], "{name}");
        assert_eq!(samples[samples.len() - STRIDE..], dense[dense.len() - STRIDE..], "{name}");
        assert!(samples.chunks_exact(STRIDE).zip(samples.chunks_exact(STRIDE).skip(1)).all(|(a, b)| b[0] > a[0]), "{name}");
        // Where every burn starts and ends there is a sample.
        for (k, b) in result.burns.iter().enumerate() {
            let start = p.epoch + p.burns[k].start;
            for t in [start, start + b.burn_time] {
                assert!(b.burn_time <= 0.0 || samples.chunks_exact(STRIDE).any(|x| (x[0] - t).abs() < 1e-3), "{name}: burn {k} at {}", t - p.epoch);
            }
        }
        let (off, at) = worst(&samples, &dense);
        println!("{name}: {} steps, {} samples (12 a step: {}), at most {off:.1} m off, {:.2} d in", r.steps, samples.len() / STRIDE, dense.len() / STRIDE, (at - p.epoch) / 86400.0);
        assert!(off < 1.5 * ERROR, "{name}: {off} m off");
    }
}

#[test]
fn a_low_orbit_gets_as_many_a_revolution_wherever_it_is() {
    let mut w = world();
    let o = ReplayOptions::default();
    for (body, r, v) in [("earth", 6.6e6, 7771.0), ("moon", 1.85e6, 1628.0), ("mars", 3.6e6, 3449.0), ("jupiter", 7.5e7, 41_100.0)] {
        let p = low(w.d, body, r, v, 0.6);
        let d = replay_drawn(&p, &mut w, &o, BY_TURN, f64::NEG_INFINITY);
        let rev = 2.0 * std::f64::consts::PI * r / v;
        let per = (d.samples.len() / STRIDE) as f64 / ((d.result.final_t - p.epoch) / rev);
        println!("{body}: {per:.0} samples a revolution, {} steps", d.result.steps);
        assert!(per > 0.9 * 2.0 * std::f64::consts::PI / TURN && per < 450.0, "{body}: {per}");
    }
}

#[test]
fn a_long_low_orbit_keeps_fewer_and_the_path_between_them_holds() {
    let mut w = world();
    let o = ReplayOptions::default();
    for (body, r, v, days) in [("earth", 6.75e6, 7684.0, 60.0), ("moon", 1.85e6, 1628.0, 20.0)] {
        let p = low(w.d, body, r, v, days);
        let (_, dense, _) = replay_with_snapshots(&p, &mut w, &o, 6, f64::NEG_INFINITY);
        let d = replay_drawn(&p, &mut w, &o, BY_TURN, f64::NEG_INFINITY);
        let n = d.samples.len() / STRIDE;
        let per = n as f64 / ((d.result.final_t - p.epoch) / (2.0 * std::f64::consts::PI * r / v));
        let (off, _) = worst(&d.samples, &dense);
        println!("{body}, {days} days: {} steps, {n} samples, {per:.0} a revolution, at most {off:.1} m off", d.result.steps);
        assert!(per > 0.9 * 2.0 * std::f64::consts::PI / MOST_TURN, "{body}: {per}");
        assert!(n <= CAP * 5 / 4 || per < 50.0, "{body}: {n}");
        assert!(off < 100.0, "{body}: {off}");
    }
}

#[test]
fn a_preview_in_slices_draws_the_same_path() {
    let mut w = world();
    let o = ReplayOptions::default();
    let p = plan("lunar-free-return/cape-canaveral", w.d);
    let (r, dense, snaps) = replay_with_snapshots(&p, &mut w, &o, 12, p.epoch + p.burns[0].start);
    for slice in [3, 40, u64::MAX] {
        let mut v = Preview::start_rough(&p, &mut w, snaps.last().unwrap(), BY_TURN, sendit_core::mission::dispersion::Dispersion::Actual, None).unwrap();
        let mut all = Vec::new();
        loop {
            let mut x = Vec::new();
            let done = v.advance(&mut w, slice, &mut x).unwrap();
            // Each slice reaches to where the preview is.
            assert_eq!(x[x.len() - STRIDE].to_bits(), v.t().to_bits(), "slices of {slice}");
            all.extend(x);
            if done {
                break;
            }
        }
        assert!(all.chunks_exact(STRIDE).zip(all.chunks_exact(STRIDE).skip(1)).all(|(a, b)| b[0] > a[0]));
        let part: Vec<f64> = dense.chunks_exact(STRIDE).filter(|x| x[0] >= all[0] && x[0] <= v.t().min(r.final_t)).flatten().copied().collect();
        let (off, _) = worst(&all, &part);
        assert!(off < 1.5 * ERROR, "slices of {slice}: {off} m off");
    }
}

#[test]
fn parses_as_the_page_writes_it() {
    assert_eq!(Sampling::parse("7"), Sampling::PerStep(7));
    assert_eq!(Sampling::parse("0"), Sampling::PerStep(1));
    assert_eq!(Sampling::parse("turn 0.06 15000"), BY_TURN);
    for bad in ["", "x", "turn", "turn 0 15000", "turn 0.03", "turn 9 15000", "turn 0.03 -1"] {
        assert_eq!(Sampling::parse(bad), Sampling::PerStep(12), "{bad}");
    }
}
