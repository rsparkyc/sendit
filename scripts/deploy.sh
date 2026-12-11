#!/usr/bin/env bash
# Build and publish the site to the bucket/distribution created by infra/site.yaml.
#
# Usage: AWS_PROFILE=<profile> scripts/deploy.sh <stack-name>
#   (or set STACK_NAME instead of passing an argument)
# Nothing account-specific lives here: bucket and distribution come from the stack outputs.
set -euo pipefail

STACK_NAME="${1:-${STACK_NAME:-}}"
if [[ -z "$STACK_NAME" ]]; then
  echo "usage: AWS_PROFILE=<profile> $0 <stack-name>" >&2
  exit 2
fi
# Credentials: a named profile, or (CI, GitHub OIDC) temporary keys already in the environment.
if [[ -z "${AWS_PROFILE:-}" && -z "${AWS_SESSION_TOKEN:-}" ]]; then
  echo "AWS_PROFILE is not set (and no temporary credentials in the environment)" >&2
  exit 2
fi
export AWS_REGION=us-east-1

cd "$(dirname "$0")/.."

output() {
  aws cloudformation describe-stacks --stack-name "$STACK_NAME" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
BUCKET="$(output BucketName)"
DISTRIBUTION="$(output DistributionId)"
if [[ -z "$BUCKET" || "$BUCKET" == None || -z "$DISTRIBUTION" || "$DISTRIBUTION" == None ]]; then
  echo "could not read BucketName/DistributionId from stack $STACK_NAME" >&2
  exit 1
fi

pnpm build

IMMUTABLE="public, max-age=31536000, immutable"
REVALIDATE="public, max-age=0, must-revalidate"

# 1. Hashed assets first, so a new index.html never points at files not yet uploaded.
#    Content types are explicit rather than left to the CLI's guess (workers are .js;
#    WASM must be application/wasm for compileStreaming; the Rust core's module is emitted
#    content-hashed as assets/sendit_core-<hash>.wasm by vite.config.ts, so it is cached immutably).
aws s3 sync dist/assets "s3://$BUCKET/assets" --exclude '*' --include '*.js' --include '*.mjs' \
  --content-type 'text/javascript; charset=utf-8' --cache-control "$IMMUTABLE"
aws s3 sync dist/assets "s3://$BUCKET/assets" --exclude '*' --include '*.wasm' \
  --content-type 'application/wasm' --cache-control "$IMMUTABLE"
# Planet textures (content-hashed by Vite): explicit image/webp, since the CLI's guess
# depends on the local mimetypes table and can fall back to binary/octet-stream.
aws s3 sync dist/assets "s3://$BUCKET/assets" --exclude '*' --include '*.webp' \
  --content-type 'image/webp' --cache-control "$IMMUTABLE"
aws s3 sync dist/assets "s3://$BUCKET/assets" --exclude '*.js' --exclude '*.mjs' --exclude '*.wasm' --exclude '*.webp' \
  --cache-control "$IMMUTABLE"
# Streamed high-resolution texture tiers (scripts/build-remote-textures.sh, run by the deploy workflow
# before this script; absent in a plain checkout). Their names carry a content hash, so they are
# immutable, and they are never deleted below: a page still on an older build keeps finding its files.
if [[ -d dist/textures ]]; then
  aws s3 sync dist/textures "s3://$BUCKET/textures" --exclude '*' --include '*.webp' --size-only \
    --content-type 'image/webp' --cache-control "$IMMUTABLE"
fi

# 2. Everything else (index.html and any unhashed public/ files): always revalidate. The unhashed copy
#    of the Rust core's module (public/core/; the app loads the hashed one) as application/wasm.
if [[ -d dist/core ]]; then
  aws s3 sync dist/core "s3://$BUCKET/core" --exclude '*' --include '*.wasm' \
    --content-type application/wasm --cache-control "$REVALIDATE"
fi
# The web app manifest (public/manifest.webmanifest): the CLI's guess for .webmanifest can fall back to
# binary/octet-stream, so its type is explicit. The icons (public/icons/*.png) are guessed as image/png.
aws s3 cp dist/manifest.webmanifest "s3://$BUCKET/manifest.webmanifest" \
  --content-type 'application/manifest+json' --cache-control "$REVALIDATE"
aws s3 sync dist "s3://$BUCKET" --exclude 'assets/*' --exclude 'core/*.wasm' --exclude 'textures/*.webp' --exclude 'manifest.webmanifest' --cache-control "$REVALIDATE"

# 3. Remove files no longer in the build. Old hashed assets are deleted too; a client
#    holding a stale index.html for longer than this window would 404, acceptable here.
#    Streamed texture tiers (textures/*.webp) are kept: they are few, hashed and shared across builds.
aws s3 sync dist "s3://$BUCKET" --delete --exclude 'textures/*.webp'

aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION" \
  --paths '/' '/index.html' --query 'Invalidation.Id' --output text

echo "Deployed to s3://$BUCKET via distribution $DISTRIBUTION"
