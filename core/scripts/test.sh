#!/bin/sh
# The core's full test command: static no-FMA check, native parity suite,
# WebAssembly parity (scalar and SIMD128) against the frozen fixtures (core/fixtures/frozen,
# unpacked by scripts/fixtures.sh).
# From the repository root: sh core/scripts/test.sh [part]
#   all (default)       everything below
#   native              data drift, no-FMA check, the crate's own tests (cargo test, parity suite included)
#   wasm                WebAssembly parity, and the end-to-end checks and unit tests that fly in the built core
#                       (the native Lambda verifier among them), except engine-full.vec.ts
#   engine-full-scalar  build, then engine-full.vec.ts on the scalar module only (no vectors needed)
#   engine-full-simd    build, then engine-full.vec.ts on the SIMD module only (no vectors needed)
# CI runs the four parts as parallel jobs per architecture (#39, #408). A check that takes minutes on one core runs beside
# another one where it can (`together`).
set -eu
PART="${1:-all}"
case "$PART" in all|native|wasm|engine-full-scalar|engine-full-simd) ;; *) echo "unknown part: $PART"; exit 2 ;; esac
cd "$(dirname "$0")/.."
SCALAR=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm
SIMD=core/target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm
# together <command>...: runs them at once, prints the output of one after the other, and fails when any failed.
together() {
  out="$(mktemp -d)"
  pids=""
  for c in "$@"; do
    sh -euc "$c" >"$out/$(echo "$pids" | wc -w | tr -d ' ')" 2>&1 &
    pids="$pids $!"
  done
  n=0
  failed=0
  for p in $pids; do
    code=0
    wait "$p" || code=$?
    cat "$out/$n"
    n=$((n + 1))
    [ "$code" = 0 ] || { failed=1; echo "FAIL (exit $code), command $n of $#"; }
  done
  rm -rf "$out"
  return "$failed"
}
engine_full() {
  (cd .. && CORE_WASM="$1" node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/engine-full.vec.ts)
}
case "$PART" in
  engine-full-scalar) sh scripts/build.sh wasm; engine_full "$SCALAR"; exit 0 ;;
  engine-full-simd) sh scripts/build.sh wasm-simd; engine_full "$SIMD"; exit 0 ;;
esac

if [ "$PART" != wasm ]; then
  # Data drift: core/data/mission-data.json (embedded by the crate) must equal a fresh generation
  # from the TypeScript mission layer (its physics fields and world.txt are the core's own).
  (cd .. && node_modules/.bin/vitest run --config core/ts/vitest.config.ts core/ts/gen-data.vec.ts >/dev/null)
  git diff --exit-code -- data
  test -z "$(git status --porcelain -- data)" || { git status --porcelain -- data; echo "core/data: untracked generated files"; exit 1; }
  sh scripts/check-no-fma.sh
  sh scripts/fixtures.sh
  cargo test -j 4 --release
fi
[ "$PART" != native ] || exit 0

[ "$PART" = all ] || sh scripts/fixtures.sh
sh scripts/build.sh
together "node scripts/run-wasm.mjs parity" "node scripts/run-wasm.mjs parity ../$SIMD --simd"
# The browser engine's full result (ReplayResult + Evaluation, every sample) against the frozen
# TypeScript results, in V8, for the scalar and SIMD modules (core/ts/engine-full.vec.ts).
if [ "$PART" = all ]; then
  engine_full "$SCALAR"
  engine_full "$SIMD"
fi
# The planner worker on the core (src/app/core-propagate.ts, planner-core.ts) against the frozen TypeScript
# planner on porkchop transfers and campaign corrector runs (core/ts/planner.vec.ts).
PLANNER="node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/planner.vec.ts"
together "cd .. && CORE_WASM=$SCALAR $PLANNER" "cd .. && CORE_WASM=$SIMD $PLANNER"
# The browser's plan checks (src/mission/plan.ts decodePlan, validatePlanIssues) against the core's (plan.rs), live, on the
# replay corpus, the initial plans and invalid plans for every rule, through parity section 12 (core/ts/plan-validation.vec.ts, #56).
(cd .. && CORE_WASM=$SCALAR node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/plan-validation.vec.ts)
# The TypeScript copies of the mission rules against the core's verifier (verifier_direct), live (#57): the editor's
# checkPlanConformance (core/ts/conformance-parity.vec.ts) and the server tests' stand-in verifier, check-engine.ts tsInvoke
# (core/ts/stand-in-verifier.vec.ts).
(cd .. && CORE_WASM=$SCALAR node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/conformance-parity.vec.ts core/ts/stand-in-verifier.vec.ts)
# Leaderboard entries of physics model 3 re-verify to the values they were accepted with (core/ts/model3-entries.vec.ts, #207).
(cd .. && CORE_WASM=$SCALAR node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/model3-entries.vec.ts)
# The unit tests that fly in the core (src/app/core-test-module.ts): also run by CI's unit job (with the build
# job's module) on x86_64; here on each architecture. The golden ephemeris and propagation digests, the determinism scenario, the check page's frozen
# replays, the campaign missions, the planner, the historical missions' shipped plans and the ascent model (src/app/core-ascent.ts), on the scalar module; the digests also on the SIMD one.
CORE_TESTS="test/ephemeris-golden.test.ts test/determinism.test.ts test/planning-porkchop.test.ts test/planning-flyby.test.ts test/planning-corrector.test.ts src/app/core-engine.test.ts src/app/missions.test.ts src/app/planner.test.ts test/ascent.test.ts test/ascent-validation.test.ts src/app/separations.test.ts src/app/sandbox-spheres.test.ts src/app/node-names.test.ts src/app/ground.test.ts src/app/orbit-parts.test.ts src/app/cut.test.ts test/historical.test.ts test/tracking.test.ts src/app/objective-done.test.ts src/app/live-events.test.ts src/app/core-trap.test.ts src/app/small-moon-tools.test.ts"
(cd .. && CORE_WASM=$SCALAR node_modules/.bin/vitest run $CORE_TESTS)
(cd .. && CORE_WASM=$SIMD node_modules/.bin/vitest run test/ephemeris-golden.test.ts test/determinism.test.ts src/app/core-engine.test.ts)
# The native Lambda verifier (src/bin/lambda.rs, built by `cargo build --release` in build.sh) through its
# Runtime API loop against the frozen TypeScript leaderboard's submit responses, on the campaign references
# and rejections (core/ts/lambda-parity.vec.ts). On the ARM runner this is the Lambda's architecture.
(cd .. && LAMBDA_BIN=core/target/release/lambda node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false core/ts/lambda-parity.vec.ts)
