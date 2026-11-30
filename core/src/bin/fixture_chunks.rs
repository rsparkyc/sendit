//! Writes the chunk files of the frozen parity fixtures (core/fixtures/frozen/README):
//! each chunk_<k>.bin / chunkA_<k>.bin named on the command line, built by the core from
//! the checkpoint asset (as src/parity2.rs builds them), as little-endian float64s.
//! core/scripts/fixtures.sh then checks every file against the SHA-256 of the
//! TypeScript-built chunk frozen in core/fixtures/frozen/chunks.sha256, so the
//! files the parity suite reads are pinned to the retired TypeScript bit for bit.
//!
//!   fixture_chunks <checkpoint asset> <out dir> chunk_0.bin chunkA_-1.bin ...

use sendit_core::chunk::{bases_for, build_chunk, decode_checkpoint_asset, Checkpoint};
use std::collections::HashMap;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    assert!(args.len() >= 3, "usage: fixture_chunks <checkpoint asset> <out dir> <chunk file>...");
    let asset = std::fs::read(&args[1]).expect("checkpoint asset");
    let out = std::path::PathBuf::from(&args[2]);
    let world = sendit_core::data::world();
    let a = decode_checkpoint_asset(&asset).expect("asset");
    let bases = bases_for(&world.layout);
    let cps: HashMap<i64, Checkpoint> = a.checkpoints.iter().map(|c| (c.boundary, c.clone())).collect();
    for name in &args[3..] {
        let k: i64 = name
            .trim_start_matches("chunkA_")
            .trim_start_matches("chunk_")
            .trim_end_matches(".bin")
            .parse()
            .unwrap_or_else(|_| panic!("not a chunk file name: {name}"));
        // A chunk k >= 0 starts at boundary k, a chunk k < 0 (built backwards) at boundary k + 1.
        let start = if k >= 0 { k } else { k + 1 };
        let (coeffs, _) = build_chunk(&world.layout, &world.gm, &world.nbody, &bases, world.t0, k, &cps[&start]);
        let mut bytes = Vec::with_capacity(coeffs.len() * 8);
        for c in &coeffs {
            bytes.extend_from_slice(&c.to_le_bytes());
        }
        std::fs::write(out.join(name), bytes).expect("write chunk");
    }
}
