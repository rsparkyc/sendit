#!/bin/sh
# Makes the checkpoint assets with the core (core/src/bin/gen_checkpoints.rs): the integrator's state at every chunk boundary,
# from which the page and the verifier build any chunk of planet positions.
#   sh core/scripts/gen-checkpoints.sh          1950 to 2100 again, which must come out byte for byte as it is checked in
#                                               (1 minute), then src/data/checkpoints-2100-2500.bin, going on from it (3 minutes)
# The first file is never written: the frozen references and the leaderboard's verifier rest on it. Should it differ, the core
# no longer integrates as it did, which is a physics release (README).
set -eu
cd "$(dirname "$0")/.."
DATA=../src/data
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
cargo build -j "${CARGO_BUILD_JOBS:-4}" --release --bin gen_checkpoints
# Boundaries of 128 days from J2000: src/physics/checkpoint-asset.ts assetBoundaries, laterBoundaries.
target/release/gen_checkpoints -143 286 "$OUT/earlier.bin"
cmp "$OUT/earlier.bin" "$DATA/checkpoints-1950-2100.bin"
echo "1950 to 2100: as checked in"
target/release/gen_checkpoints 286 1427 "$OUT/later.bin" "$DATA/checkpoints-1950-2100.bin"
mv "$OUT/later.bin" "$DATA/checkpoints-2100-2500.bin"
