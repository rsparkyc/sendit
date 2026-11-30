#!/bin/sh
# The core's full test command: static no-FMA check, native parity suite,
# WebAssembly parity (scalar and SIMD128) against the frozen fixtures (core/fixtures/frozen,
# unpacked by scripts/fixtures.sh).
# From the repository root: sh core/scripts/test.sh [part]
#   all (default)       everything below
#   main                everything except engine-full.vec.ts
#   engine-full-scalar  build, then engine-full.vec.ts on the scalar module only (no vectors needed)
#   engine-full-simd    build, then engine-full.vec.ts on the SIMD module only (no vectors needed)
# CI runs main, engine-full-scalar and engine-full-simd as parallel jobs per architecture (#39).
set -eu
PART="${1:-all}"
case "$PART" in all|main|engine-full-scalar|engine-full-simd) ;; *) echo "unknown part: $PART"; exit 2 ;; esac
cd "$(dirname "$0")/.."
engine_full() {
  (cd .. && CORE_WASM="core/target/$1/wasm32-unknown-unknown/release/sendit_core.wasm" node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/engine-full.vec.ts)
}
if [ "$PART" = engine-full-scalar ] || [ "$PART" = engine-full-simd ]; then
  sh scripts/build.sh
  if [ "$PART" = engine-full-scalar ]; then engine_full wasm; else engine_full wasm-simd; fi
  exit 0
fi
# Data drift: core/data (embedded by the crate) must equal a fresh generation
# from the TypeScript and JSON sources.
(cd .. && node_modules/.bin/vitest run --config core/ts/vitest.config.ts core/ts/gen-data.vec.ts >/dev/null)
git diff --exit-code -- data
test -z "$(git status --porcelain -- data)" || { git status --porcelain -- data; echo "core/data: untracked generated files"; exit 1; }
sh scripts/check-no-fma.sh
sh scripts/fixtures.sh
cargo test -j 4 --release
sh scripts/build.sh
node scripts/run-wasm.mjs parity
node scripts/run-wasm.mjs parity target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm --simd
# The browser engine's full result (ReplayResult + Evaluation as JSON, every sample) against the
# TypeScript app path, in V8, for the scalar and SIMD modules (core/ts/engine-full.vec.ts).
if [ "$PART" = all ]; then
  engine_full wasm
  engine_full wasm-simd
fi
# The planner worker's propagations in the core (src/app/core-propagate.ts) against the TypeScript planner,
# per call and end to end on porkchop transfers and campaign corrector runs (core/ts/planner.vec.ts).
(cd .. && CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/planner.vec.ts)
(cd .. && CORE_WASM=core/target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/planner.vec.ts)
# The chunk pool worker's core chunks (src/app/chunk-core.test.ts): skipped by CI's unit job, which has no module.
(cd .. && CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run src/app/chunk-core.test.ts)
# The native Lambda verifier (src/bin/lambda.rs, built by `cargo build --release` in build.sh) through its
# Runtime API loop against the TypeScript leaderboard's submit route, on the campaign references and
# rejections (core/ts/lambda-parity.vec.ts). On the ARM runner this is the Lambda's architecture.
(cd .. && LAMBDA_BIN=core/target/release/lambda node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/lambda-parity.vec.ts)
