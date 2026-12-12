#!/usr/bin/env bash
# Compatibility wrapper: runs the command under a machine-wide lease (scripts/lease.sh), with the preset
# guessed from the command (Playwright -> browser, vitest -> unit, cargo -> cargo, else build).
# Prefer scripts/lease.sh directly, which lets you state the size. Usage: scripts/when-idle.sh pnpm test:browsers
set -euo pipefail
[[ $# -gt 0 ]] || { echo "usage: $0 <command> [args...]" >&2; exit 2; }
exec "$(dirname "$0")/lease.sh" -- "$@"
