//! Keeping near Phobos and Deimos (docs/mars-moons.md): they hold no orbit, but a craft on an orbit of Mars much like the moon's
//! goes around it, backwards, as seen from it (a quasi-satellite, as JAXA's MMX is to be).
//! STUDY=1 finds the starts and prints the table of the document; the tests fly two of them.

use sendit_core::cheb::ChebEphemeris;
use sendit_core::dmath;
use sendit_core::mission::events::{EventFinder, EventKind, NoStep};
use sendit_core::mission::mdata::MissionData;
use sendit_core::mission::replay::{finder_bodies, MissionWorld};
use sendit_core::small_moons::SMALL_MOONS_MODEL;
use sendit_core::spacecraft::{propagate, Ephemeris, PropagateOptions, StepView};
use std::path::PathBuf;

const MARS: usize = 5;
const DAY: f64 = 86400.0;
const GONE: f64 = 1e6;

fn world() -> MissionWorld<'static> {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let asset = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/data/checkpoints-1950-2100.bin")).unwrap();
    let (eph, fm) = sendit_core::data::ephemeris(&sendit_core::data::world(), Some(&asset), Some(&d.checkpoint_version)).unwrap();
    MissionWorld { eph, fm, d }
}

fn norm(v: &[f64]) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}
fn cross(a: &[f64], b: &[f64]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// The moon's state from Mars.
fn about_mars(w: &mut MissionWorld<'_>, moon: usize, t: f64) -> [f64; 6] {
    let (mut m, mut s) = ([0.0; 6], [0.0; 6]);
    Ephemeris::body_state(&mut w.eph, MARS, t, &mut m);
    Ephemeris::body_state(&mut w.eph, moon, t, &mut s);
    std::array::from_fn(|i| s[i] - m[i])
}

/// The first time after `t` at which the moon is nearest to Mars.
fn periapsis(w: &mut MissionWorld<'_>, moon: usize, t: f64) -> f64 {
    let mut climb = |t: f64| {
        let s = about_mars(w, moon, t);
        (0..3).map(|i| s[i] * s[3 + i]).sum::<f64>()
    };
    let mut a = t;
    while !(climb(a) < 0.0 && climb(a + 60.0) >= 0.0) {
        a += 60.0;
    }
    a.floor() + 30.0
}

/// `r0` from the moon's center, outward from Mars, moving backwards (positive) or forwards along the moon's way at `v` from the moon (axes that do not turn).
fn beside(w: &mut MissionWorld<'_>, moon: usize, t: f64, r0: f64, v: f64) -> [f64; 7] {
    let s = about_mars(w, moon, t);
    let out: [f64; 3] = std::array::from_fn(|i| s[i] / norm(&s[..3]));
    let up = cross(&s[..3], &s[3..]);
    let along = cross(&up, &out).map(|x| x / norm(&up));
    let mut a = [0.0; 6];
    Ephemeris::body_state(&mut w.eph, moon, t, &mut a);
    std::array::from_fn(|i| if i < 3 { a[i] + r0 * out[i] } else if i < 6 { a[i] - v * along[i - 3] } else { 1000.0 })
}

#[derive(Debug, Clone, Copy)]
struct Stay {
    nearest: f64,
    farthest: f64,
    /// Until it hit the moon or was 1,000 km away, s.
    lasted: f64,
    hit: bool,
    left: bool,
    /// Times around the moon as seen turning with it (backwards: negative).
    turns: f64,
}

fn stay(w: &mut MissionWorld<'_>, moon: usize, y: &[f64; 7], t0: f64, days: f64, rtol: f64, model: u32) -> Stay {
    w.fm.fly_model(model);
    let mut f = EventFinder::new(&finder_bodies(w.d, &w.eph, SMALL_MOONS_MODEL), None, &[], true).unwrap();
    f.quick = true;
    f.start(&mut NoStep(&mut w.eph), t0, y);
    let mut s = Stay { nearest: f64::INFINITY, farthest: 0.0, lasted: days * DAY, hit: false, left: false, turns: 0.0 };
    let mut angle = None::<f64>;
    let mut on_step = |v: &mut StepView<'_, '_, ChebEphemeris>| {
        let (t, t_prev) = (v.t(), v.t_prev());
        if f.step(v, t, t_prev).unwrap().is_some() {
            return false;
        }
        for k in 1..=4 {
            let at = t_prev + (t - t_prev) * k as f64 / 4.0;
            let (mut y, mut m, mut p) = ([0.0; 7], [0.0; 6], [0.0; 6]);
            v.interpolate(at, &mut y).unwrap();
            v.body_state(moon, at, &mut m);
            v.body_state(MARS, at, &mut p);
            let d: [f64; 3] = std::array::from_fn(|i| y[i] - m[i]);
            let r: [f64; 6] = std::array::from_fn(|i| m[i] - p[i]);
            let up = cross(&r[..3], &r[3..]);
            let along = cross(&up, &r[..3]);
            let dot = |b: &[f64]| (0..3).map(|i| d[i] * b[i]).sum::<f64>() / norm(b);
            let a = dmath::atan2(dot(&along), dot(&r[..3]));
            if let Some(before) = angle {
                let mut da = a - before;
                da -= (da / std::f64::consts::TAU).round() * std::f64::consts::TAU;
                s.turns += da / std::f64::consts::TAU;
            }
            angle = Some(a);
            let far = norm(&d);
            (s.nearest, s.farthest) = (s.nearest.min(far), s.farthest.max(far));
            if far > GONE {
                (s.left, s.lasted) = (true, at - t0);
                return false;
            }
        }
        true
    };
    propagate(&mut w.eph, &mut w.fm, y, t0, t0 + days * DAY, &[], &PropagateOptions { rtol, dry_mass: 0.0 }, Some(&mut on_step)).unwrap();
    if let Some(e) = f.events.iter().find(|e| e.kind == EventKind::Impact) {
        (s.hit, s.lasted) = (true, e.t - t0);
    }
    s
}

/// The speed from the moon, backwards, that keeps a craft from `r0` nearest to it for `days`: a scan, then finer ones around the best.
fn best_speed(w: &mut MissionWorld<'_>, moon: usize, t0: f64, r0: f64, days: f64, model: u32) -> f64 {
    let s = about_mars(w, moon, t0);
    let turn = norm(&cross(&s[..3], &s[3..])) / (norm(&s[..3]) * norm(&s[..3]));
    let own = (w.d.bodies[moon].gm / r0).sqrt();
    let (mut mid, mut half) = (turn * r0 + 0.75 * own, 0.35 * turn * r0 + 0.75 * own);
    for _ in 0..5 {
        let mut best = (f64::INFINITY, mid);
        for k in -20..=20 {
            let v = mid + half * k as f64 / 20.0;
            let y = beside(w, moon, t0, r0, v);
            let r = stay(w, moon, &y, t0, days, 1e-10, model);
            let bad = if r.hit || r.left { 1e9 - r.lasted } else { r.farthest };
            if bad < best.0 {
                best = (bad, v);
            }
        }
        (mid, half) = (best.1, half / 8.0);
    }
    mid
}

fn told(s: &Stay) -> String {
    let km = format!("{:.1} to {:.1} km", s.nearest / 1e3, s.farthest / 1e3);
    let end = if s.hit { format!("hits after {:.1} h", s.lasted / 3600.0) } else if s.left { format!("1,000 km away after {:.1} h", s.lasted / 3600.0) } else { format!("still there after {:.0} d", s.lasted / DAY) };
    format!("{end}; {km}; {:.1} turns", s.turns)
}

/// Phobos: 50 km out, backwards at 12.14 m/s, a craft is still there after 30 days; from the same start it is not if Phobos has no
/// gravity (model 6). At the speed of a circular orbit it hits the moon or is gone within hours.
#[test]
fn a_craft_keeps_near_phobos_but_not_in_a_circle() {
    let mut w = world();
    let phobos = w.eph.layout.count;
    let t0 = periapsis(&mut w, phobos, 8.6e8);
    let y = beside(&mut w, phobos, t0, 50e3, 12.14);
    let s = stay(&mut w, phobos, &y, t0, 30.0, 1e-10, SMALL_MOONS_MODEL);
    println!("50 km: {}", told(&s));
    assert!(!s.hit && !s.left && s.nearest > 40e3 && s.farthest < 120e3 && s.turns < -90.0, "{s:?}");
    let s = stay(&mut w, phobos, &y, t0, 30.0, 1e-10, 6);
    println!("50 km, no gravity: {}", told(&s));
    assert!((s.hit || s.left) && s.lasted < 5.0 * DAY, "{s:?}");
    for (r0, back) in [(13.1e3, 1.0), (13.1e3, -1.0), (16.1e3, 1.0), (16.1e3, -1.0)] {
        let v = back * (w.d.bodies[phobos].gm / r0).sqrt();
        let y = beside(&mut w, phobos, t0, r0, v);
        let s = stay(&mut w, phobos, &y, t0, 30.0, 1e-10, SMALL_MOONS_MODEL);
        assert!((s.hit || s.left) && s.lasted < DAY, "{r0} m at {v} m/s: {s:?}");
    }
}

/// Deimos, farther from Mars, holds a craft both ways: around it at the speed of a circular orbit, and 50 km out beside it.
#[test]
fn a_craft_keeps_near_deimos() {
    let mut w = world();
    let deimos = w.eph.layout.count + 1;
    let t0 = periapsis(&mut w, deimos, 8.6e8);
    let circular = (w.d.bodies[deimos].gm / 8.1e3).sqrt();
    for (r0, v, least, most, turns) in [(8.1e3, -circular, 6.3e3, 10e3, 140.0), (50e3, 3.2, 40e3, 120e3, -24.0)] {
        let y = beside(&mut w, deimos, t0, r0, v);
        let s = stay(&mut w, deimos, &y, t0, 30.0, 1e-10, SMALL_MOONS_MODEL);
        println!("{:.1} km: {}", r0 / 1e3, told(&s));
        assert!(!s.hit && !s.left && s.nearest > least && s.farthest < most && s.turns / turns > 1.0, "{s:?}");
    }
}

/// How exact the start has to be, and the longer search where ten days did not do.
#[test]
fn margins() {
    if std::env::var("STUDY").is_err() {
        return;
    }
    let mut w = world();
    let (phobos, deimos) = (w.eph.layout.count, w.eph.layout.count + 1);
    let t0 = periapsis(&mut w, phobos, 9.5e8);
    for r0 in [15e3, 30e3] {
        let v = best_speed(&mut w, phobos, t0, r0, 30.0, 7);
        let y = beside(&mut w, phobos, t0, r0, v);
        println!("phobos t0 {t0} {:.0} km, best of 30 d, {v:.4} m/s: {}", r0 / 1e3, told(&stay(&mut w, phobos, &y, t0, 30.0, 1e-10, 7)));
    }
    for (moon, r0) in [(phobos, 20e3), (phobos, 30e3), (phobos, 50e3), (phobos, 100e3), (deimos, 50e3)] {
        let t0 = periapsis(&mut w, moon, 8.6e8);
        let v = best_speed(&mut w, moon, t0, r0, 10.0, 7);
        for dv in [-0.3, -0.1, -0.03, -0.01, 0.01, 0.03, 0.1, 0.3] {
            let y = beside(&mut w, moon, t0, r0, v + dv);
            println!("{} {:.0} km, {dv:+.2} m/s: {}", w.d.bodies[moon].id, r0 / 1e3, told(&stay(&mut w, moon, &y, t0, 30.0, 1e-10, 7)));
        }
    }
    let mimas = w.d.bodies.iter().position(|b| b.id == "mimas").unwrap();
    let saturn = w.d.bodies.iter().position(|b| b.id == "saturn").unwrap();
    let t0 = 8.6e8;
    let (mut a, mut p) = ([0.0; 6], [0.0; 6]);
    Ephemeris::body_state(&mut w.eph, mimas, t0, &mut a);
    Ephemeris::body_state(&mut w.eph, saturn, t0, &mut p);
    let r: [f64; 6] = std::array::from_fn(|i| a[i] - p[i]);
    let out: [f64; 3] = std::array::from_fn(|i| r[i] / norm(&r[..3]));
    let up = cross(&r[..3], &r[3..]);
    let along = cross(&up, &out).map(|x| x / norm(&up));
    for h in [20e3, 40e3] {
        let r0 = w.d.bodies[mimas].reference_radius + h;
        let v = (w.d.bodies[mimas].gm / r0).sqrt();
        for v in [v, -v] {
            let y = std::array::from_fn(|i| if i < 3 { a[i] + r0 * out[i] } else if i < 6 { a[i] + v * along[i - 3] } else { 1000.0 });
            println!("mimas {:.0} km up, {v:.1} m/s: {}", h / 1e3, told(&stay(&mut w, mimas, &y, t0, 30.0, 1e-10, 7)));
        }
    }
}

#[test]
fn study() {
    if std::env::var("STUDY").is_err() {
        return;
    }
    let mut w = world();
    let (phobos, deimos) = (w.eph.layout.count, w.eph.layout.count + 1);
    for start in [8.6e8, 9.5e8, 1.1e9] {
        for (moon, r0s) in [(phobos, &[13e3, 15e3, 20e3, 30e3, 50e3, 100e3][..]), (deimos, &[8e3, 15e3, 30e3, 50e3, 100e3][..])] {
            let id = w.d.bodies[moon].id.clone();
            let t0 = periapsis(&mut w, moon, start);
            for &r0 in r0s {
                let v = best_speed(&mut w, moon, t0, r0, 10.0, 7);
                let y = beside(&mut w, moon, t0, r0, v);
                for rtol in [1e-10, 1e-12] {
                    println!("{id} t0 {t0} quasi-satellite {:.0} km at {v:.4} m/s, {rtol:e}: {}", r0 / 1e3, told(&stay(&mut w, moon, &y, t0, 30.0, rtol, 7)));
                }
                if r0 == 50e3 {
                    println!("   the same start, the moon without gravity: {}", told(&stay(&mut w, moon, &y, t0, 30.0, 1e-10, 6)));
                    let v = best_speed(&mut w, moon, t0, r0, 10.0, 6);
                    let y = beside(&mut w, moon, t0, r0, v);
                    println!("   its own best start, {v:.4} m/s, the moon without gravity: {}", told(&stay(&mut w, moon, &y, t0, 30.0, 1e-10, 6)));
                }
            }
            let r = w.d.bodies[moon].reference_radius;
            for r0 in [1.18 * r, 1.3 * r, 1.45 * r] {
                let v = (w.d.bodies[moon].gm / r0).sqrt();
                for (name, v) in [("forwards", -v), ("backwards", v)] {
                    let y = beside(&mut w, moon, t0, r0, v);
                    println!("{id} t0 {t0} circular speed, {name}, {:.1} km at {:.2} m/s: {}", r0 / 1e3, v.abs(), told(&stay(&mut w, moon, &y, t0, 30.0, 1e-10, 7)));
                }
            }
        }
    }
}
