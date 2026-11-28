#!/bin/sh
# Builds the native leaderboard verifier (src/bin/lambda.rs) for the ARM
# Lambda (provided.al2023, arm64) and zips it as a custom runtime:
#   bootstrap        the binary, statically linked (aarch64-unknown-linux-musl,
#                    so it does not depend on the image's glibc version)
#   checkpoints.bin  the checkpoint asset, read next to the binary
# Output: core/target/lambda/lambda-rust.zip (path printed on the last line).
#
# Linking: on an aarch64 Linux host (CI's ubuntu-24.04-arm) plain cargo; on
# any other host cargo-zigbuild (cargo install cargo-zigbuild, plus zig).
# No flags that permit floating-point contraction (see scripts/build.sh);
# check-no-fma.sh covers this target's code generation.
set -eu
cd "$(dirname "$0")/.."
T=aarch64-unknown-linux-musl
J="${CARGO_JOBS:-4}"
rustup target add "$T" >/dev/null 2>&1 || true
if [ "$(uname -s)-$(uname -m)" = Linux-aarch64 ]; then
  cargo build -j "$J" --release --bin lambda --target "$T" --target-dir target/lambda
else
  command -v cargo-zigbuild >/dev/null || { echo "cross-linking needs cargo-zigbuild (and zig) on $(uname -s)-$(uname -m)"; exit 1; }
  cargo zigbuild -j "$J" --release --bin lambda --target "$T" --target-dir target/lambda
fi
out=target/lambda/pkg
rm -rf "$out" target/lambda/lambda-rust.zip
mkdir -p "$out"
cp "target/lambda/$T/release/lambda" "$out/bootstrap"
cp ../src/physics/data/checkpoints-1950-2100.bin "$out/checkpoints.bin"
chmod 755 "$out/bootstrap"
# Fixed timestamps so the zip (and its content-hash S3 key) depends only on the bytes.
touch -t 202001010000 "$out/bootstrap" "$out/checkpoints.bin"
(cd "$out" && zip -q -X -9 ../lambda-rust.zip bootstrap checkpoints.bin)
ls -l "$out/bootstrap" target/lambda/lambda-rust.zip
echo "$(pwd)/target/lambda/lambda-rust.zip"
