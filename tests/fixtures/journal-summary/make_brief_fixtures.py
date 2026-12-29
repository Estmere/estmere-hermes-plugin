"""Real `brief` journal-summary previews (small journal entries summarized so the set fits one card) from estie-connector-gateway, for the Desktop
plugin's tests. Synthetic data only (the gateway's own fake QuickBooks).

A pytest file: copy it into a copy of estie-connector-gateway/tests/ at the gateway commit named in the fixture README and run it with
PLUGIN_FIXTURE_DIR=<out>. Writes <name>.json per preview (the gateway's `data`, as the tool result carries it).
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from test_qbo_api import RJ, data, gw, run_with  # noqa: F401  (gw is a fixture)
from test_qbo_bulk_cards import removal, small_journals, true_up, world_of
from test_qbo_large_journal import BigQbo, je_body
from test_qbo_uniform import preview_set

OUT = Path(os.environ["PLUGIN_FIXTURE_DIR"])


def keep(name, result):
    assert result["outcome"] == "success", (name, result.get("reason"), result.get("fit_count"))
    out = data(result)
    card = out["ledger_change_set"]
    assert card["layout"] == "journal-summary" and card.get("brief") is True, (name, card.get("layout"), card.get("brief"))
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{name}.json").write_text(json.dumps(out, indent=1) + "\n")
    return out


def one_set(gw, monkeypatch, qbo, changes):
    async def scenario(rpc, call):
        return await preview_set(call, gw.tokens[RJ], changes)

    return run_with(gw, monkeypatch, scenario, world=world_of(qbo))


def test_make_brief(gw, monkeypatch):
    # 15 small creates with header fields (Adjustment, PrivateNote) and a ProjectRef on lines: the gateway's own "small journals" case
    keep("brief-creates-15", one_set(gw, monkeypatch, BigQbo(), small_journals(15)))
    # three small deletes of linked true-ups (DELETE banner, header facts, a WARNING per entry)
    qbo = BigQbo()
    changes = []
    for k, n in enumerate((40, 12, 9)):
        entry = true_up(str(901 + k), n, 2 + k, first_link=61000 + 10 * k)
        qbo.store["JournalEntry"][entry["Id"]] = entry
        changes.append(removal("JournalEntry", entry["Id"], summary="Delete the superseded true-up"))
    changes += [{"entity": "JournalEntry", "operation": "create", "summary": "Post the replacement true-up", "body": je_body(8 + 2 * k, doc=f"TU-NEW-{k}", start=k)}
                for k in range(12)]
    keep("brief-mixed-deletes-creates", one_set(gw, monkeypatch, qbo, changes))
    # one large entry (its own account tables) among small creates: summaries and brief blocks in one set
    big = [{"entity": "JournalEntry", "operation": "create", "summary": "Post the month-end adjustments", "body": je_body(300, doc="JN-BIG")}]
    keep("brief-with-large", one_set(gw, monkeypatch, BigQbo(), big + small_journals(14)))
