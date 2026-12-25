"""Real small invoice previews (layout `full`) whose cards carry exact-field rows, from estie-connector-gateway at 874f20d04 (the Transfer and BillPayment previews: at 9200b6b87), for the Desktop plugin's tests.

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

    # A deposit: one line deposits a customer payment (LinkedTxn), one is a direct deposit line from a customer (DepositLineDetail.Entity). The card's
    # lines table prints '-' for both; only the exact-field rows say what each line links to.
    from test_qbo_api import FakeWorld
    world = FakeWorld()
    world.acme.store["Account"]["41"] = {"Id": "41", "AcctNum": "1010", "Name": "Operating", "FullyQualifiedName": "Operating", "Active": True}
    world.acme.store["Transfer"] = {}
    world.acme.store["BillPayment"] = {}
    world.acme.store["Bill"]["611"] = {"Id": "611", "SyncToken": "0", "TxnDate": "2026-09-01", "VendorRef": {"value": "70"}, "TotalAmt": 100.0, "Balance": 100.0, "Line": []}
    deposit_body = {"TxnDate": "2026-10-01", "DepositToAccountRef": {"value": "41"}, "Line": [
        {"Amount": 120.0, "LinkedTxn": [{"TxnId": "800", "TxnType": "Payment", "TxnLineId": "0"}]},
        {"Amount": 35.0, "DetailType": "DepositLineDetail", "DepositLineDetail": {"AccountRef": {"value": "21"}, "CheckNum": "1042", "Entity": {"type": "Customer", "value": "60"}}}]}

    async def scenario(rpc, call):
        t = gw.tokens[RJ]
        got = {}
        got["ef-deposit-create"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Deposit", "operation": "create", "body": deposit_body,
                                                                       "summary": "Deposit the October payment and the refund"})
        got["ef-invoice-update"] = await preview(call, t, "Invoice", "update", update_body, summary="Recode the freight line to Shipping Income")
        got["ef-invoice-create"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Invoice", "operation": "create", "body": create_body,
                                                                       "summary": "Bill the October freight"})
        got["ef-invoice-delete"] = await preview(call, t, "Invoice", "delete", {"Id": "700"}, summary="Delete the duplicate invoice")
        # the review of c141258: the main change of these cards (an amount, a bank account) sits in WHAT THIS SETS and must never be folded
        got["ef-transfer-create"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "Transfer", "operation": "create", "summary": "Move cash",
                                                                        "body": {"TxnDate": "2026-10-02", "Amount": 1234.5, "FromAccountRef": {"value": "11"},
                                                                                 "ToAccountRef": {"value": "31"}, "PrivateNote": "sweep"}})
        got["ef-billpayment-create"] = await call(t, qbo_api.TOOL_PREVIEW, {"client": "Acme Co", "entity": "BillPayment", "operation": "create", "summary": "Pay the freight bill",
                                                                           "body": {"TxnDate": "2026-10-03", "VendorRef": {"value": "70"}, "PayType": "Check", "TotalAmt": 100.0,
                                                                                    "CheckPayment": {"BankAccountRef": {"value": "41"}},
                                                                                    "Line": [{"Amount": 100.0, "LinkedTxn": [{"TxnId": "611", "TxnType": "Bill"}]}]}})
        return got

    results = run_with(gw, monkeypatch, scenario, world=world)
    for name, result in results.items():
        keep(name, result)
