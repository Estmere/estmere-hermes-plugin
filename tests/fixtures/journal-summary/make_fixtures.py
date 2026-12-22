"""Real journal-summary preview results from estie-connector-gateway at 9e2be237c, for the Desktop plugin's tests (written to PLUGIN_FIXTURE_DIR)."""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path

from test_qbo_api import RJ, data, gw  # noqa: F401
from test_qbo_large_journal import BROOKENS, _stored_je, big_world, je_body, preview_one, run

from estie_connector_gateway import qbo_api

OUT = Path(os.environ["PLUGIN_FIXTURE_DIR"])


def keep(name, result):
    out = data(result)
    assert "change_set" in out and out["ledger_change_set"]["layout"] == "journal-summary", (name, result)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{name}.json").write_text(json.dumps(out, indent=1) + "\n")


def test_make(gw, monkeypatch):
    world = big_world()
    _stored_je(world, "901", 500)
    entry = _stored_je(world, "902", 500)
    lines = copy.deepcopy(entry["Line"])
    for line in lines[:60]:
        line["Description"] = line["Description"] + " (recoded)"
    for line in lines[100:104]:
        line["JournalEntryLineDetail"]["AccountRef"]["value"] = "1100"
    del lines[450:452]
    _stored_je(world, "903", 500)
    _stored_je(world, "904", 6)
    _stored_je(world, "905", 44)
    hard = je_body(42, doc="JN-LONG")
    hard["PrivateNote"] = "https://example.com/bank-reconciliation/" + "a" * 65
    unbalanced = je_body(500)
    unbalanced["Line"][499]["Amount"] = unbalanced["Line"][499]["Amount"] + 1
    project = je_body(500, project=True)
    project["CustomField"] = [{"DefinitionId": "1", "Name": "Batch", "Type": "StringType", "StringValue": "month-end-" + "z" * 60 + "-END"}]
    bodies = [je_body(n, doc=doc, start=k) for k, (doc, n) in enumerate(BROOKENS)]

    async def scenario(call, upload):
        t = gw.tokens[RJ]
        got = {}
        got["js-create-500"] = await preview_one(call, t, je_body(500))
        got["js-brookens-4"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "changes": [
            {"entity": "JournalEntry", "operation": "create", "body": b, "summary": f"Post {doc}"} for b, (doc, _n) in zip(bodies, BROOKENS)]})
        got["js-delete-500"] = await preview_one(call, t, {"Id": "901"}, operation="delete", summary="Delete the duplicate WIP entry")
        got["js-update-500"] = await preview_one(call, t, {"Id": "902", "Line": lines}, operation="update", summary="Recode the WIP memos")
        got["js-accounts-170"] = await preview_one(call, t, je_body(800, accounts=170))
        got["js-unbalanced"] = await preview_one(call, t, unbalanced)
        got["js-project-500"] = await preview_one(call, t, project)
        got["js-mixed-3"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "changes": [
            {"entity": "JournalEntry", "operation": "create", "body": je_body(300, doc="JN-BIG"), "summary": "Post the big one"},
            {"entity": "JournalEntry", "operation": "create", "body": je_body(6, doc="JN-SMALL"), "summary": "Post the small one"},
            {"entity": "JournalEntry", "operation": "delete", "body": {"Id": "903"}, "summary": "Delete the old WIP entry"}]})
        got["js-mixed-small-delete"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "changes": [
            {"entity": "JournalEntry", "operation": "create", "body": je_body(60, doc="JN-SIXTY"), "summary": "Post sixty lines"},
            {"entity": "JournalEntry", "operation": "delete", "body": {"Id": "904"}, "summary": "Delete the small WIP entry"}]})
        got["js-update-remove-all"] = await preview_one(call, t, {"Id": "905", "Line": []}, operation="update", summary="Clear the WIP entry")
        got["js-hard-wrap"] = await preview_one(call, t, hard)
        return got

    for name, result in run(gw, monkeypatch, scenario, world=world).items():
        keep(name, result)
