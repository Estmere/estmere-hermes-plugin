#!/bin/sh
# Run the Hermes Desktop integration tests against a Hermes checkout with node_modules installed.
#   sh scripts/test-in-hermes.sh <hermes checkout> [test file under tests/hermes/, default estmere-plugin.test.tsx]
# estmere-plugin.test.tsx targets v0.23.4 (`git checkout 8fc0374447` of NousResearch/hermes-agent); xlsx-preview.test.tsx targets v1.1.1 (what RJ runs).
# Builds the plugin, copies the test into the checkout's apps/desktop/src/contrib/ (and removes it again), runs vitest. The checkout's tracked files are not changed.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
hermes=${1:?usage: test-in-hermes.sh <hermes checkout> [test file]}
test=${2:-estmere-plugin.test.tsx}
node "$repo/build.mjs"
dest="$hermes/apps/desktop/src/contrib/$test"
cp "$repo/tests/hermes/$test" "$dest"
trap 'rm -f "$dest"' EXIT
cd "$hermes/apps/desktop"
ESTMERE_PLUGIN_REPO="$repo" node_modules/.bin/vitest run "src/contrib/$test"
