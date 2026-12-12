#!/usr/bin/env bash
# Run a heavy local command (Playwright, vitest, builds, cargo, benchmarks) under a machine-wide lease.
# Every worktree and agent on this machine shares one budget of CPU slots and memory; a job waits in FIFO
# order until its share is free, runs with the lease size exported to the tools, and frees it on exit.
#
#   scripts/lease.sh --preset browser -- pnpm exec playwright test --config e2e/playwright.config.ts e2e/smoke.e2e.ts
#   scripts/lease.sh --cpu 4 --mem 6G -- pnpm vitest run
#   scripts/lease.sh status                 # leases held, queue, free capacity
#
# Presets (cpu slots / memory / workers): browser 2/3G/1, unit 4/4G/4, build 2/3G/2, cargo 4/4G/4, light 1/1G/1.
# Browser leases also hold port 4173 exclusively (the e2e preview server's fixed port), so browser runs on
# one machine take turns; --exclusive NAME adds such a resource to any lease. With no preset or --cpu, one is guessed from the command. Inside the lease the command sees
# SENDIT_LEASE_CPU, SENDIT_LEASE_WORKERS, SENDIT_LEASE_MEM_MB, CARGO_BUILD_JOBS, RAYON_NUM_THREADS,
# GOMAXPROCS, VITEST_MAX_WORKERS; e2e/playwright.config.ts and vite.config.ts read them. Flags on the
# command line that ask for more (--workers, -j, --maxWorkers) are clamped to the lease, and
# --repeat-each to SENDIT_LEASE_MAX_REPEAT (default 3; high-repeat proof belongs in CI).
#
# Budget: cores - 2 CPU slots and half the RAM, overridden by SENDIT_LEASE_CPU_BUDGET / SENDIT_LEASE_MEM_BUDGET
# or ~/.cache/sendit-leases/config.json ({"cpu": 8, "mem": "12G", "loadFactor": 1.5}). Also waits while the
# 1-minute load is above loadFactor x cores (work outside the lease system); --no-load-guard skips that.
# SENDIT_LEASE_TIMEOUT (default 3600 s) bounds the wait; exit 75 on timeout. Nested calls reuse the outer lease.
set -euo pipefail
exec node "$(dirname "$0")/lease.mjs" "$@"
