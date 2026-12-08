#!/usr/bin/env bash
set -euo pipefail

image="${1:?Expected a personal image reference}"
version="${image##*:}"
stage="$(mktemp -d)"
container="$(docker create --platform linux/amd64 "$image")"
daemon_pid=
cleanup() {
  if [[ -n "$daemon_pid" ]]; then
    kill "$daemon_pid" 2>/dev/null || true
    wait "$daemon_pid" 2>/dev/null || true
  fi
  docker rm -v "$container" >/dev/null
  rm -rf "$stage"
}
trap cleanup EXIT

mkdir -p "$stage/release/bin" "$stage/release/lib/node_modules" release-assets
docker cp "$container:/usr/local/lib/node_modules/@getpaseo" "$stage/release/lib/node_modules/"
ln -s ../lib/node_modules/@getpaseo/cli/bin/paseo "$stage/release/bin/paseo"
entry="$stage/release/lib/node_modules/@getpaseo/server/dist/scripts/supervisor-entrypoint.js"
node --check "$entry"
"$stage/release/bin/paseo" --version

port=26767
PASEO_HOME="$stage/smoke-home" PASEO_LISTEN="127.0.0.1:$port" \
  PASEO_PERSONAL_RELEASE="$version" PASEO_WEB_UI_ENABLED=true node "$entry" >"$stage/daemon.log" 2>&1 &
daemon_pid=$!
if ! curl --fail --silent --show-error --retry 30 --retry-connrefused --retry-delay 1 \
  --max-time 3 "http://127.0.0.1:$port/api/health"; then
  tail -80 "$stage/daemon.log"
  exit 1
fi
curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:$port/" |
  sed -n '1,12p' | grep -qiE '<!doctype html|<html'
curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:$port/paseo-web-release.json" |
  node -e 'process.exit(JSON.parse(require("node:fs").readFileSync(0, "utf8")).version === process.argv[1] ? 0 : 1)' "$version"
tar -czf release-assets/Paseo-daemon-linux-x64.tar.gz -C "$stage/release" .
