# Live proof: the real Desktop pieces against two real member runtimes

What it proves: ONE card above the composer, drawn from the pending QuickBooks approval and the gateway's preview of the same chat (no directive from the
assistant), the native card for that request hidden, and Approve / Reject answering the chat's OWN runtime when two connections are open in the same app.

Real: the member runtime image (`estmere-member:v0234-8fc037444-r3c`, `hermes serve`, the MCP trust gate, the plain approval card), the Desktop's `Thread`, native
approval stack, `composer.top` slot, runtime plugin loader, gateway pool (`requestGatewayForAgent`, `HermesGateway`). Fake: the model (`fakes.py`, scripted: a preview
call, then a write call with NO text before it, the failure of the re-test), the Estie MCP server (`fakes.py`: a recorded preview from `tests/fixtures`, a write that
only logs), Electron (`harness/live.tsx` hands the app two sockets). Nothing is sent to QuickBooks or anywhere else; no credential is involved (the runtimes use a
throwaway dashboard token).

```sh
# 1. two throwaway runtimes from the member image (on the host that has the image); fixtures from tests/fixtures are copied beside fakes.py
mkdir -p /tmp/estmere-v6-proof && cp proof/fakes.py proof/run.sh proof/config.yaml tests/fixtures/je-edit.json tests/fixtures/memo-only.json /tmp/estmere-v6-proof/
docker run -d --name proof-a --user 10000:10000 --tmpfs /opt/data:uid=10000,gid=10000,mode=0755 -v /tmp/estmere-v6-proof:/proof:ro \
  -e HERMES_HOME=/opt/data/lead -e ESTMERE_PROOF_FIXTURE=je-edit   -e HERMES_DASHBOARD_SESSION_TOKEN=proof-token-a -p 127.0.0.1:19309:9119 --entrypoint sh <member image> /proof/run.sh
docker run -d --name proof-b ... -e ESTMERE_PROOF_FIXTURE=memo-only -e HERMES_DASHBOARD_SESSION_TOKEN=proof-token-b -p 127.0.0.1:19310:9119 ...
# 2. the raw protocol, one chat (shows what the runtime really sends: tool.start of the write with no text before it, then the approval)
node proof/drive.mjs 'ws://127.0.0.1:19309/api/ws?token=proof-token-a' approve
# 3. the browser proof (a Hermes checkout at v0.23.4 with node_modules; a pass-through proxy because a headless browser's Origin header is refused)
HERMES_DESKTOP=<checkout>/apps/desktop node scripts/ws-proxy.mjs '19401=ws://127.0.0.1:19309/api/ws?token=proof-token-a' '19402=ws://127.0.0.1:19310/api/ws?token=proof-token-b' &
WS_A=ws://127.0.0.1:19401/api/ws WS_B=ws://127.0.0.1:19402/api/ws CHROME=<chrome> OLD_PLUGIN=releases/0.1.1/plugin.js sh scripts/shoot-live.sh <checkout> <out dir>
```

Four scenarios (`scripts/shoot-live.mjs`): the new plugin with the app's focused chat on the OTHER connection and no directive (one card per chat, native hidden); Approve on
the chat of connection A and Reject on the chat of connection B (afterwards the runtimes' own logs show `choice=once` + the write on A, `choice=deny` + no write on B); no
plugin (the native card as today); release 0.1.1 in the same state (its card has no buttons, and A's log shows `approval.pending` for B's chat id `not in memory`).

## v1.0.3 seats: previews called through `tool_call` (0.1.14)

A seat with `tool_search` on (RJ's, Dec 19) has the model call the Estie tools through the `tool_call` bridge. What the member runtime then really sends, captured
from `estmere-member:v103-0d1146454-r2` (Hermes v1.0.3) with `ESTMERE_PROOF_BRIDGE=1` (`=batch`: two previews in one `tool_call`) and `config-bridge.yaml`:

```sh
docker run -d --name proof-bridge ... -e ESTMERE_PROOF_FIXTURE=set-ar-mixed -e ESTMERE_PROOF_BRIDGE=1 -e ESTMERE_PROOF_CONFIG=config-bridge.yaml -p 127.0.0.1:19413:9119 ... <v103 image> /proof/run.sh
node proof/capture-events.mjs 'ws://127.0.0.1:19413/api/ws?token=<throwaway>' out.json   # approves the preview if asked, denies the write
```

- The live `tool.complete` names the preview tool itself (Hermes unwraps `tool_call`, each entry of a batch too) and carries the raw gateway envelope, not the
  `<untrusted_tool_result>` block the model sees. Saved as `tests/fixtures/events-v103/`.
- `session.events.since` without the runtime's `replay_epoch` answers `snapshot_required` with no events; 0.1.14 asks once more with the epoch it returned.
- The fake MCP's `readOnlyHint` is not honoured on v1.0.3, so the runtime asks before the preview too; the capture script approves that one.

## Double cards (0.1.15)

What a member runtime really asks for a carded Double write, captured from `estmere-member:v103-0d1146454-r2` (the image RJ's seat runs) with the managed
`mcp_cards` wording of template 0.9.49 (`config-double.yaml`) and a fake Double server holding SYNTHETIC people and clients (`double-fakes.py`; the ids of RJ's
Dec 20 `update_end_close` call are kept, so that write's arguments are his byte for byte). The model calls Double through the `tool_call` bridge, reads first,
then the write; the capture approves the reads and DENIES every write (the fake logs no `WRITE called`).

```sh
mkdir -p /tmp/estmere-double-proof && cp proof/double-fakes.py proof/run.sh proof/config-double.yaml proof/capture-double.mjs /tmp/estmere-double-proof/
docker run -d --name proof-double --user 10000:10000 --tmpfs /opt/data:uid=10000,gid=10000,mode=0755 -v /tmp/estmere-double-proof:/proof:ro \
  -e HERMES_HOME=/opt/data/lead -e ESTMERE_PROOF_FAKES=double-fakes.py -e ESTMERE_PROOF_CONFIG=config-double.yaml -e HERMES_DASHBOARD_SESSION_TOKEN=<throwaway> \
  -p 127.0.0.1:19421:9119 --entrypoint sh <v103 image> /proof/run.sh
node /tmp/estmere-double-proof/capture-double.mjs 'ws://127.0.0.1:19421/api/ws?token=<throwaway>' out     # one chat per scenario
node proof/double-fixtures.mjs out tests/fixtures/double
```

- The native card for RJ's call says only `Double wants to make a change: change a month-end close's status.` and `Also sent: endCloseId, preparer, reviewer`.
- Live `tool.start` / `tool.complete` name the inner Double tool (Hermes unwraps `tool_call`) and carry the raw `{"result": "<json>"}` envelope.
- `update_end_close_cold` is the same write with no read before it: the card is drawn with `(name not found)` / `(current not known)`.
