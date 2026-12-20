#!/bin/sh
# Inside a throwaway container from the member runtime image: a clean HERMES_HOME, the fakes, then the same `hermes serve` the members run (without Entra).
set -eu
mkdir -p "$HERMES_HOME/logs"
cp "/proof/${ESTMERE_PROOF_CONFIG:-config.yaml}" "$HERMES_HOME/config.yaml"
printf 'OPENAI_API_KEY=e2e-mock-key\nOPENAI_BASE_URL=http://127.0.0.1:18080/v1\n' > "$HERMES_HOME/.env"
ESTMERE_PROOF_LOG="$HERMES_HOME/logs/fakes.log" python3 "/proof/${ESTMERE_PROOF_FAKES:-fakes.py}" &
exec hermes serve --skip-build --host 0.0.0.0 --port 9119
