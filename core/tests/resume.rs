//! The drag preview's resume (mission/engine.rs Preview, spacecraft.rs Propagation): a propagation advanced in
//! slices takes exactly the steps of one run to the end, and a preview resumed from a replay's snapshot at a
//! burn's start produces, bit for bit, the samples the full replay produces after that point, also for an
//! edited burn (the edit the maneuver gizmo makes). Plans: the replay corpus (core/fixtures/generated/replay.txt,
//! written by `sh scripts/fixtures.sh`).

use sendit_core::mission::engine::{replay_with_snapshots, Preview, Rough, Snapshot, STRIDE};
use sendit_core::mission::mdata::MissionData;
use sendit_core::mission::plan::{decode_plan, Frame, Plan, Start};
use sendit_core::mission::replay::{MissionWorld, ReplayOptions};
use std::path::PathBuf;

fn dir() -> PathBuf {
    std::env::var_os("SENDIT_FIXTURES").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/generated"))
}

fn plans(d: &MissionData) -> Vec<(String, Plan)> {
    let text = std::fs::read_to_string(dir().join("replay.txt")).expect("run `sh scripts/fixtures.sh` in core/ first");
    let mut out = Vec::new();
    for name in ["model2-nospheres", "staged", "lunar-free-return/cape-canaveral", "venus-flyby/cape-canaveral", "geo-from-leo/cape-canaveral", "plane-change/cape-canaveral"] {
        let line = text.lines().find(|l| l.starts_with(&format!("replay {name} "))).unwrap_or_else(|| panic!("no replay {name}"));
        let p = decode_plan(line.split(' ').nth(2).unwrap(), d).unwrap();
        // The corpus was recorded by the model-2 build; fly it as a model-3 plan (every burn with an execution error), and as
        // one of model 6, whose far bodies pull together near a planet.
        for model in [sendit_core::mission::dispersion::DISPERSION_MODEL, sendit_core::spacecraft::FINE_FIELD_MODEL] {
            out.push((format!("{name}, model {model}"), Plan { model, ..p.clone() }));
        }
    }
    // Physics model 6 in fields only it has: two days low over Europa (galilean.rs), Venus, Mars and Mercury (fine_field.rs), and two burns.
    let line = text.lines().find(|l| l.starts_with("replay state-leo ")).expect("no replay state-leo");
    for (body, r, v) in [("europa", 1.75e6, [900.0, 1000.0]), ("venus", 6.3518e6, [4000.0, 5928.0]), ("mars", 3.596e6, [1700.0, 3003.0]), ("mercury", 2.64e6, [1300.0, 2580.0])] {
        let mut p = decode_plan(line.split(' ').nth(2).unwrap(), d).unwrap();
        p.model = sendit_core::spacecraft::FINE_FIELD_MODEL;
        p.start = Start::State { center: body.into(), state: [r, 0.0, 0.0, 0.0, v[0], v[1]] };
        p.duration = 2.0 * 86400.0;
        for (b, start) in p.burns.iter_mut().zip([40e3, 90e3]) {
            b.start = start;
            b.duration = 60.0;
            b.frame = Frame::Orbital(body.into());
        }
        out.push((format!("low over {body}, model 6"), p));
    }
    // Model 7, among Mars's moons: nearly in Phobos's orbit, where the steps are held short on the way past it (spacecraft.rs small_step).
    let mut p = decode_plan(line.split(' ').nth(2).unwrap(), d).unwrap();
    p.model = sendit_core::small_moons::SMALL_MOONS_MODEL;
    p.start = Start::State { center: "mars".into(), state: [9.4e6, 0.0, 0.0, 0.0, 1650.0, 1400.0] };
    p.duration = 2.0 * 86400.0;
    for (b, start) in p.burns.iter_mut().zip([40e3, 90e3]) {
        b.start = start;
        b.duration = 60.0;
        b.frame = Frame::Orbital("phobos".into());
    }
    out.push(("among Mars's moons, model 7".into(), p));
    out
}

fn bits(v: &[f64]) -> Vec<u64> {
    v.iter().map(|x| x.to_bits()).collect()
}

/// The preview from `snap` to its end, `slice` steps per advance (u64::MAX: one call).
fn preview(plan: &Plan, world: &mut MissionWorld<'_>, snap: &Snapshot, slice: u64) -> (Vec<f64>, f64) {
    let mut p = Preview::start(plan, world, snap, 12).unwrap();
    let mut out = Vec::new();
    let mut calls = 0;
    while !p.advance(world, slice, &mut out).unwrap() {
        calls += 1;
        assert!(calls < 1_000_000);
    }
    (out, p.t())
}

/// The full replay's samples strictly after t0 and strictly before t1.
fn between(samples: &[f64], t0: f64, t1: f64) -> Vec<f64> {
    samples.chunks(STRIDE).filter(|s| s[0] > t0 && s[0] < t1).flatten().copied().collect()
}

#[test]
fn sliced_preview_matches_one_shot_and_the_full_replay() {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let asset = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/data/checkpoints-1950-2100.bin")).unwrap();
    let w = sendit_core::data::world();
    let (eph, fm) = sendit_core::data::ephemeris(&w, Some(&asset), Some(&d.checkpoint_version)).unwrap();
    let mut world = MissionWorld { eph, fm, d };
    let o = ReplayOptions::default();
    let mut checked = 0;
    for (name, plan) in plans(d) {
        let starts: Vec<f64> = plan.burns.iter().map(|b| plan.epoch + b.start).collect();
        let until = starts.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let (r0, s0, snaps) = replay_with_snapshots(&plan, &mut world, &o, 12, until);
        // Snapshots change nothing: the replay with them is the replay without.
        let (r1, s1, none) = replay_with_snapshots(&plan, &mut world, &o, 12, f64::NEG_INFINITY);
        assert!(none.is_empty());
        assert_eq!(r0.digest, r1.digest, "{name}: digest");
        assert_eq!(bits(&s0), bits(&s1), "{name}: samples");
        for (k, &start) in starts.iter().enumerate() {
            // The gizmo's edit: the node keeps its time (the burn's middle), the burn grows 10% and turns, so it starts earlier.
            let mut edited = plan.clone();
            let grow = edited.burns[k].duration * 0.1;
            edited.burns[k].duration += grow;
            edited.burns[k].start -= grow / 2.0;
            edited.burns[k].direction[1] += 0.05;
            let limit = (edited.epoch + edited.burns[k].start).min(start);
            // The latest snapshot before both starts, and one well before (resuming earlier flies more, the same way).
            let cands: Vec<&Snapshot> = snaps.iter().filter(|s| s.t < limit).collect();
            let picks: Vec<&Snapshot> = match cands.len() {
                0 => continue,
                n => vec![cands[n - 1], cands[n / 2]],
            };
            for snap in picks {
                if plan.separations.iter().flatten().any(|x| plan.epoch + x == snap.t) {
                    continue;
                }
                // Slices of 1 and 7 steps against one call: the same samples, bit for bit.
                let (one, end) = preview(&plan, &mut world, snap, u64::MAX);
                for slice in [1u64, 7] {
                    let (sl, end2) = preview(&plan, &mut world, snap, slice);
                    assert_eq!(end.to_bits(), end2.to_bits(), "{name} burn {k}: end, slices of {slice}");
                    assert_eq!(bits(&sl), bits(&one), "{name} burn {k}: samples, slices of {slice}");
                }
                // The preview is the full replay after the snapshot (up to an event that ended the replay).
                let stop = end.min(r0.final_t);
                let full = between(&s0, snap.t, stop);
                assert!(!full.is_empty(), "{name} burn {k}: samples to compare");
                assert_eq!(bits(&between(&one, snap.t, stop)), bits(&full), "{name} burn {k}: preview = full replay after the snapshot");

                // The edited plan resumed from the base plan's snapshot = the edited plan's full replay.
                let (re, se, _) = replay_with_snapshots(&edited, &mut world, &o, 12, f64::NEG_INFINITY);
                if re.outcome == "invalid-plan" {
                    continue;
                }
                let (pe, end_e) = preview(&edited, &mut world, snap, 5);
                let stop = end_e.min(re.final_t);
                let full = between(&se, snap.t, stop);
                assert!(!full.is_empty(), "{name} burn {k}: edited samples to compare");
                assert_eq!(bits(&between(&pe, snap.t, stop)), bits(&full), "{name} burn {k}: edited preview = edited full replay");
                checked += 1;
            }
        }
    }
    println!("{checked} snapshots checked against the edited full replay");
    assert!(checked >= 8, "only {checked} snapshots checked");
}

/// A coarser preview (engine.rs Rough) leaves nothing behind that a scored replay could use, and finds nothing: low over the Moon,
/// where the fit of the far bodies (spacecraft.rs FarPull) holds the Earth's terms above J2, an engine that has flown the one
/// gives the other's bits as a new engine does. Three hours, so that the fits of one flight are still there in the next.
#[test]
fn a_coarser_preview_and_the_replay_after_it_do_not_touch_each_other() {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let asset = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/data/checkpoints-1950-2100.bin")).unwrap();
    let w = sendit_core::data::world();
    let engine = || {
        let (eph, fm) = sendit_core::data::ephemeris(&w, Some(&asset), Some(&d.checkpoint_version)).unwrap();
        MissionWorld { eph, fm, d }
    };
    let o = ReplayOptions::default();
    let text = std::fs::read_to_string(dir().join("replay.txt")).expect("run `sh scripts/fixtures.sh` in core/ first");
    let line = text.lines().find(|l| l.starts_with("replay state-leo ")).expect("no replay state-leo");
    let mut plan = decode_plan(line.split(' ').nth(2).unwrap(), d).unwrap();
    plan.model = sendit_core::spacecraft::FINE_FIELD_MODEL;
    plan.start = Start::State { center: "moon".into(), state: [1.838e6, 0.0, 0.0, 0.0, 800.0, 1425.0] };
    plan.duration = 3.0 * 3600.0;
    plan.burns.truncate(1);
    plan.burns[0].start = 1800.0;
    plan.burns[0].duration = 5.0;
    plan.burns[0].frame = Frame::Orbital("moon".into());
    let replay = |world: &mut MissionWorld<'_>| replay_with_snapshots(&plan, world, &o, 12, plan.epoch + 1800.0);
    let (want, samples, snaps) = replay(&mut engine());
    assert_eq!(want.final_t, plan.epoch + plan.duration, "{}", want.outcome);
    let coarse = |world: &mut MissionWorld<'_>, degree: usize| {
        let mut p = Preview::start_rough(&plan, world, &snaps[0], 12, sendit_core::mission::dispersion::Dispersion::Actual, Some(Rough { degree, rtol: 0.0 })).unwrap();
        let mut out = Vec::new();
        while !p.advance(world, 7, &mut out).unwrap() {}
        out
    };
    for degree in [2, 3, 20] {
        let mut world = engine();
        let alone = coarse(&mut world, degree);
        let (r, s, _) = replay(&mut world);
        assert!(bits(&s) == bits(&samples), "the replay after a preview to degree {degree}");
        assert_eq!(r.digest, want.digest, "the digest after a preview to degree {degree}");
        assert!(bits(&coarse(&mut world, degree)) == bits(&alone), "a preview to degree {degree} after the replay");
        assert!(bits(&between(&samples, snaps[0].t, want.final_t)) != bits(&between(&alone, snaps[0].t, want.final_t)), "degree {degree} is coarser");
    }
}

/// While a handle is dragged two previews are flown in turns (wasm.rs engine_preview_swap): each is what it is alone.
#[test]
fn two_previews_in_turns_are_each_as_alone() {
    let d: &'static MissionData = Box::leak(Box::new(MissionData::parse(sendit_core::data::MISSION_JSON)));
    let asset = std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/data/checkpoints-1950-2100.bin")).unwrap();
    let w = sendit_core::data::world();
    let (eph, fm) = sendit_core::data::ephemeris(&w, Some(&asset), Some(&d.checkpoint_version)).unwrap();
    let mut world = MissionWorld { eph, fm, d };
    let text = std::fs::read_to_string(dir().join("replay.txt")).expect("run `sh scripts/fixtures.sh` in core/ first");
    let line = text.lines().find(|l| l.starts_with("replay state-leo ")).expect("no replay state-leo");
    let mut plan = decode_plan(line.split(' ').nth(2).unwrap(), d).unwrap();
    plan.model = sendit_core::spacecraft::FINE_FIELD_MODEL;
    plan.burns.truncate(1);
    let (_, _, snaps) = replay_with_snapshots(&plan, &mut world, &ReplayOptions::default(), 12, plan.epoch + plan.burns[0].start);
    let mut other = plan.clone();
    other.burns[0].duration *= 1.1;
    let snap = snaps.last().expect("a snapshot before the burn");
    let alone = [preview(&plan, &mut world, snap, 7).0, preview(&other, &mut world, snap, 7).0];
    assert!(bits(&alone[0]) != bits(&alone[1]));
    let mut both = [Preview::start(&plan, &mut world, snap, 12).unwrap(), Preview::start(&other, &mut world, snap, 12).unwrap()];
    let (mut out, mut done) = ([Vec::new(), Vec::new()], [false, false]);
    while !(done[0] && done[1]) {
        for (k, steps) in [(0, 7), (1, 3)] {
            if !done[k] {
                done[k] = both[k].advance(&mut world, steps, &mut out[k]).unwrap();
            }
        }
    }
    for k in 0..2 {
        assert!(bits(&out[k]) == bits(&alone[k]), "preview {k}");
    }
}
