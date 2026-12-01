#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /opt/charts-design
exec 9>./.publication-deploy.lock
flock 9
read -r commit checksum extra
[[ $commit =~ ^[0-9a-f]{40}$ && $checksum =~ ^[0-9a-f]{64}$ && -z $extra ]]
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
cat > "$archive"
printf '%s  %s\n' "$checksum" "$archive" | sha256sum --strict --check
docker load -i "$archive"
image="charts-design-api:main-$commit"
[[ $(docker image inspect "$image" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -Fx "CHARTS_IMAGE_COMMIT=$commit") ]]
compose=(docker compose -f deploy/docker-compose.yml)
active=$("${compose[@]}" ps -q charts)
previous=
if [[ -n $active ]]; then previous=$(docker inspect --format '{{.Image}}' "$active"); fi
# The dedicated service owns a single SQLite writer. Compose stops it before replacement.
if CHARTS_IMAGE="$image" "${compose[@]}" up -d --no-build --wait charts; then
  printf 'publication=%s\n' "$commit"
else
  if [[ -n $previous ]]; then
    docker tag "$previous" charts-design-workspace:rollback
    CHARTS_IMAGE=charts-design-workspace:rollback "${compose[@]}" up -d --no-build --wait charts
  fi
  exit 1
fi
