#!/bin/sh
# Builds the core as WebAssembly for the site: public/core/sendit_core.wasm (scalar)
# and public/core/sendit_core_simd.wasm (SIMD128). The page loads the SIMD one where
# the engine has SIMD128 (src/app/core-module.ts); both give the same bits, checked
# by core/scripts/test.sh and, in each browser, by check.html. Flags: build.sh.
# Not checked in: CI builds them before `pnpm build`. Run from anywhere.
set -eu
cd "$(dirname "$0")/.."
cargo rustc -j "${CARGO_BUILD_JOBS:-4}" --release --lib --crate-type cdylib --target wasm32-unknown-unknown --target-dir target/wasm
RUSTFLAGS="-C target-feature=+simd128" cargo rustc -j "${CARGO_BUILD_JOBS:-4}" --release --lib --crate-type cdylib --target wasm32-unknown-unknown --target-dir target/wasm-simd
mkdir -p ../public/core
cp target/wasm/wasm32-unknown-unknown/release/sendit_core.wasm ../public/core/sendit_core.wasm
cp target/wasm-simd/wasm32-unknown-unknown/release/sendit_core.wasm ../public/core/sendit_core_simd.wasm
ls -l ../public/core/*.wasm
