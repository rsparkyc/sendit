//! Writes a checkpoint asset (src/data/checkpoints-*.bin; the format is in src/chunk.rs, decode_checkpoint_asset): the
//! integrator's state at every chunk boundary from <first> to <last>.
//!
//!   gen_checkpoints <first> <last> <out> [<from>]
//!
//! It starts at J2000, or with <from>, another asset, at the checkpoint of it nearest to what is asked for: a run from a
//! checkpoint is bit for bit the one run from J2000 (chunk.rs). So the later asset goes on from the last checkpoint of the
//! earlier one. core/scripts/gen-checkpoints.sh makes both, and checks that the earlier one comes out as it is checked in.

use sendit_core::chunk::{decode_checkpoint_asset, encode_checkpoint_asset, far_checkpoint, initial_checkpoint, Checkpoint};
use std::collections::BTreeMap;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    assert!(args.len() == 4 || args.len() == 5, "usage: gen_checkpoints <first boundary> <last boundary> <out> [<asset to start from>]");
    let (first, last): (i64, i64) = (args[1].parse().expect("first boundary"), args[2].parse().expect("last boundary"));
    assert!(first <= last, "no boundaries from {first} to {last}");
    let world = sendit_core::data::world();
    let version = &sendit_core::mission::mdata::MissionData::parse(sendit_core::data::MISSION_JSON).checkpoint_version;
    let mut known: BTreeMap<i64, Checkpoint> = BTreeMap::from([(0, initial_checkpoint(&world.initial))]);
    if let Some(p) = args.get(4) {
        let a = decode_checkpoint_asset(&std::fs::read(p).expect("asset to start from")).expect("asset to start from");
        assert!(&a.version == version && a.bodies == world.body_ids, "{p} is another ephemeris's");
        known.extend(a.checkpoints.into_iter().map(|c| (c.boundary, c)));
    }
    let mut run = |to: i64| {
        let dir = if to >= 0 { 1 } else { -1 };
        let mut at = to;
        while !known.contains_key(&at) {
            at -= dir;
        }
        while at != to {
            let next = far_checkpoint(&world.layout, &world.gm, &world.nbody, world.t0, if dir > 0 { at } else { at - 1 }, &known[&at]);
            at += dir;
            assert_eq!(next.boundary, at);
            known.insert(at, next);
            if at % 100 == 0 {
                eprintln!("boundary {at}");
            }
        }
    };
    // Outward from J2000 on each side of it, so that everything between is known.
    if first < 0 {
        run(first);
    }
    if last > 0 {
        run(last);
    }
    let cps: Vec<&Checkpoint> = (first..=last).map(|b| known.get(&b).unwrap_or_else(|| panic!("no checkpoint at boundary {b}"))).collect();
    let bytes = encode_checkpoint_asset(version, &world.body_ids, &world.layout, world.t0, &cps);
    std::fs::write(&args[3], &bytes).expect("write");
    println!("{}: boundaries {first} to {last}, {} checkpoints, {} bytes", args[3], cps.len(), bytes.len());
}
