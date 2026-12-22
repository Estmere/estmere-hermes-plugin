"""Real entry-summary preview results (with review_files) from estie-connector-gateway at 8f1fe6d34, for the Desktop plugin's tests.

A pytest file: copy it into a `git archive 8f1fe6d34` copy of estie-connector-gateway/tests/ and run it with PLUGIN_FIXTURE_DIR=<out>
(see the estmere-desktop-plugin-live-proof skill). Writes <name>.json per preview, plus the real review CSV of es-bill-create.
"""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path

from test_qbo_api import RJ, data, gw, preview, run_with  # noqa: F401
from test_qbo_entry_summary import expense_lines
from test_qbo_large_journal import big_world, je_body

from estie_connector_gateway import file_fetch, qbo_api

OUT = Path(os.environ["PLUGIN_FIXTURE_DIR"])


def keep(name, result, layout="entry-summary"):
    out = data(result)
    assert "change_set" in out and out["ledger_change_set"]["layout"] == layout, (name, result)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{name}.json").write_text(json.dumps(out, indent=1) + "\n")
    return out


def sales_lines(n, start=0):
    return [{"Id": str(i + 1), "Amount": 1.20 + (i % 7), "Description": f"Sale {i}", "DetailType": "SalesItemLineDetail",
             "SalesItemLineDetail": {"ItemRef": {"value": "90"}}} for i in range(start, start + n)]


def test_make(gw, monkeypatch):
    # every preview keeps both of its review files staged (the real limit is 6 per person: the earliest previews' files would be let go)
    monkeypatch.setattr(file_fetch, "MAX_STAGED_PER_PRINCIPAL", 40)
    monkeypatch.setattr(file_fetch, "MAX_STAGED_TOTAL", 40)
    world = big_world()
    invoice = world.acme.store["Invoice"]["700"]
    invoice["Line"] = sales_lines(100)
    stored = copy.deepcopy(invoice)
    stored["Id"], stored["SyncToken"] = "702", "0"
    world.acme.store["Invoice"]["702"] = stored
    bill = {"VendorRef": {"value": "70"}, "TxnDate": "2026-10-05", "Line": expense_lines(100)}
    bill["Line"][0]["Description"] = "  =SUM(A1:A9)"
    updated = copy.deepcopy(stored["Line"])
    for line in updated[:50]:
        line["Amount"] = 3
    del updated[90:92]
    small_bill = {"VendorRef": {"value": "70"}, "TxnDate": "2026-10-06", "Line": expense_lines(3)}
    voided = copy.deepcopy(invoice)
    voided["Id"], voided["SyncToken"] = "703", "0"
    world.acme.store["Invoice"]["703"] = voided
    exact_bill = {"VendorRef": {"value": "70"}, "TxnDate": "2026-10-05", "DueDate": "2026-11-04", "Line": expense_lines(60)}
    for line in exact_bill["Line"]:
        line["AccountBasedExpenseLineDetail"]["BillableStatus"] = "NotBillable"
    subtotal_lines = [{k: v for k, v in line.items() if k != "Id"} for line in sales_lines(45)]
    subtotal_lines.insert(20, {"Amount": 60.0, "DetailType": "SubTotalLineDetail", "SubTotalLineDetail": {}})

    async def scenario(rpc, call, download):
        t = gw.tokens[RJ]
        got = {}
        got["es-bill-create"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Bill", "operation": "create", "body": bill,
                                                                    "summary": "Post the expense bill"})
        got["es-invoice-create"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Invoice", "operation": "create",
                                                                       "body": {"CustomerRef": {"value": "60"}, "TxnDate": "2026-10-07",
                                                                                "Line": [{k: v for k, v in line.items() if k != "Id"} for line in sales_lines(60)]},
                                                                       "summary": "Bill the October work"})
        got["es-invoice-update"] = await preview(call, t, "Invoice", "update", {"Id": "702", "Line": updated}, summary="Reprice the first fifty lines")
        got["es-invoice-delete"] = await preview(call, t, "Invoice", "delete", {"Id": "700"}, summary="Delete the duplicate invoice")
        got["es-rollover-130"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Bill", "operation": "create",
                                                                     "body": {"VendorRef": {"value": "70"}, "TxnDate": "2026-10-05", "Line": expense_lines(130, 130)},
                                                                     "summary": "Post the expenses"})
        got["es-mixed-3"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "changes": [
            {"entity": "Bill", "operation": "create", "summary": "Post the expense bill", "body": bill},
            {"entity": "JournalEntry", "operation": "create", "summary": "Post the journal", "body": je_body(300, doc="JN-BIG")},
            {"entity": "Bill", "operation": "create", "summary": "Post the small bill", "body": small_bill}]})
        got["es-bill-exact"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Bill", "operation": "create", "body": exact_bill,
                                                                   "summary": "Post the billable expenses"})
        got["es-invoice-void"] = await preview(call, t, "Invoice", "void", {"Id": "703"}, summary="Void the wrong invoice")
        got["es-invoice-subtotal"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Invoice", "operation": "create",
                                                                         "body": {"CustomerRef": {"value": "60"}, "TxnDate": "2026-10-07", "Line": subtotal_lines},
                                                                         "summary": "Bill the phased work"})
        got["es-journal-500"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "JournalEntry", "operation": "create", "body": je_body(500),
                                                                    "summary": "Post the month-end adjustments"})
        files = data(got["es-bill-create"])["review_files"]
        status, _headers, blob = await download(t, files["csv"]["fetch_id"])
        assert status == 200
        (OUT / "es-bill-create.csv").parent.mkdir(parents=True, exist_ok=True)
        (OUT / "es-bill-create.csv").write_bytes(blob)
        return got

    results = run_with(gw, monkeypatch, scenario, world=world, fetch=True, with_download=True)
    for name, result in results.items():
        out = keep(name, result, "journal-summary" if name == "es-journal-500" else "entry-summary")
        assert "review_files" in out, name
