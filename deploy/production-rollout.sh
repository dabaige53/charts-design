#!/usr/bin/env bash
set -euo pipefail
umask 077

cd /opt/charts-design
# This file and the Compose template are installed and maintained by the server administrator.
source ./production.conf
config=/etc/caddy/Caddyfile
origin="https://$CHARTS_PRODUCTION_HOST"
exec 9>./.preview-cutover.lock
flock 9

read -r commit checksum extra
[[ $commit =~ ^[0-9a-f]{40}$ && $checksum =~ ^[0-9a-f]{64}$ && -z $extra ]]
started=$SECONDS
stage=$(mktemp -d ./production-rollout.XXXXXX)
candidate=false
switched=false
verified=false

health() {
  curl -fsS --max-time 5 "$1/health" |
    jq -er 'select(.ok and .role == "workspace") | .release.commit'
}
check_mcp_auth() {
  [[ $(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -H "Host: $CHARTS_PRODUCTION_HOST" \
    -H 'Content-Type: application/json' --data '{}' "$1/mcp") == 401 ]]
}
compose() {
  local port=$1
  shift
  CHARTS_PRODUCTION_PORT=$port CHARTS_PRODUCTION_IMAGE="charts-design-api:main-$commit" \
    docker compose -p "charts-production-$port" -f production.compose.yml "$@"
}
cleanup() {
  local status=$?
  trap - EXIT
  if [[ $verified == false && $candidate == true ]]; then
    if [[ $switched == false ]] || {
      cp --preserve=all "$stage/Caddyfile.previous" "$config" && systemctl reload caddy &&
      [[ $(health "$origin") == "$previous" ]];
    }; then
      compose "$next_port" stop api || true
    else
      echo 'Rollback could not verify the previous public route. Both instances remain running.' >&2
    fi
  fi
  rm -rf -- "$stage"
  exit "$status"
}
trap cleanup EXIT

cat > "$stage/server-image.tar.gz"
printf '%s  %s\n' "$checksum" "$stage/server-image.tar.gz" | sha256sum --strict --check
previous=$(health "$origin")
[[ $previous =~ ^[0-9a-f]{40}$ ]]
if [[ $previous == "$commit" ]]; then
  check_mcp_auth "$origin"
  printf 'production=%s already-current seconds=%s\n' "$commit" "$((SECONDS - started))"
  exit 0
fi

# This site uses a single loopback upstream. A changed route must be reconciled before deploying.
cp --preserve=all "$config" "$stage/Caddyfile.previous"
read -r active_port next_port < <(python3 - "$config" "$stage/Caddyfile.next" "$CHARTS_PRODUCTION_HOST" <<'PY'
import re
import sys
from pathlib import Path

source, destination, host = sys.argv[1:]
text = Path(source).read_text()
upstream = re.compile(rf"(^[ \t]*{re.escape(host)}[ \t]*\{{[ \t]*\n[ \t]*reverse_proxy[ \t]+127\.0\.0\.1:)(18164|18165)(?=[ \t]*\n)", re.M)
matches = list(upstream.finditer(text))
if len(matches) != 1:
    raise SystemExit("Expected one production Caddy upstream on port 18164 or 18165")
match = matches[0]
active = match.group(2)
target = "18165" if active == "18164" else "18164"
Path(destination).write_text(text[:match.start(2)] + target + text[match.end(2):])
print(active, target)
PY
)
[[ $(health "http://127.0.0.1:$active_port") == "$previous" ]]
caddy validate --config "$stage/Caddyfile.next" --adapter caddyfile

docker load -i "$stage/server-image.tar.gz"
docker image inspect "charts-design-api:main-$commit" --format '{{range .Config.Env}}{{println .}}{{end}}' |
  grep -Fx "CHARTS_IMAGE_COMMIT=$commit" >/dev/null
candidate=true
compose "$next_port" up -d --no-build --wait --wait-timeout 60
backend="http://127.0.0.1:$next_port"
[[ $(health "$backend") == "$commit" ]]
check_mcp_auth "$backend"
web=$(compose "$next_port" exec -T api cat /app/runtime-ui/dist/build.json | jq -er .webId)
[[ $web =~ ^[0-9a-f]{16}$ ]]
curl -fsSI --max-time 8 -H "Host: $CHARTS_PRODUCTION_HOST" -H 'Accept-Encoding: br' \
  "$backend/assets/$web/app.js" | tr -d '\r' | grep -iFx 'content-encoding: br'
printf 'candidate=%s port=%s seconds=%s\n' "$commit" "$next_port" "$((SECONDS - started))"

switched=true
install -m "$(stat -c '%a' "$config")" "$stage/Caddyfile.next" "$config"
systemctl reload caddy
for attempt in {1..12}; do
  if [[ $(health "$origin") == "$commit" ]] && check_mcp_auth "$origin"; then
    verified=true
    break
  fi
  sleep 1
done
[[ $verified == true ]]

if [[ $previous == "$CHARTS_BOOTSTRAP_COMMIT" ]]; then
  docker compose -f "$CHARTS_BOOTSTRAP_COMPOSE" stop api
else
  compose "$active_port" stop api
fi
printf 'production=%s port=%s seconds=%s\n' "$commit" "$next_port" "$((SECONDS - started))"
