#!/bin/sh
# The hide-this-device rig: the real Desktop renderer pieces (rail, statusbar machine picker, notifications) with This device + a fake Estmere server, before/after.
#   CHROME=/usr/bin/google-chrome sh scripts/shoot-machines.sh <hermes checkout v0.23.4, node_modules installed> <out dir>
# Copies the harness into the checkout (and removes it again); the checkout's tracked files are not changed.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
hermes=${1:?usage: shoot-machines.sh <hermes checkout> <out dir>}
out=${2:?out dir}
port=${PORT:-5194}
node "$repo/build.mjs"
desk="$hermes/apps/desktop"
mkdir -p "$desk/harness"
cp "$repo/harness/machines.tsx" "$desk/harness/"
cp "$repo/plugin.js" "$desk/harness/plugin.js"
printf '<!doctype html>\n<html lang="en"><head><meta charset="utf-8" /><title>Machines harness</title></head><body><div id="root"></div><script type="module" src="/harness/machines.tsx"></script></body></html>\n' >"$desk/harness/machines.html"
cd "$desk"
node_modules/.bin/vite --host 127.0.0.1 --port "$port" --config vite.config.ts >"${TMPDIR:-/tmp}/estmere-vite-machines.log" 2>&1 &
vite=$!
trap 'kill $vite 2>/dev/null; rm -f "$desk/harness/machines.tsx" "$desk/harness/machines.html" "$desk/harness/plugin.js"; rmdir "$desk/harness" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 1; done
curl -s -o /dev/null -m 180 "http://127.0.0.1:$port/harness/machines.html"
# A cold Vite (first dependency optimization) can make the first page load fail; one retry on a warm server.
HERMES_DESKTOP="$desk" node "$repo/scripts/shoot-machines.mjs" "$out" "http://127.0.0.1:$port" || HERMES_DESKTOP="$desk" node "$repo/scripts/shoot-machines.mjs" "$out" "http://127.0.0.1:$port"
