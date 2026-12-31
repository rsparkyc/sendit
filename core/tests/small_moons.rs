//! Phobos and Deimos (#420, src/small_moons.rs): their paths against JPL's states, flights past and into them against a
//! fine-stepped integration of the same forces, and flights that never come near Mars against physics model 6.
//! docs/mars-moons.md has what these print.

use sendit_core::cheb::ChebEphemeris;
use sendit_core::mission::events::{EventFinder, EventKind, NoStep, TrajectoryEvent};
use sendit_core::mission::mdata::MissionData;
use sendit_core::mission::replay::{finder_bodies, MissionWorld};
use sendit_core::small_moons::SMALL_MOONS_MODEL;
use sendit_core::spacecraft::{coast_derivative, propagate, Ephemeris, PropagateOptions, StepView};
use std::path::PathBuf;

const MARS: usize = 5;
const DAY: f64 = 86400.0;

fn world() -> MissionWorld<'static> {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let asset = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/data/checkpoints-1950-2100.bin")).unwrap();
    let (eph, fm) = sendit_core::data::ephemeris(&sendit_core::data::world(), Some(&asset), Some(&d.checkpoint_version)).unwrap();
    MissionWorld { eph, fm, d }
}

fn norm(v: &[f64]) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}
fn off(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(a, b)| (a - b) * (a - b)).sum::<f64>().sqrt()
}

struct Random(u32);
impl Random {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1103515245).wrapping_add(12345);
        (self.0 >> 8) as f64 / 16777216.0
    }
    fn direction(&mut self) -> [f64; 3] {
        loop {
            let v: [f64; 3] = std::array::from_fn(|_| 2.0 * self.unit() - 1.0);
            let r = norm(&v);
            if r > 0.1 && r < 1.0 {
                return v.map(|x| x / r);
            }
        }
    }
    /// A direction at right angles to `a`.
    fn across(&mut self, a: [f64; 3]) -> [f64; 3] {
        loop {
            let b = self.direction();
            let c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
            if norm(&c) > 0.1 {
                return c.map(|x| x / norm(&c));
            }
        }
    }
}

#[test]
fn the_paths_are_where_jpl_has_them() {
    let mut w = world();
    assert_eq!(w.eph.bodies(), w.d.bodies.len());
    let text = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../test/fixtures/horizons-mars-moons.json")).unwrap();
    let all = sendit_core::json::parse(&text).unwrap();
    for (j, id) in ["phobos", "deimos"].into_iter().enumerate() {
        let b = w.eph.layout.count + j;
        assert_eq!(w.d.bodies[b].id, id);
        assert!(w.d.bodies[b].on_path && w.d.bodies[b].parent as usize == MARS);
        assert_eq!(w.d.bodies[b].gm, w.eph.small.as_ref().unwrap().paths[j].gm);
        let (mut sum, mut worst, mut speed, mut series, mut n) = (0.0, 0.0f64, 0.0f64, 0.0f64, 0);
        for r in all.get("states").unwrap().arr(id) {
            let r = r.nums();
            let path = w.eph.small.as_ref().unwrap().paths[j].at(r[0]);
            // The path everywhere; the series of it that a chunk has where chunks build at once, from their own checkpoints.
            let e = off(&path, &r[1..4]);
            (sum, worst, n) = (sum + e * e, worst.max(e), n + 1);
            if r[0] > -49.9 * 365.25 * DAY && r[0] < 99.9 * 365.25 * DAY {
                let (mut m, mut s) = ([0.0; 6], [0.0; 6]);
                Ephemeris::body_state(&mut w.eph, MARS, r[0], &mut m);
                Ephemeris::body_state(&mut w.eph, b, r[0], &mut s);
                let rel: Vec<f64> = (0..6).map(|i| s[i] - m[i]).collect();
                series = series.max(off(&rel[..3], &path));
                speed = speed.max(off(&rel[3..], &r[4..7]));
            }
            assert!(e < 300.0, "{id} at {}: {e} m", r[0]);
        }
        println!("{id}: {n} states of 1900 to 2150, {:.0} m rms and {worst:.0} m at worst; {speed:.3} m/s; its series within {:.1} mm", (sum / n as f64).sqrt(), 1e3 * series);
        assert!(n == 240 && series < 0.02 && speed < 0.1);
        let path = &w.eph.small.as_ref().unwrap().paths[j];
        assert!((path.period() / DAY - [0.31891, 1.26244][j]).abs() < 1e-4);
        println!("  acceleration at most {:.4} m/s^2", path.accel_bound());
    }
}

/// The massive bodies are what they were: the same coefficients, with the moons' after them.
#[test]
fn a_chunk_begins_as_it_did() {
    let mut w = world();
    let mut without = world();
    without.eph.small = None;
    for k in [-1, 0, 77] {
        w.eph.ensure_chunk(k);
        without.eph.ensure_chunk(k);
        let (a, b) = (w.eph.get_chunk(k).unwrap(), without.eph.get_chunk(k).unwrap());
        println!("chunk {k}: {} numbers, {} of them the moons'", a.len(), a.len() - b.len());
        assert!(a.len() > b.len() && a.iter().zip(b).all(|(a, b)| a.to_bits() == b.to_bits()));
    }
}

/// One step of Runge and Kutta's fourth-order method, `h` s (back in time if negative).
fn rk4(w: &mut MissionWorld<'_>, t: f64, y: &mut [f64; 7], h: f64) {
    let mut k = [[0.0; 7]; 4];
    for i in 0..4 {
        let c = [0.0, 0.5 * h, 0.5 * h, h][i];
        let x: [f64; 7] = std::array::from_fn(|j| if i == 0 { y[j] } else { y[j] + c * k[i - 1][j] });
        coast_derivative(&mut w.eph, &mut w.fm, t + c, &x, &mut k[i]);
    }
    for j in 0..7 {
        y[j] += h / 6.0 * (k[0][j] + 2.0 * k[1][j] + 2.0 * k[2][j] + k[3][j]);
    }
}

/// From (t, y) to `end` in steps of at most 4 s, and of 1/40 of the time to `moon` near it. Returns how near the craft came to it.
fn slowly(w: &mut MissionWorld<'_>, moon: usize, mut t: f64, y: &mut [f64; 7], end: f64) -> f64 {
    let mut nearest = f64::INFINITY;
    let mut s = [0.0; 6];
    while t != end {
        Ephemeris::body_state(&mut w.eph, moon, t, &mut s);
        let (d, v) = (off(&y[..3], &s[..3]), off(&y[3..6], &s[3..]));
        let h = (0.025 * d / v).clamp(0.05, 4.0).min((end - t).abs());
        // Nearest on the straight line of this step.
        let rv: f64 = (0..3).map(|j| (y[j] - s[j]) * (y[3 + j] - s[3 + j])).sum();
        let ahead = (if end > t { -rv } else { rv } / (v * v)).clamp(0.0, h);
        let ahead = if end > t { ahead } else { -ahead };
        nearest = nearest.min((d * d + 2.0 * ahead * rv + ahead * ahead * v * v).sqrt());
        rk4(w, t, y, if end > t { h } else { -h });
        t = if h == (end - t).abs() { end } else if end > t { t + h } else { t - h };
    }
    nearest
}

fn spot(w: &MissionWorld<'_>, spheres: &[(String, f64)]) -> EventFinder {
    let mut f = EventFinder::new(&finder_bodies(w.d, &w.eph, SMALL_MOONS_MODEL), None, spheres, true).unwrap();
    f.quick = true;
    f
}

/// The events of a flight, its end and its steps.
fn fly(w: &mut MissionWorld<'_>, y: &[f64; 7], t0: f64, t1: f64, rtol: f64) -> (Vec<TrajectoryEvent>, [f64; 7], u64, bool) {
    let mut f = spot(w, &[("phobos".into(), 100e3), ("deimos".into(), 100e3)]);
    if f.start(&mut NoStep(&mut w.eph), t0, y).is_some() {
        return (f.events, *y, 0, true);
    }
    let mut on_step = |v: &mut StepView<'_, '_, ChebEphemeris>| {
        let (t, t_prev) = (v.t(), v.t_prev());
        f.step(v, t, t_prev).unwrap().is_none()
    };
    let r = propagate(&mut w.eph, &mut w.fm, y, t0, t1, &[], &PropagateOptions { rtol, dry_mass: 0.0 }, Some(&mut on_step)).unwrap();
    (f.events, r.y, r.accepted, r.stopped)
}

/// Passes of both moons at 0.1 to 8 km/s, from inside them to 300 km, begun hours to two days before: each is made backwards from the
/// moon, so that where it goes is known. Those that go below the surface hit it, and the others come out as they should.
#[test]
fn no_flight_leaps_over_a_moon() {
    let mut w = world();
    w.fm.fly_model(SMALL_MOONS_MODEL);
    let mut rnd = Random(11);
    let n = if std::env::var("FAR_EVERY").is_ok() { 3000 } else { 120 };
    let (mut hits, mut passes, mut worst, mut worst_near, mut felt) = (0, 0, 0.0f64, 0.0f64, 0.0f64);
    for i in 0..n {
        let j = i % 2;
        let moon = w.eph.layout.count + j;
        let radius = w.d.bodies[moon].reference_radius;
        let tc = 8.6e8 + 3e8 * rnd.unit();
        let mut s = [0.0; 6];
        Ephemeris::body_state(&mut w.eph, moon, tc, &mut s);
        let u = rnd.unit();
        let v = 100.0 + 7900.0 * u * u * u;
        let along = rnd.direction();
        let out = rnd.across(along);
        // A third of them below the surface, most of the others within some radii.
        let u = rnd.unit() * if i % 3 == 0 { 1.0 } else { rnd.unit() };
        let b = if i % 3 == 0 { radius * 0.95 * u } else { radius * 1.02 + 3e5 * u * u };
        let mut y = [0.0; 7];
        for k in 0..3 {
            y[k] = s[k] + b * out[k];
            y[3 + k] = s[3 + k] + v * along[k];
        }
        y[6] = 1000.0;
        // (Not from inside: there the pull of a point is not what a craft can feel.)
        let mut t = tc;
        if b < radius {
            let back = ((radius * radius - b * b).sqrt() + 50.0) / v;
            t -= back;
            Ephemeris::body_state(&mut w.eph, moon, t, &mut s);
            for k in 0..3 {
                y[k] = s[k] + b * out[k] - v * back * along[k];
                y[3 + k] = s[3 + k] + v * along[k];
            }
        }
        let at = t;
        let (mut from, mut to) = (y, y);
        let t0 = (at - [3e3, 2e4, 1.7e5][(i / 2) % 3] * (0.5 + rnd.unit())).floor();
        let t1 = (at + 2000.0).floor();
        let before = slowly(&mut w, moon, at, &mut from, t0);
        // A flight that came out of Mars is none.
        let (events, _, _, _) = fly(&mut w, &from, t0, at - 1.0, 1e-10);
        if events.iter().any(|e| e.body == "mars" && e.altitude < 130e3) {
            continue;
        }
        // (Both ways: slowly enough, the point it is made from is where it is farthest.)
        let nearest = if b < radius { 0.0 } else { before.min(slowly(&mut w, moon, at, &mut to, t1)) };
        // Found at the loosest tolerance a flight has. How well it is flown is for a tight one to say: in days around Mars 1e-9 comes to 100 m.
        let (events, _, steps, stopped) = fly(&mut w, &from, t0, t1, 1e-9);
        let id = &w.d.bodies[moon].id;
        let hit = events.iter().find(|e| e.kind == EventKind::Impact);
        if b < radius {
            let hit = hit.unwrap_or_else(|| panic!("flight {i}: {v:.0} m/s through {id}, {b:.0} m from its center, {steps} steps"));
            assert!(&hit.body == id && stopped && (hit.t - at).abs() < 2.0 + 1500.0 / v, "flight {i}: {} at {}, not {at}", hit.body, hit.t);
            hits += 1;
            continue;
        }
        // On into Mars, or its atmosphere, after the pass.
        if stopped && events.last().is_some_and(|e| e.body == "mars") {
            continue;
        }
        // Bent into it: as near as that is to call.
        if nearest < radius + 300.0 {
            continue;
        }
        assert!(hit.is_none(), "flight {i}: {id} is hit, {b:.0} m from its center");
        let pass = events.iter().filter(|e| &e.body == id && e.kind == EventKind::Periapsis).min_by(|a, b| a.distance.total_cmp(&b.distance)).unwrap_or_else(|| panic!("flight {i}: no pass of {id}"));
        assert!((pass.distance - nearest).abs() < 500.0, "flight {i}: {:.0} m from {id}, not {nearest:.0}, at 1e-9", pass.distance);
        let (events, end, _, _) = fly(&mut w, &from, t0, t1, 1e-12);
        let pass = events.iter().filter(|e| &e.body == id && e.kind == EventKind::Periapsis).min_by(|a, b| a.distance.total_cmp(&b.distance)).unwrap();
        let near = (pass.distance - nearest).abs();
        let e = off(&end[3..6], &to[3..6]);
        // What its pull does to the flight, about.
        let does = 2.0 * w.d.bodies[moon].gm / (pass.distance * v);
        // Over days around Mars rounding alone comes to 20 m and 5 mm/s, at any tolerance, and as much in model 6, without the moons.
        let (most, fast) = if t1 - t0 < 4e4 { (5.0, 2e-4) } else { (50.0, 1.5e-2) };
        assert!(near < most, "flight {i}: {:.0} m from {id}, not {nearest:.0}", pass.distance);
        assert!(e < fast + 0.01 * does, "flight {i}: {e:.2e} m/s off after a pass at {v:.0} m/s and {:.0} km, which does {does:.2e}", pass.distance / 1e3);
        if pass.distance < 100e3 {
            let names: Vec<_> = events.iter().filter(|e| &e.body == id && e.sphere.is_some()).map(|e| e.kind).collect();
            assert!(names.contains(&EventKind::Enter), "flight {i}: {names:?}");
        }
        (worst, worst_near, felt) = (worst.max(e), worst_near.max(near), felt.max(does));
        passes += 1;
    }
    println!("{hits} hits, all found; {passes} passes, at most {worst_near:.2} m and {worst:.1e} m/s off, their pull up to {felt:.1e} m/s");
    assert!(hits > n / 5 && passes > n / 3);
}

/// Away from Mars a flight of model 7 is one of model 6: the same steps to the same state, and the same events.
#[test]
fn away_from_mars_nothing_changes() {
    let mut w = world();
    let mut rnd = Random(3);
    let mut n = 0;
    for (id, r, days) in [("earth", 7.0e6, 10.0), ("earth", 6.0e7, 40.0), ("moon", 3.0e6, 10.0), ("venus", 7.5e6, 10.0), ("mercury", 3.5e6, 5.0), ("jupiter", 6.0e8, 30.0), ("saturn", 8.0e8, 30.0), ("sun", 1.3e11, 300.0), ("sun", 3.0e11, 300.0)] {
        let body = w.d.bodies.iter().position(|b| b.id == id).unwrap();
        for _ in 0..4 {
            let t0 = (1.2e9 * rnd.unit()).floor();
            let mut s = [0.0; 6];
            Ephemeris::body_state(&mut w.eph, body, t0, &mut s);
            let out = rnd.direction();
            let along = rnd.across(out);
            let v = (w.d.bodies[body].gm / r).sqrt() * (1.0 + 0.3 * rnd.unit());
            let y: [f64; 7] = std::array::from_fn(|i| if i < 3 { s[i] + r * out[i] } else if i < 6 { s[i] + v * along[i - 3] } else { 1000.0 });
            let mut nearest = f64::INFINITY;
            let [a, b] = [6, SMALL_MOONS_MODEL].map(|model| {
                w.fm.fly_model(model);
                let mut f = EventFinder::new(&finder_bodies(w.d, &w.eph, model), None, &[], true).unwrap();
                f.quick = true;
                f.start(&mut NoStep(&mut w.eph), t0, &y);
                let mut on_step = |v: &mut StepView<'_, '_, ChebEphemeris>| {
                    let (t, t_prev) = (v.t(), v.t_prev());
                    let mut m = [0.0; 6];
                    v.body_state(MARS, t, &mut m);
                    nearest = nearest.min(off(&v.y()[..3], &m[..3]));
                    f.step(v, t, t_prev).unwrap().is_none()
                };
                let r = propagate(&mut w.eph, &mut w.fm, &y, t0, t0 + days * DAY, &[], &PropagateOptions { rtol: 1e-10, dry_mass: 0.0 }, Some(&mut on_step)).unwrap();
                (r.y.map(f64::to_bits), r.t.to_bits(), r.accepted, r.rejected, f.events.iter().map(|e| (e.kind, e.body.clone(), e.t.to_bits(), e.distance.to_bits())).collect::<Vec<_>>())
            });
            assert!(nearest > 2.7e8, "{id}: {nearest:.2e} m from Mars");
            assert!(a == b, "{id} at {t0}");
            n += 1;
        }
    }
    println!("{n} flights away from Mars are the same in models 6 and {SMALL_MOONS_MODEL}, bit for bit");
}

/// What the moons cost (COST=1, prints only): steps and time of a flight in models 6 and 7, with the event finder, and their part of a chunk.
#[test]
fn cost() {
    if std::env::var("COST").is_err() {
        return;
    }
    let mut w = world();
    let t0 = 9.0e8;
    for (name, id, r, stretch, days) in [
        ("200 km over Mars", "mars", 3.596e6, 1.0, 30.0), ("near Phobos's orbit", "mars", 9.2e6, 1.0, 30.0), ("between the moons", "mars", 1.6e7, 1.0, 30.0),
        ("an ellipse through both orbits", "mars", 3.8e6, 1.32, 30.0), ("100,000 km from Mars", "mars", 1.0e8, 1.0, 100.0), ("300 km over the Earth", "earth", 6.678e6, 1.0, 30.0), ("100 km over the Moon", "moon", 1.838e6, 1.0, 30.0), ("around the Sun", "sun", 1.3e11, 1.0, 700.0),
    ] {
        let body = w.d.bodies.iter().position(|b| b.id == id).unwrap();
        let mut s = [0.0; 6];
        Ephemeris::body_state(&mut w.eph, body, t0, &mut s);
        w.eph.ensure(t0, t0 + days * DAY);
        let v = (w.d.bodies[body].gm / r).sqrt() * stretch;
        let y = [s[0] + r, s[1], s[2], s[3], s[4] + v * 0.8, s[5] + v * 0.6, 1000.0];
        for rtol in [1e-8, 1e-10] {
            let mut best = [f64::INFINITY; 2];
            let mut steps = [0; 2];
            for _ in 0..5 {
                for (k, model) in [6, SMALL_MOONS_MODEL].into_iter().enumerate() {
                    w.fm.fly_model(model);
                    let mut f = EventFinder::new(&finder_bodies(w.d, &w.eph, model), None, &[], true).unwrap();
                    f.quick = true;
                    f.start(&mut NoStep(&mut w.eph), t0, &y);
                    let mut on_step = |v: &mut StepView<'_, '_, ChebEphemeris>| {
                        let (t, t_prev) = (v.t(), v.t_prev());
                        f.step(v, t, t_prev).unwrap().is_none()
                    };
                    let a = std::time::Instant::now();
                    let r = propagate(&mut w.eph, &mut w.fm, &y, t0, t0 + days * DAY, &[], &PropagateOptions { rtol, dry_mass: 0.0 }, Some(&mut on_step)).unwrap();
                    best[k] = best[k].min(a.elapsed().as_secs_f64());
                    steps[k] = r.accepted + r.rejected;
                }
            }
            println!(
                "{name}, {days} days, rtol {rtol:e}: {} -> {} steps, {:.1} -> {:.1} ms ({:+.0} %), {:.2} -> {:.2} us a step",
                steps[0], steps[1], 1e3 * best[0], 1e3 * best[1], 100.0 * (best[1] / best[0] - 1.0), 1e6 * best[0] / steps[0] as f64, 1e6 * best[1] / steps[1] as f64
            );
        }
    }
    let small = w.eph.small.as_ref().unwrap();
    let mut chunk = vec![0.0; w.eph.layout.chunk_length];
    let a = std::time::Instant::now();
    for k in 0..20 {
        chunk.truncate(w.eph.layout.chunk_length);
        small.append(k as f64 * w.eph.layout.chunk_span, &mut chunk);
    }
    println!("their part of a chunk: {:.2} ms", 50.0 * a.elapsed().as_secs_f64());
}
