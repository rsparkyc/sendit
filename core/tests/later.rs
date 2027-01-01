//! The checkpoints from 2100 to 2500 (src/data/checkpoints-2100-2500.bin, made by src/bin/gen_checkpoints.rs): they go on from
//! the earlier ones bit for bit, and how far the planets and moons built from them are from JPL's.

use sendit_core::chunk::{decode_checkpoint_asset, encode_checkpoint_asset, far_checkpoint, Checkpoint, CheckpointAsset};
use sendit_core::spacecraft::Ephemeris;
use std::path::PathBuf;

fn read(name: &str) -> Vec<u8> {
    std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(name)).unwrap()
}
fn asset(name: &str) -> CheckpointAsset {
    decode_checkpoint_asset(&read(name)).unwrap()
}
const EARLIER: &str = "src/data/checkpoints-1950-2100.bin";
const LATER: &str = "src/data/checkpoints-2100-2500.bin";

fn same(a: &Checkpoint, b: &Checkpoint) -> bool {
    a.boundary == b.boundary && a.data.len() == b.data.len() && a.data.iter().zip(&b.data).all(|(a, b)| a.to_bits() == b.to_bits())
}

/// The later file begins with the last checkpoint of the earlier one, and each checkpoint is the integrator's from the one before.
/// LATER_EVERY=1 runs every chunk of both files, which proves them whole (3 minutes on 4 cores); without it a few of each.
#[test]
fn each_checkpoint_follows_from_the_one_before() {
    let w = sendit_core::data::world();
    let (a, b) = (asset(EARLIER), asset(LATER));
    assert!(same(a.checkpoints.last().unwrap(), &b.checkpoints[0]));
    assert_eq!((&a.version, &a.bodies, a.h, a.chunk_steps, a.t0), (&b.version, &b.bodies, b.h, b.chunk_steps, b.t0));
    let every = std::env::var("LATER_EVERY").is_ok();
    let n = b.checkpoints.len() - 1;
    // (Chunks before J2000 are integrated backward: from the checkpoint after to the one before.)
    let mut links: Vec<(i64, &Checkpoint, &Checkpoint)> = Vec::new();
    for (asset, few) in [(&a, vec![0, 143, 428]), (&b, vec![0, 1, n / 3, n / 2, n - 1])] {
        for i in if every { (0..asset.checkpoints.len() - 1).collect() } else { few } {
            let (x, y) = (&asset.checkpoints[i], &asset.checkpoints[i + 1]);
            links.push(if x.boundary >= 0 { (x.boundary, x, y) } else { (x.boundary, y, x) });
        }
    }
    std::thread::scope(|s| {
        for part in links.chunks(links.len().div_ceil(4)) {
            let w = &w;
            s.spawn(move || {
                for (k, start, end) in part {
                    assert!(same(&far_checkpoint(&w.layout, &w.gm, &w.nbody, w.t0, *k, start), end), "chunk {k}");
                }
            });
        }
    });
    println!("{} chunks end where the next begins", links.len());
}

/// What writes the files writes what is read from them, byte for byte.
#[test]
fn the_files_are_written_as_they_are_read() {
    let w = sendit_core::data::world();
    for name in [EARLIER, LATER] {
        let a = asset(name);
        assert!(encode_checkpoint_asset(&a.version, &a.bodies, &w.layout, a.t0, &a.checkpoints.iter().collect::<Vec<_>>()) == read(name), "{name}");
    }
}

/// Against JPL (scripts/fetch-horizons-later.py): the planets' systems from the Sun, and the moons from their planets, the worst of
/// four instants of each year. Run with --nocapture for the table in docs/long-missions.md.
#[test]
fn against_jpl() {
    let w = sendit_core::data::world();
    let (mut eph, _) = sendit_core::data::ephemeris(&w, Some(&read(EARLIER)), None).unwrap();
    sendit_core::data::add_checkpoints(eph.builder.as_mut().unwrap(), &w.body_ids, &read(LATER), None).unwrap();
    let all = sendit_core::json::parse(&String::from_utf8(read("test/fixtures/horizons-later.json")).unwrap()).unwrap();
    let mut pos = vec![0.0; 3 * eph.bodies()];
    for b in all.arr("bodies") {
        let id = b.str_of("id");
        // (Phobos and Deimos come after the massive bodies.)
        let small = eph.small.as_ref().unwrap().paths.iter().position(|p| p.id == id);
        let i = small.map_or_else(|| w.body(id), |j| w.gm.len() + j);
        let planet = b.str_of("center") == "10";
        let center = if planet { 0 } else if small.is_some() { w.body("mars") } else { eph.layout.center[i] as usize };
        let mut years: Vec<(f64, f64, f64)> = vec![];
        for s in b.arr("states") {
            let s = s.nums();
            eph.ensure(s[1], s[1]);
            let mut state = [0.0; 6];
            for m in 0..eph.bodies() {
                Ephemeris::body_state(&mut eph, m, s[1], &mut state);
                pos[3 * m..3 * m + 3].copy_from_slice(&state[..3]);
            }
            // A planet with moons: the center of mass of them all, as JPL's.
            let system: Vec<usize> = (0..eph.bodies()).filter(|&m| m == i || planet && m < w.gm.len() && eph.layout.center[m] == i as i32).collect();
            let gm_of = |m: usize| if system.len() == 1 { 1.0 } else { w.gm[m] };
            let gm: f64 = system.iter().map(|&m| gm_of(m)).sum();
            let (mut e, mut r) = (0.0, 0.0);
            for c in 0..3 {
                let at = system.iter().map(|&m| gm_of(m) * pos[3 * m + c]).sum::<f64>() / gm - pos[3 * center + c];
                let d = at - s[2 + c];
                (e, r) = (e + d * d, r + s[2 + c] * s[2 + c]);
            }
            let (e, deg) = (e.sqrt(), (e / r).sqrt().to_degrees());
            match years.last_mut() {
                Some(y) if y.0 == s[0] => *y = (y.0, y.1.max(e), y.2.max(deg)),
                _ => years.push((s[0], e, deg)),
            }
        }
        println!("| {id} | {} |", years.iter().map(|(_, e, deg)| format!("{:.0} km ({deg:.4}°)", e / 1e3)).collect::<Vec<_>>().join(" | "));
        // What docs/long-missions.md says of them, for all of these years.
        let (most_km, most_deg) = match id {
            "mercury" | "venus" | "earth" | "mars" | "jupiter" | "saturn" => (250.0, 0.001),
            "uranus" => (1200.0, 0.001),
            "neptune" | "pluto" => (7500.0, 0.001),
            "moon" => (2700.0, 0.5),
            _ => (70_000.0, 9.0),
        };
        assert!(years.iter().all(|y| y.1 < 1e3 * most_km && y.2 < most_deg), "{id}: {years:?}");
    }
}

/// The bound that the search for passes and shadows puts on the acceleration of Phobos and Deimos still holds in 2500 (their paths have
/// terms that grow with time): against second differences along the path.
#[test]
fn small_moons_stay_below_their_bound() {
    let w = sendit_core::data::world();
    let (mut eph, _) = sendit_core::data::ephemeris(&w, Some(&read(EARLIER)), None).unwrap();
    sendit_core::data::add_checkpoints(eph.builder.as_mut().unwrap(), &w.body_ids, &read(LATER), None).unwrap();
    let (mars, n) = (w.body("mars"), w.gm.len());
    for j in 0..eph.small.as_ref().unwrap().paths.len() {
        let (id, bound) = { let p = &eph.small.as_ref().unwrap().paths[j]; (p.id.clone(), p.accel_bound()) };
        let mut worst = 0.0f64;
        for k in [0, 285, 540, 1000, 1424i64] {
            for i in 0..2000 {
                let t = (k as f64 + (i as f64 + 0.3) / 2000.0) * w.layout.chunk_span;
                let (mut v, mut m) = ([[0.0; 3]; 2], [0.0; 6]);
                for (v, dt) in v.iter_mut().zip([-5.0, 5.0]) {
                    let mut s = [0.0; 6];
                    Ephemeris::body_state(&mut eph, n + j, t + dt, &mut s);
                    Ephemeris::body_state(&mut eph, mars, t + dt, &mut m);
                    *v = std::array::from_fn(|c| s[3 + c] - m[3 + c]);
                }
                worst = worst.max((0..3).map(|c| (v[1][c] - v[0][c]) / 10.0).map(|a| a * a).sum::<f64>().sqrt());
            }
        }
        println!("{id}: {worst:.4} of at most {bound:.4} m/s^2");
        assert!(worst < bound && worst > 0.5 * bound, "{id}: {worst} against {bound}");
    }
}
