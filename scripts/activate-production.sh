#!/usr/bin/env bash
# Run from the persistent deployment directory with a fresh Git archive.
set -euo pipefail
: "${INTOUCH_BUILD_CONTEXT:?Missing release archive}" "${INTOUCH_RELEASE:?Missing release commit}"
[[ "$INTOUCH_RELEASE" =~ ^[0-9a-f]{40}$ ]]
[[ "$INTOUCH_BUILD_CONTEXT" = /* && "$INTOUCH_BUILD_CONTEXT" != "$PWD" ]]
[[ -f "$INTOUCH_BUILD_CONTEXT/compose.production.yaml" && -f "$INTOUCH_BUILD_CONTEXT/Dockerfile" ]]
[[ ! -e "$INTOUCH_BUILD_CONTEXT/.env.production" ]]

# Keep operator commands, Compose project identity, and volume names stable.
# Only the extracted commit is visible to the two Docker builds.
(
  cd -- "$INTOUCH_BUILD_CONTEXT"
  shopt -s dotglob
  tar -cf - -- *
) | tar -xf -

compose=(docker compose --env-file .env.production -f compose.production.yaml)
backup_dir="/opt/intouchsocial-backups"
install -d -m 700 "$backup_dir"
umask 077
backup="$backup_dir/before-${INTOUCH_RELEASE:0:12}-$(date -u +%Y%m%dT%H%M%SZ).dump"
if ! "${compose[@]}" exec -T postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' >"$backup.partial" ||
   ! "${compose[@]}" exec -T postgres pg_restore --list <"$backup.partial" >/dev/null; then
  printf 'The pre-deployment database backup failed.  No containers were replaced.\n' >&2
  exit 1
fi
mv "$backup.partial" "$backup"
printf 'Database backup verified at %s\n' "$backup"

deployment_token="$(sed -n 's/^JWT_SECRET=//p' .env.production | head -n 1)"
if [[ -z "$deployment_token" ]]; then
  printf 'JWT_SECRET is missing from .env.production.\n' >&2
  exit 1
fi

announce() {
  response_code="$(printf 'x-deployment-token: %s\ncontent-type: application/json\n' "$deployment_token" |
    curl --silent --show-error --connect-timeout 5 \
      -X POST https://api.intouchsocial.com/system/deployment \
      -H @- \
      --data "{\"status\":\"$1\"}" \
      -o /dev/null -w '%{http_code}')"
  [[ "$response_code" == "200" ]]
}

deployment_started=0
announcement_supported=1
on_exit() {
  exit_code=$?
  if [[ "$exit_code" -ne 0 && "$deployment_started" -eq 1 && "$announcement_supported" -eq 1 ]]; then
    announce failed || true
  fi
}
trap on_exit EXIT

if announce started; then
  deployment_started=1
else
  if [[ "$response_code" != "404" ]]; then
    printf 'Deployment announcement failed (HTTP %s).\n' "$response_code" >&2
    exit 1
  fi
  response_code="$(curl --silent --show-error --connect-timeout 5 -o /dev/null -w '%{http_code}' https://api.intouchsocial.com/health)"
  if [[ "$response_code" != "200" ]]; then
    printf 'Deployment announcement failed (HTTP %s).\n' "$response_code" >&2
    exit 1
  fi
  printf 'Announcement endpoint not installed yet; bootstrapping without a user notice.\n' >&2
  announcement_supported=0
fi

"${compose[@]}" up -d --build --wait api web
curl --silent --show-error --fail --max-time 10 https://api.intouchsocial.com/ready >/dev/null
if [[ "$announcement_supported" -eq 1 ]]; then
  announce complete
  deployment_started=0
fi
