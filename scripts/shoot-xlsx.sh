#!/bin/sh
# Live proof of xlsx-preview: the real Desktop renderer pieces (v1.1.1 checkout with node_modules) against a real Hermes gateway serving the workbooks.
#   GW=http://127.0.0.1:19611 GW_TOKEN=<throwaway> CHAT_A=<session id> CHAT_B=<session id> DIR=<workbook folder> CHROME=/usr/bin/google-chrome \
#   MODE=light sh scripts/shoot-xlsx.sh <hermes checkout> <out dir>
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
hermes=${1:?usage: shoot-xlsx.sh <hermes checkout> <out dir>}
out=${2:?out dir}
port=${PORT:-5194}
node "$repo/build.mjs"
desk="$hermes/apps/desktop"
mkdir -p "$desk/harness"
cp "$repo/harness/xlsx.tsx" "$repo/harness/xlsx.html" "$desk/harness/"
cp "$repo/plugin.js" "$desk/harness/plugin.js"
cd "$desk"
node_modules/.bin/vite --host 127.0.0.1 --port "$port" --config vite.config.ts >"${TMPDIR:-/tmp}/estmere-vite-xlsx.log" 2>&1 &
vite=$!
trap 'kill $vite 2>/dev/null; rm -f "$desk/harness/xlsx.tsx" "$desk/harness/xlsx.html" "$desk/harness/plugin.js"' EXIT
for _ in $(seq 1 90); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 1; done
curl -s -o /dev/null -m 240 "http://127.0.0.1:$port/harness/xlsx.html"
HERMES_DESKTOP="$desk" node "$repo/scripts/shoot-xlsx.mjs" "$out" "http://127.0.0.1:$port"
