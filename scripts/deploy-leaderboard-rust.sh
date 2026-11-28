#!/usr/bin/env bash
# Package the native leaderboard verifier (core/scripts/package-lambda.sh), upload it, and deploy
# infra/leaderboard-rust.yaml: a function that receives no traffic (shadow / measurement only).
#
# Usage:
#   AWS_PROFILE=<profile> ARTIFACT_BUCKET=<bucket> scripts/deploy-leaderboard-rust.sh <stack>
#   (sendit: stack sendit-leaderboard-rust)
set -euo pipefail

STACK="${1:-}"
if [[ -z "$STACK" ]]; then
  echo "usage: AWS_PROFILE=<profile> ARTIFACT_BUCKET=<bucket> $0 <stack>" >&2
  exit 2
fi
if [[ -z "${ARTIFACT_BUCKET:-}" ]]; then echo "ARTIFACT_BUCKET is not set" >&2; exit 2; fi
if [[ -z "${AWS_PROFILE:-}" && -z "${AWS_SESSION_TOKEN:-}" ]]; then
  echo "AWS_PROFILE is not set (and no temporary credentials in the environment)" >&2
  exit 2
fi
export AWS_REGION=us-east-1
cd "$(dirname "$0")/.."

ZIP="$(sh core/scripts/package-lambda.sh | tail -1)"
HASH="$(shasum -a 256 "$ZIP" | cut -c1-16)"
KEY="leaderboard-rust/$HASH.zip"
if ! aws s3api head-object --bucket "$ARTIFACT_BUCKET" --key "$KEY" >/dev/null 2>&1; then
  aws s3 cp "$ZIP" "s3://$ARTIFACT_BUCKET/$KEY"
fi

aws cloudformation deploy \
  --stack-name "$STACK" \
  --template-file infra/leaderboard-rust.yaml \
  --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset \
  --parameter-overrides ArtifactBucket="$ARTIFACT_BUCKET" ArtifactKey="$KEY"

echo "Native verifier stack $STACK deployed with s3://$ARTIFACT_BUCKET/$KEY"
