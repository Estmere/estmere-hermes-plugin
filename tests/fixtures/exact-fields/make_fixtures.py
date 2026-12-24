"""Real small invoice previews (layout `full`) whose cards carry exact-field rows, from estie-connector-gateway at 874f20d04, for the Desktop plugin's tests.

A pytest file: copy it into a `git archive 874f20d04` copy of estie-connector-gateway/tests/ and run it with PLUGIN_FIXTURE_DIR=<out>
(see the estmere-desktop-plugin-live-proof skill). Writes <name>.json per preview.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from test_qbo_api import RJ, data, gw, preview, run_with  # noqa: F401

from estie_connector_gateway import qbo_api

OUT = Path(os.environ["PLUGIN_FIXTURE_DIR"])


def keep(name, result):
    out = data(result)
    assert "change_set" in out and out["ledger_change_set"]["layout"] == "full", (name, result)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{name}.json").write_text(json.dumps(out, indent=1) + "\n")
    return out


def test_make(gw, monkeypatch):
    update_body = {"Id": "700", "Line": [
        {"Id": "1", "Amount": 120.0, "Description": "Freight", "DetailType": "SalesItemLineDetail",
         "SalesItemLineDetail": {"ItemRef": {"value": "91"}, "Qty": 2, "UnitPrice": 60}}]}
    create_body = {"CustomerRef": {"value": "60"}, "TxnDate": "2026-10-07", "DueDate": "2026-11-06", "Line": [
        {"Amount": 240.0, "Description": "October freight", "DetailType": "SalesItemLineDetail",
         "SalesItemLineDetail": {"ItemRef": {"value": "90"}, "Qty": 2, "UnitPrice": 120}}]}

    async def scenario(rpc, call):
        t = gw.tokens[RJ]
        got = {}
        got["ef-invoice-update"] = await preview(call, t, "Invoice", "update", update_body, summary="Recode the freight line to Shipping Income")
        got["ef-invoice-create"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Invoice", "operation": "create", "body": create_body,
                                                                       "summary": "Bill the October freight"})
        got["ef-invoice-delete"] = await preview(call, t, "Invoice", "delete", {"Id": "700"}, summary="Delete the duplicate invoice")
        return got

    results = run_with(gw, monkeypatch, scenario)
    for name, result in results.items():
        keep(name, result)
