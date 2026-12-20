#!/bin/sh
# The test pilot flies every campaign mission many times (issue #207; test/helpers/pilot.ts): advance the clock, look at
# the estimate, correct when it is worth it. One JSON line per flight goes to OUT; the table is printed at the end.
#
#   scripts/fly-campaign.sh [flights per mission, default 30] [ids, comma separated, default all]
#
# Takes a lease (scripts/lease.sh). About an hour on one core for 30 flights of everything, most of it Jupiter and Saturn.
set -eu
cd "$(dirname "$0")/.."
OUT="${OUT:-pilot-flights.jsonl}"
: > "$OUT"
OUT=$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")
scripts/lease.sh --cpu 1 --mem 3G -- env PILOT="${1:-30}" ONLY="${2:-}" PILOT_OUT="$OUT" npx vitest run test/mission-pilot.test.ts
node -e '
const rows = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse), by = {};
for (const r of rows) (by[r.id] ??= []).push(r);
const q = (a, f) => a[Math.min(a.length - 1, Math.floor(f * a.length))];
console.log("mission              won    delta-v m/s (least, median, 90 %, most)   corrections (median, most)  their delta-v (median)");
for (const [id, xs] of Object.entries(by)) {
  const ok = xs.filter((x) => x.goals), dv = ok.map((x) => x.dv).sort((a, b) => a - b), n = ok.map((x) => x.corrections.length).sort((a, b) => a - b), c = ok.map((x) => x.corrections.reduce((s, y) => s + y.dv, 0)).sort((a, b) => a - b);
  console.log(id.padEnd(20), `${xs.filter((x) => x.success).length}/${xs.length}`.padEnd(6), ...[dv[0], q(dv, 0.5), q(dv, 0.9), dv.at(-1)].map((v) => (v ?? NaN).toFixed(0).padStart(6)), "            ", q(n, 0.5), n.at(-1), "      ", (q(c, 0.5) ?? NaN).toFixed(0));
}' "$OUT"
