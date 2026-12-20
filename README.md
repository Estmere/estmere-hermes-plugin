# estmere-hermes-plugin

The Estmere plugin for [Hermes Desktop](https://hermes-agent.nousresearch.com/): **one plugin for everybody**, features added over time. It is a single ESM file, `plugin.js`, that Hermes Desktop loads from
`$HERMES_HOME/desktop-plugins/estmere/plugin.js` and hot-reloads when the file changes.

This repository holds only the plugin source, its build, its tests and signed releases. No client data, no credentials, no server addresses: the tests use synthetic data (a fake company, fake ids).

## Features

| feature | what it does |
|---|---|
| `qbo-change-sets` | **One card, and it is the approval.** When Hermes asks for the yes on a QuickBooks change (`estmere_qbo_api_write`), the plugin draws the change set the way the Ledger app does (green new/changed lines, red lines as they are now, totals and a Balanced badge, the reason, the fingerprint) **above the composer of that chat**, with Approve / Reject, and hides the native approval card for the same request. A set of 2 to 25 changes is one card you flip through (1 of N); deletes and voids are drawn in red. Nothing depends on what the assistant writes. |
| `double-cards` | **Double approvals in words** (0.1.15). When Hermes asks for the yes on a Double write that keeps a card (`update_end_close`, `add_question`, `create_client`, `create_user`, `exclude_bank_feed_transactions`, and every other carded `mcp__double__*` write), the plugin draws one card above that chat's composer: what happens in a sentence ("Make Riley Owner the preparer and reviewer on Acme Painting LLC's November 2026 close in Double."), the client and month, each changed field as **before → after with people's names**, every other argument in words, and the exact call (ids) in a collapsed **Exact call (ids)** section; Approve / Reject answer the native approval, which is hidden for that request (same rules as the QuickBooks card). The call comes only from the pending approval's own text (arguments cut off = not drawn, the native card stays). **Names** come from what Double returned to read tools in this Desktop (live `tool.complete` of `get_end_close`, `list_users`, `list_clients`, `list_tasks`, ... in any chat, and the chat's own replay when its composer opens): a Desktop plugin cannot call a tool, so an id no read has named shows as `user 31137 (name not found)` and a close nobody read shows `(current not known)` as its before. Never blocks the card. |
| `hide-this-device` | **Members see only their server.** While a non-local connection exists and the window is not on This device, the "This device" (local backend) entries are hidden from the sidebar rail, the statusbar machine picker, the Sessions "Gateway & profile" grouping and the terminal "New terminal on" menu. On This device, one notice names the server with a **Switch to …** button (`host.ensureAgent`; nothing switches without the click). Desktop v0.23.4 has no plugin surface for this, so it is a `display: none` stylesheet keyed to the app's own `data-*` attributes for the local connection (selectors and their sources: `src/features/hide-this-device/model.js`). Fail-safe: no server, no registry, or unknown markup = nothing hidden (logged once). Settings → Machines still lists This device. **Who keeps This device:** anyone with a connection whose URL host is on `KEEP_THIS_DEVICE_HOSTS` in `src/features/hide-this-device/model.js` (exact host, case-insensitive; today `rj-ai.estmere.com`, `sebastian-ai.estmere.com`) sees no change at all. To add a person: add their seat host (e.g. `stephen-ai.estmere.com`) to that list, add it to the list test in `tests/unit/this-device.test.mjs`, PR, then release a new version (docs/RELEASING.md). Rig: `sh scripts/shoot-machines.sh <hermes checkout v0.23.4> <out>`. |

### How the QuickBooks card works, and stays honest

* **It is keyed to the chat it sits above.** The app tells the `composer.top` contribution which chat that composer belongs to; the card asks Hermes about *that* chat (`approval.pending {session_id}`) and answers *that* chat (`approval.respond {session_id, request_id, choice, all: false}`), never the focused or active chat. With two connections open it asks the active gateway first and, when that gateway does not hold the chat (`session-scoped RPC rejected ... not in memory`), finds the connection that does (`host.profileRoutes` / `host.requestProfile`), remembers it, and answers there and only there. A chat no connection holds gets no card and no buttons, and is asked again only on a back-off (4 s, 15 s, 60 s).
* **It draws only what the Estie gateway returned** for `estmere_qbo_api_preview`, read from the `tool.complete` event of that chat (or, for a chat opened late, from the server's own replay `session.events.since`), keyed by the gateway's `preview_id`. The assistant's text decides nothing: the `::estmere-changeset{…}` line is a harmless fallback that renders as one line (and turns red if the fingerprint it names is not the gateway's); it never draws a second card.
* **It takes over only an approval it can vouch for.** The pending approval's text must contain the gateway's exact text for exactly one preview of that chat (the approval is held to that text byte for byte by the gateway, ADR-0067 rule 6), the drawing must agree with that text (every account and amount drawn is in it), and nothing may be too large to draw (rule 10: the card shows every field the request sets). Otherwise the card does not appear and the native card, which shows the whole text, stays on screen with a one-line note.
* **Hiding the native card** is a `<style>` rule keyed to the request, `[data-slot="tool-approval-card"][data-request-id="<id>"] {display: none}`, plus `display: none` on the stack frame when every card in it is taken over. It only changes `display`: the native card is still in the page, still answers its keys, and comes back the moment the Estmere card releases the request (a failed answer, the plugin unloading, an unmounted composer). If a Desktop update renames those attributes, the native card simply stays visible beside the Estmere card (two cards, both working) until this file is updated. No Desktop change is needed.
* **Approve / Reject** send exactly what the native card's own fallback sends, once, only after a click on the card, only for a request that is pending now (nothing is queued), never `all: true`, `session` or `always`. A failed answer shows the reason and brings the native card back.
* Every string from QuickBooks is escaped (hidden and bidirectional characters become visible `\uXXXX` escapes) and drawn with `createElement`, never `innerHTML`.
* A set is **one** native approval: one decision covers all of its changes (`SCHEMA-batch.md` in the Estmere platform repo is the contract).
* **The same change on many entries is one table** (0.1.5, `qbo-change-set/4`): when every entry of a set gets the same change (today: a line account A -> B, nothing else), the gateway says the change once and lists one row per entry, so 25 fit on one card. The plugin draws it as one table (the change once, a row per entry with its own fingerprint, the total moved, Approve all N / Reject all N), and only when the payload, rebuilt line for line into the gateway's text with Python's own wrapping, **is** that text. A layout it does not know, or any difference, is the native card.
* **Two more one-table cards** (0.1.6, `qbo-change-set/4` layouts `apply-payments` and `link-customer`): customer payments applied to open invoices (a row per payment with what stays unapplied, a row per invoice with its open balance before, the amount applied and the open balance after, then the total applied, invoices closed in full and unapplied left), and bill/expense lines linked to a customer/job (a row per entry: vendor, the linked lines, customer before -> after, the billable status that stays, the amount linked). Same rule: drawn only when the payload, rebuilt line for line, is the gateway's text; each invoice row must also add up.

## Install and update

* **A Mac:** [docs/INSTALL-MAC.md](docs/INSTALL-MAC.md).
* **Updates for Mac and Windows:** [docs/UPDATES.md](docs/UPDATES.md): a small signed-release updater (`updater/`, Go, standard library only) that verifies an ed25519 signature before it replaces `plugin.js`.
* **Making a release:** [docs/RELEASING.md](docs/RELEASING.md) (engineering prepares, RJ's Mac signs with Touch ID). One-time key setup: [docs/SIGNING.md](docs/SIGNING.md). The release private key is made on a maintainer's own machine and is never in this repository or on any server.

## Develop

```sh
npm test                  # unit tests (Node, no dependencies): model, store (incl. two connections), release signing
node build.mjs            # concatenate src/ into plugin.js (the same sources always give the same bytes)
(cd updater && go test ./...)

# against a Hermes Desktop checkout at v0.23.4 (the version members run), with node_modules installed:
sh scripts/test-in-hermes.sh <hermes checkout>   # the plugin through the app's real runtime loader, real composer.top slot, real native approval stack, two connections
# the live proof (two real member runtimes, screenshots): see proof/README.md and scripts/shoot-live.sh
```

`tests/fixtures/` are `estmere_qbo_api_preview` results made by the gateway's own code from fake data (`make_fixtures.py` lives in the platform repo); `tests/fixtures/native/` is the text Hermes's own approval card shows
for each (core patches 0001 to 0003).

`plugin.js` at the root is the build output, committed so Hermes's *Install from Git* (and a plain copy) work. Release builds are made by `release/sign.mjs`.
