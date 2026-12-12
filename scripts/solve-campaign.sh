#!/usr/bin/env bash
# Regenerate campaign references in one command (issue #51): build the Rust core to WebAssembly,
# solve the named missions (default: every mission with a registered solver) from every offered
# launch site with the reference solver (test/campaign-solve.test.ts on the core), then rewrite
# their rows of CAMPAIGN_SITES (src/mission/campaign-sites.ts) and their entries of
# test/fixtures/campaign-solutions.json (scripts/gen-campaign-sites.py). Other missions are left
# as committed. Heavy: the build and the solve run under leases (scripts/lease.sh).
#
#   scripts/solve-campaign.sh [mission,...]     solve and rewrite the tables
#   CHECK=1 scripts/solve-campaign.sh [...]      solve, then only compare with the committed tables
#   REFLY=1 CHECK=1 scripts/solve-campaign.sh    re-fly the committed solutions and compare (fast)
#   SITES=kourou,equator ...                     only these sites
# Logs: campaign-solve-logs/ (LOGS_DIR; not committed).
set -euo pipefail
cd "$(dirname "$0")/.."
logs="${LOGS_DIR:-campaign-solve-logs}"
sub=solve
[[ -n "${REFLY:-}" ]] && sub=refly
rm -f "$logs/$sub"/*.log
scripts/lease.sh --preset cargo -- sh core/scripts/build-web.sh
ONLY="${1:-${ONLY:-}}" SOLVE=1 LOGS_DIR="$logs" scripts/lease.sh --preset unit -- pnpm vitest run test/campaign-solve.test.ts || echo "solve-campaign: some solutions failed (see $logs/$sub/); writing the rest" >&2
args=("$logs")
[[ -n "${REFLY:-}" ]] && args=(--refly "${args[@]}")
[[ -n "${CHECK:-}" ]] && args=(--check "${args[@]}")
python3 scripts/gen-campaign-sites.py "${args[@]}"
