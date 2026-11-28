#!/bin/sh
# The core's full test command: static no-FMA check, native parity suite,
# WebAssembly parity (scalar and SIMD128). Needs `pnpm core:vectors` first.
# From the repository root: sh core/scripts/test.sh
set -eu
cd "$(dirname "$0")/.."
# Data drift: core/data (embedded by the crate) must equal a fresh generation
# from the TypeScript and JSON sources.
(cd .. && node_modules/.bin/vitest run --config core/ts/vitest.config.ts core/ts/gen-data.vec.ts >/dev/null)
git diff --exit-code -- data
test -z "$(git status --porcelain -- data)" || { git status --porcelain -- data; echo "core/data: untracked generated files"; exit 1; }
sh scripts/check-no-fma.sh
cargo test -j 4 --release
sh scripts/build.sh
node scripts/run-wasm.mjs parity
node scripts/run-wasm.mjs parity target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm --simd
# The browser engine's full result (ReplayResult + Evaluation as JSON, every sample) against the
# TypeScript app path, in V8, for the scalar and SIMD modules (core/ts/engine-full.vec.ts).
(cd .. && CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/engine-full.vec.ts)
(cd .. && CORE_WASM=core/target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/engine-full.vec.ts)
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
