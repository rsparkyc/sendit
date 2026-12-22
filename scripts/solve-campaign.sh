#!/usr/bin/env bash
# Make or regenerate campaign references in one command (issue #51): solve the named missions (default: all)
# from every site they are offered from with the reference solver (test/campaign-solve.test.ts on the Rust
# core; the strategy is in the mission's file), then write their rows of CAMPAIGN_SITES
# (src/mission/campaign-sites.ts), their entries of test/fixtures/campaign-solutions.json
# (scripts/gen-campaign-sites.py) and the core's copy of the missions (core/data/mission-data.json). Other
# missions are left as committed. A new mission needs only its file, src/mission/data/missions/<id>.json.
# Heavy: the builds and the solve run under leases (scripts/lease.sh), several missions at a time.
#
#   scripts/solve-campaign.sh [mission,...]     solve and rewrite the tables
#                                               (a variant is named <mission>.<variant>, e.g. geo-from-leo.comsat;
#                                               the mission's own id means its default variant alone)
#   CHECK=1 scripts/solve-campaign.sh [...]      solve, then only compare with the committed tables
#   REFLY=1 CHECK=1 scripts/solve-campaign.sh    re-fly the committed solutions and compare (fast)
#   SITES=kourou,equator ...                     only these sites (the others keep their rows)
# Logs: campaign-solve-logs/ (LOGS_DIR; not committed). Exit status 1 if a site failed or a check differed.
set -euo pipefail
cd "$(dirname "$0")/.."
export LOGS_DIR="${LOGS_DIR:-campaign-solve-logs}"
sub=solve
[[ -n "${REFLY:-}" ]] && sub=refly
only="${1:-${ONLY:-}}"
unset ONLY
data=core/data/mission-data.json
mkdir -p "$LOGS_DIR/$sub"
rm -f "${LOGS_DIR:?}/${sub:?}"/*.log "${LOGS_DIR:?}/${sub:?}/missions.json"
node scripts/gen-mission-index.mjs

# The solver flies on a core that has the missions as their files are now, solved or not: build it from draft
# data, and put the committed data back whatever happens.
saved="$LOGS_DIR/mission-data.committed.json"
cp "$data" "$saved"
trap 'cp "$saved" "$data"' EXIT
gen_data() { pnpm vitest run --config core/ts/vitest.config.ts core/ts/gen-data.vec.ts; }
build_core() { scripts/lease.sh --preset cargo -- sh core/scripts/build-web.sh; }
DRAFT=1 gen_data
built="$(shasum "$data")"
build_core

ids="${only//,/$'\n'}"
[[ -n "$ids" ]] || ids="$(node scripts/gen-mission-index.mjs --ids)"
# One process per mission, as many at a time as the lease has workers. xargs fails if any mission did.
status=0
SOLVE=1 scripts/lease.sh --preset unit -- bash -c \
  'xargs -P "$SENDIT_LEASE_WORKERS" -I{} env ONLY={} VITEST_MAX_WORKERS=1 pnpm vitest run test/campaign-solve.test.ts <<<"$1"' _ "$ids" || status=1

args=("$LOGS_DIR")
[[ -n "${REFLY:-}" ]] && args=(--refly "${args[@]}")
[[ -n "${CHECK:-}" ]] && args=(--check "${args[@]}")
python3 scripts/gen-campaign-sites.py "${args[@]}" || status=1
cp "$saved" "$data"
if [[ -z "${CHECK:-}" ]]; then
  # Refused while a mission in the campaign is still unsolved (its error names it).
  if gen_data; then cp "$data" "$saved"; else
    echo "solve-campaign: $data left as committed" >&2
    status=1
  fi
fi
# Leave a core built from the data that is there now.
[[ "$(shasum "$data")" == "$built" ]] || build_core
exit "$status"
