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
# Data drift: core/data/mission-data.json (embedded by the crate) must equal a fresh generation
# from the TypeScript mission layer (its physics fields and world.txt are the core's own).
(cd .. && node_modules/.bin/vitest run --config core/ts/vitest.config.ts core/ts/gen-data.vec.ts >/dev/null)
git diff --exit-code -- data
test -z "$(git status --porcelain -- data)" || { git status --porcelain -- data; echo "core/data: untracked generated files"; exit 1; }
sh scripts/check-no-fma.sh
sh scripts/fixtures.sh
cargo test -j 4 --release
sh scripts/build.sh
node scripts/run-wasm.mjs parity
node scripts/run-wasm.mjs parity target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm --simd
# The browser engine's full result (ReplayResult + Evaluation, every sample) against the frozen
# TypeScript results, in V8, for the scalar and SIMD modules (core/ts/engine-full.vec.ts).
if [ "$PART" = all ]; then
  engine_full wasm
  engine_full wasm-simd
fi
# The planner worker on the core (src/app/core-propagate.ts, planner-core.ts) against the frozen TypeScript
# planner on porkchop transfers and campaign corrector runs (core/ts/planner.vec.ts).
(cd .. && CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/planner.vec.ts)
(cd .. && CORE_WASM=core/target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/planner.vec.ts)
# The browser's plan checks (src/mission/plan.ts decodePlan, validatePlanIssues) against the core's (plan.rs), live, on the
# replay corpus, the initial plans and invalid plans for every rule, through parity section 12 (core/ts/plan-validation.vec.ts, #56).
(cd .. && CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/plan-validation.vec.ts)
# The TypeScript copies of the mission rules against the core's verifier (verifier_direct), live (#57): the editor's
# checkPlanConformance (core/ts/conformance-parity.vec.ts) and the server tests' stand-in verifier, check-engine.ts tsInvoke
# (core/ts/stand-in-verifier.vec.ts).
(cd .. && CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/conformance-parity.vec.ts core/ts/stand-in-verifier.vec.ts)
# Leaderboard entries of physics model 3 re-verify to the values they were accepted with (core/ts/model3-entries.vec.ts, #207).
(cd .. && CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/model3-entries.vec.ts)
# The unit tests that fly in the core (src/app/core-test-module.ts): also run by CI's unit job (with the build
# job's module) on x86_64; here on each architecture. The golden ephemeris and propagation digests, the determinism scenario, the check page's frozen
# replays, the campaign missions, the planner, the historical missions' shipped plans and the ascent model (src/app/core-ascent.ts), on the scalar module; the digests also on the SIMD one.
CORE_TESTS="test/ephemeris-golden.test.ts test/determinism.test.ts test/planning-porkchop.test.ts test/planning-flyby.test.ts test/planning-corrector.test.ts src/app/core-engine.test.ts src/app/missions.test.ts src/app/planner.test.ts test/ascent.test.ts test/ascent-validation.test.ts src/app/separations.test.ts src/app/sandbox-spheres.test.ts src/app/node-names.test.ts src/app/ground.test.ts src/app/orbit-parts.test.ts src/app/cut.test.ts test/historical.test.ts test/tracking.test.ts src/app/objective-done.test.ts src/app/live-events.test.ts src/app/core-trap.test.ts src/app/small-moon-tools.test.ts"
(cd .. && CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run $CORE_TESTS)
(cd .. && CORE_WASM=core/target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm node_modules/.bin/vitest run test/ephemeris-golden.test.ts test/determinism.test.ts src/app/core-engine.test.ts)
# The native Lambda verifier (src/bin/lambda.rs, built by `cargo build --release` in build.sh) through its
# Runtime API loop against the frozen TypeScript leaderboard's submit responses, on the campaign references
# and rejections (core/ts/lambda-parity.vec.ts). On the ARM runner this is the Lambda's architecture.
(cd .. && LAMBDA_BIN=core/target/release/lambda node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/lambda-parity.vec.ts)
