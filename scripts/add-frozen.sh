#!/usr/bin/env bash
# Record the frozen answers of new missions and variants, once they are solved (scripts/solve-campaign.sh):
# their entries in core/fixtures/frozen/engine-full-high-apogee.json and lambda-parity-high-apogee.json, and, for missions of at most
# 12 days, in src/fixtures/core-check-high-apogee.json. CI fails until they are there.
#
#   scripts/add-frozen.sh
#
# It only adds. Everything already frozen is made again and has to come out as it is: if one entry would
# change, is no longer made, or belongs to a mission that already has some, the command names it, exits 1 and
# leaves all three files as they were (src/fixtures/frozen-add.ts). Changing a mission on purpose is a release:
# docs/mission-format.md, "Changing or adding a mission".
# Heavy (builds the core, natively and as WebAssembly, and flies the whole campaign): takes leases (scripts/lease.sh).
set -euo pipefail
cd "$(dirname "$0")/.."
files=(core/fixtures/frozen/engine-full-high-apogee.json core/fixtures/frozen/lambda-parity-high-apogee.json src/fixtures/core-check-high-apogee.json)
kept="$(mktemp -d)"
for f in "${files[@]}"; do cp "$f" "$kept/$(basename "$f")"; done
finish() {
  local status=$?
  if [[ $status -ne 0 ]]; then
    for f in "${files[@]}"; do cp "$kept/$(basename "$f")" "$f"; done
    echo "add-frozen: refused or failed; the frozen files are as they were" >&2
  fi
  rm -rf "$kept"
  exit "$status"
}
trap finish EXIT
scripts/lease.sh --preset cargo -- sh core/scripts/build.sh
FREEZE=add CORE_WASM=core/target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm LAMBDA_BIN=core/target/release/lambda \
  scripts/lease.sh --cpu 1 --mem 3G -- node_modules/.bin/vitest run --config core/ts/vitest.config.ts --silent=false \
  core/ts/add-core-check.vec.ts core/ts/lambda-parity.vec.ts core/ts/engine-full.vec.ts
git diff --stat -- "${files[@]}"
