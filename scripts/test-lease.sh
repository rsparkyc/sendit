#!/usr/bin/env bash
# Tests for scripts/lease.mjs, against a private state dir and a 4-cpu budget (light: sleeps only).
# Usage: scripts/test-lease.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export SENDIT_LEASE_DIR="$(mktemp -d)" SENDIT_LEASE_CPU_BUDGET=4 SENDIT_LEASE_MEM_BUDGET=8G SENDIT_LEASE_POLL_MS=100
unset SENDIT_LEASE_ID SENDIT_LEASE_WORKERS
L() { node "$here/lease.mjs" --no-load-guard "$@"; }
out="$SENDIT_LEASE_DIR/out"; fails=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
held() { ls "$SENDIT_LEASE_DIR/leases" | grep -c json; }
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$SENDIT_LEASE_DIR"' EXIT

# 1. acquire, env, release
v="$(L --cpu 2 --mem 1G -- sh -c 'echo $SENDIT_LEASE_CPU/$SENDIT_LEASE_WORKERS/$SENDIT_LEASE_MEM_MB/$CARGO_BUILD_JOBS' 2>/dev/null)"
[[ "$v" == 2/2/1024/2 ]] && ok "lease env ($v)" || bad "lease env: $v"
[[ "$(held)" == 0 ]] && ok "released on exit" || bad "lease left behind"
L --cpu 1 -- sh -c 'exit 7' 2>/dev/null; [[ $? == 7 ]] && ok "exit code passed through" || bad "exit code"

# 2. over-ask clamping
v="$(L --cpu 99 --mem 99G -- sh -c 'echo $SENDIT_LEASE_CPU $SENDIT_LEASE_MEM_MB' 2>/dev/null)"
[[ "$v" == "4 8192" ]] && ok "cpu/mem clamped to budget ($v)" || bad "budget clamp: $v"
v="$(L --cpu 2 -- sh -c 'echo "$@"' x --workers=10 -j 8 --repeat-each=20 2>/dev/null)"
[[ "$v" == "--workers=2 -j 2 --repeat-each=3" ]] && ok "flags clamped ($v)" || bad "flag clamp: $v"
v="$(L --preset browser -- sh -c 'echo $SENDIT_LEASE_CPU/$SENDIT_LEASE_WORKERS; echo "$@"' x --workers 10 2>/dev/null | tr '\n' ' ')"
[[ "$v" == "2/1 --workers 1 " ]] && ok "browser preset: 1 worker ($v)" || bad "browser preset: $v"
v="$(L --cpu 2 -- "$here/lease.sh" --cpu 4 -- sh -c 'echo $SENDIT_LEASE_CPU' 2>/dev/null)"
[[ "$v" == 2 ]] && ok "nested call reuses the outer lease" || bad "nested: $v"

# 3. FIFO: A holds 3; B wants 4 (must wait for A); C wants 1 (fits now, but queued behind B)
: > "$out"
L --cpu 3 -- sh -c "echo A >> $out; sleep 1.5" 2>/dev/null &
sleep 0.5
L --cpu 4 -- sh -c "echo B >> $out; sleep 0.5" 2>/dev/null &
sleep 0.3
L --cpu 1 -- sh -c "echo C >> $out" 2>/dev/null &
wait
[[ "$(tr -d '\n' < "$out")" == ABC ]] && ok "FIFO: small job does not jump the queue (A B C)" || bad "FIFO order: $(tr '\n' ' ' < "$out")"

# 3b. exclusive resources: two browser leases never overlap (fixed preview port), even with cpu free
: > "$out"
L --cpu 1 --exclusive demo -- sh -c "echo s1 >> $out; sleep 1; echo e1 >> $out" 2>/dev/null &
sleep 0.3
L --cpu 1 --exclusive demo -- sh -c "echo s2 >> $out" 2>/dev/null &
wait
[[ "$(tr -d '\n' < "$out")" == s1e1s2 ]] && ok "exclusive resource serialises leases" || bad "exclusive: $(tr '\n' ' ' < "$out")"

# 4. timeout
L --cpu 4 -- sleep 2 2>/dev/null &
sleep 0.5
L --cpu 1 --timeout 1 -- true 2>"$out.err"; rc=$?
[[ $rc == 75 ]] && grep -q "gave up" "$out.err" && ok "timeout exits 75 with a message" || bad "timeout rc=$rc"
wait

# 5. stale reclaim: kill -9 a holder (wrapper and its child); its capacity comes back
node "$here/lease.mjs" --no-load-guard --cpu 4 -- sleep 30 2>/dev/null & holder=$!
sleep 0.5
child="$(pgrep -P "$holder" sleep)"
kill -9 "$holder" "$child"; wait "$holder" 2>/dev/null
start=$(date +%s)
L --cpu 4 -- true 2>"$out.err"; rc=$?
(( rc == 0 && $(date +%s) - start < 5 )) && grep -q reclaimed "$out.err" && ok "dead holder's lease reclaimed" || bad "reclaim rc=$rc"
# wrapper killed but child alive: lease stays until the child exits
node "$here/lease.mjs" --no-load-guard --cpu 4 -- sleep 1.5 2>/dev/null & holder=$!
sleep 0.5; kill -9 "$holder"; wait "$holder" 2>/dev/null
[[ "$(held)" == 1 ]] && ok "orphaned child still holds the lease" || bad "orphan: $(held) held"
start=$(date +%s); L --cpu 4 -- true 2>/dev/null
(( $(date +%s) - start >= 1 )) && ok "granted after the orphan exited" || bad "orphan wait"

node "$here/lease.mjs" status >/dev/null && ok "status runs" || bad "status"
(( fails == 0 )) && echo "all lease tests passed" || { echo "$fails failed"; exit 1; }
