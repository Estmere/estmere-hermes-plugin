#!/bin/sh
# The QuickBooks card rig: one fixture drawn by the card's own ChangeSetView, before (ui.js at a git ref) and after (this worktree), in the real Desktop styles.
#   CHROME=/usr/bin/google-chrome sh scripts/shoot-card.sh <hermes checkout v0.23.4, node_modules installed> <out dir> <fixture, e.g. exact-fields/ef-invoice-update> [before ref, default origin/main]
# Copies the harness into the checkout (and removes it again); the checkout's tracked files are not changed.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
hermes=${1:?usage: shoot-card.sh <hermes checkout> <out dir> <fixture> [before ref]}
out=${2:?out dir}
name=${3:?fixture}
ref=${4:-origin/main}
port=${PORT:-5195}
desk="$hermes/apps/desktop"
h="$desk/harness"
mkdir -p "$h/qbo-before" "$h/qbo-after"
for f in ui.js model.js; do
  git -C "$repo" show "$ref:src/features/qbo-change-sets/$f" >"$h/qbo-before/$f"
  cp "$repo/src/features/qbo-change-sets/$f" "$h/qbo-after/$f"
done
printf '\nexport { ChangeSetView as __view }\n' >>"$h/qbo-before/ui.js"
printf '\nexport { ChangeSetView as __view }\n' >>"$h/qbo-after/ui.js"
cp "$repo/tests/fixtures/$name.json" "$h/card-fixture.json"
cp "$repo/harness/card.tsx" "$h/card.tsx"
printf '<!doctype html>\n<html lang="en"><head><meta charset="utf-8" /><title>Card harness</title></head><body><div id="root"></div><script type="module" src="/harness/card.tsx"></script></body></html>\n' >"$h/card.html"
cd "$desk"
node_modules/.bin/vite --host 127.0.0.1 --port "$port" --config vite.config.ts >"${TMPDIR:-/tmp}/estmere-vite-card.log" 2>&1 &
vite=$!
trap 'kill $vite 2>/dev/null; rm -rf "$h/qbo-before" "$h/qbo-after"; rm -f "$h/card.tsx" "$h/card.html" "$h/card-fixture.json"; rmdir "$h" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 1; done
curl -s -o /dev/null -m 180 "http://127.0.0.1:$port/harness/card.html"
# A cold Vite (first dependency optimization) can make the first page load fail; one retry on a warm server.
HERMES_DESKTOP="$desk" node "$repo/scripts/shoot-card.mjs" "$out" "http://127.0.0.1:$port" || HERMES_DESKTOP="$desk" node "$repo/scripts/shoot-card.mjs" "$out" "http://127.0.0.1:$port"
