#!/bin/sh
# Unpacks the frozen parity fixtures into core/fixtures/generated/ (gitignored), where the
# parity suite (tests/parity.rs, scripts/run-wasm.mjs) reads them. They were written by the
# retired TypeScript physics and are checked in (core/fixtures/frozen/):
#   *.txt.xz       every text vector, complete, xz-compressed;
#   chunks.sha256  SHA-256 of each TypeScript-built chunk file. The chunk files (1.6 MB each)
#                  are rebuilt here by the core from the checkpoint asset (src/bin/fixture_chunks.rs)
#                  and must match those digests byte for byte.
# From the repository root: sh core/scripts/fixtures.sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p fixtures/generated
for f in fixtures/frozen/*.txt.xz; do
  xz -dc "$f" > "fixtures/generated/$(basename "$f" .xz)"
done
# The missions and launch sites the vectors were recorded with (missions change versions, a site may go; the vectors test the engine).
cp fixtures/frozen/objectives-mission-data.json fixtures/generated/
cargo run -q -j 4 --release --bin fixture_chunks -- ../src/data/checkpoints-1950-2100.bin fixtures/generated $(awk '{print $2}' fixtures/frozen/chunks.sha256)
(cd fixtures/generated && shasum -a 256 -c ../frozen/chunks.sha256 >/dev/null) || { echo "core/fixtures: a chunk built by the core differs from the frozen TypeScript chunk"; exit 1; }
echo "core/fixtures/generated: $(ls fixtures/frozen/*.txt.xz | wc -l | tr -d ' ') frozen vector files, $(wc -l < fixtures/frozen/chunks.sha256 | tr -d ' ') chunks checked against their frozen digests"
