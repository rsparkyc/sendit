#!/bin/sh
# Fails if a built core wasm module imports anything beyond the expected set. A new import is
# usually a libm call (sin, exp, ...) leaking in, which would not be bit-identical across engines.
# Usage: sh core/scripts/check-wasm-imports.sh <module.wasm>...
set -eu
expected="env.on_step"
for f in "$@"; do
  got="$(node -e 'const m = new WebAssembly.Module(require("fs").readFileSync(process.argv[1])); console.log(WebAssembly.Module.imports(m).map((i) => i.module + "." + i.name + ":" + i.kind).sort().join(" "))' "$f")"
  if [ "$got" != "$expected:function" ]; then
    echo "$f: unexpected imports [$got] (expected [$expected:function])"
    exit 1
  fi
  echo "$f: imports [$got]"
done
