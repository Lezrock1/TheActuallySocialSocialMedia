#!/usr/bin/env bash
set -euo pipefail

DEPLOY_HOST="${DEPLOY_HOST:-root@2.31.2.198}"
DEPLOY_DIR="${DEPLOY_DIR:-/opt/intouchsocial}"
BRANCH="main"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$ROOT_DIR"
if [[ "$(git branch --show-current)" != "$BRANCH" ]]; then
  printf 'Deploy from %s only.\n' "$BRANCH" >&2
  exit 1
fi

git fetch origin "$BRANCH"
release="$(git rev-parse HEAD)"
if [[ "$release" != "$(git rev-parse "origin/$BRANCH")" ]]; then
  printf 'Push the current commit to origin/%s before deploying.\n' "$BRANCH" >&2
  exit 1
fi

printf -v remote_dir '%q' "$DEPLOY_DIR"
# Send one pinned snapshot. Build in a private directory even on a reused host.
git archive --format=tar "$release" | ssh -T "$DEPLOY_HOST" "set -eu
mkdir -p -- $remote_dir
cd -- $remote_dir
stage=\$(mktemp -d)
trap 'rm -rf -- \"\$stage\"' EXIT
tar -xf - -C \"\$stage\"
export INTOUCH_BUILD_CONTEXT=\"\$stage\"
export INTOUCH_RELEASE=$release
bash \"\$stage/scripts/activate-production.sh\" </dev/null"
