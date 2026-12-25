"""Real record-rows, entry-rows, apply-ar (items: []) and bundle previews from estie-connector-gateway at 9200b6b87 (branch estmere/qbo-bundles), for the
Desktop plugin's tests.

A pytest file: copy it into a `git archive 9200b6b87` copy of estie-connector-gateway/tests/ and run it with PLUGIN_FIXTURE_DIR=<out>
(see the estmere-desktop-plugin-live-proof skill). Writes <name>.json per preview (the gateway's `data`, as the tool result carries it).
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from test_qbo_api import RJ, data, gw, run_with  # noqa: F401  (gw is a fixture)
from test_qbo_bulk_cards import redate, removal, seed_invoices, seed_payments, true_up, world_of
from test_qbo_bundles import card_lines, preview_sets, round_of_work
from test_qbo_compact_ar_customer import recompute_ar
from test_qbo_entry_rows import amount_fix, new_invoice, raised, seed_receipts
from test_qbo_large_journal import BigQbo, je_body
from test_qbo_uniform import preview_set

OUT = Path(os.environ["PLUGIN_FIXTURE_DIR"])


def keep(name, result, layout):
    assert result["outcome"] == "success", (name, result.get("reason"), result.get("set_lines"), result.get("message"))
    out = data(result)
    assert out["ledger_change_set"]["layout"] == layout, (name, out["ledger_change_set"]["layout"])
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{name}.json").write_text(json.dumps(out, indent=1) + "\n")
    return out


def one_set(gw, monkeypatch, qbo, changes):
    async def scenario(rpc, call):
        return await preview_set(call, gw.tokens[RJ], changes)

    return run_with(gw, monkeypatch, scenario, world=world_of(qbo))


def sets_of(gw, monkeypatch, qbo, sets):
    async def scenario(rpc, call):
        return await preview_sets(call, gw.tokens[RJ], sets)

    return run_with(gw, monkeypatch, scenario, world=world_of(qbo))


def test_record_rows(gw, monkeypatch):
    qbo = BigQbo()
    ids = seed_invoices(qbo, 60)
    keep("rr-invoice-deletes-60", one_set(gw, monkeypatch, qbo, [removal("Invoice", i) for i in ids]), "record-rows")
    qbo = BigQbo()
    ids = seed_invoices(qbo, 60)
    keep("rr-invoice-redates-60", one_set(gw, monkeypatch, qbo, [redate(i) for i in ids]), "record-rows")
    qbo = BigQbo()
    changes = [removal("Invoice", i) for i in seed_invoices(qbo, 25)] + [removal("Payment", i) for i in seed_payments(qbo, 25)]
    for k in range(10):
        entry = {**true_up(str(800 + k), 6, 1, first_link=61000 + k), "DocNumber": f"RJ-{k}"}
        qbo.store["JournalEntry"][entry["Id"]] = entry
        changes.append(removal("JournalEntry", entry["Id"]))
    keep("rr-mixed-deletes-60", one_set(gw, monkeypatch, qbo, changes), "record-rows")
    qbo = BigQbo()
    ids = seed_invoices(qbo, 40)
    keep("rr-delete-and-void-40", one_set(gw, monkeypatch, qbo, [removal("Invoice", i, operation="void" if k % 2 else "delete") for k, i in enumerate(ids)]),
         "record-rows")


def test_entry_rows(gw, monkeypatch):
    qbo = BigQbo()
    ids = seed_invoices(qbo, 60)
    keep("er-invoice-amounts-60", one_set(gw, monkeypatch, qbo, [amount_fix(qbo.store["Invoice"][i], summary=f"Amount to job {n}") for n, i in enumerate(ids)]),
         "entry-rows")
    qbo = BigQbo()
    keep("er-invoice-creates-60", one_set(gw, monkeypatch, qbo, [new_invoice(n) for n in range(60)]), "entry-rows")
    qbo = BigQbo()
    changes = []
    for n in range(40):
        body = je_body(6 + 2 * (n % 4), accounts=4, doc=f"RB-{n:03d}", project=True)
        changes.append({"entity": "JournalEntry", "operation": "create", "summary": f"Rebuild entry {n}", "body": body})
    keep("er-journal-creates-40", one_set(gw, monkeypatch, qbo, changes), "entry-rows")
    qbo = BigQbo()
    receipts = seed_receipts(qbo, 27)
    body = je_body(54, accounts=2, doc="OPENING")
    for n, line in enumerate(body["Line"]):
        line["Id"] = str(n)
    qbo.store["JournalEntry"]["9500"] = {"Id": "9500", "SyncToken": "0", **body}
    changes = [{"entity": "Deposit", "operation": "create", "summary": "$0 deposit against the opening entry",
                "body": {"TxnDate": "2026-08-01", "DepositToAccountRef": {"value": "1003"}, "PrivateNote": f"clears payment {p['Id']}",
                         "Line": [{"Amount": 500.0, "LinkedTxn": [{"TxnId": p["Id"], "TxnType": "Payment", "TxnLineId": "0"}]},
                                  {"Amount": -500.0, "LinkedTxn": [{"TxnId": "9500", "TxnType": "JournalEntry", "TxnLineId": str(2 * n + 1)}]}]}}
               for n, p in enumerate(receipts)]
    keep("er-deposits-27", one_set(gw, monkeypatch, qbo, changes), "entry-rows")


def test_apply_ar_without_items(gw, monkeypatch):
    qbo = BigQbo()
    qbo.after_post = recompute_ar
    out = keep("ar-raised-60", one_set(gw, monkeypatch, qbo, [raised(p) for p in seed_receipts(qbo, 60)]), "apply-ar")
    assert out["ledger_change_set"]["items"] == [], "the 60-payment card should be sent with items: []"
    qbo = BigQbo()
    qbo.after_post = recompute_ar
    out = keep("ar-raised-20", one_set(gw, monkeypatch, qbo, [raised(p) for p in seed_receipts(qbo, 20)]), "apply-ar")
    assert out["ledger_change_set"]["items"], "the 20-payment card keeps its rows"


def test_bundles(gw, monkeypatch):
    # refused as a whole, never cut (9200b6b87): the tool result the chat gets for a bundle over the card, kept whole (outcome, reason, fit_sets, set_lines)
    qbo = BigQbo()
    refused = sets_of(gw, monkeypatch, qbo, round_of_work(qbo))
    assert refused["outcome"] != "success" and refused["reason"] == "bundle_too_large_to_show" and "preview_id" not in json.dumps(refused), refused
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "bundle-refused-300.json").write_text(json.dumps(refused, indent=1) + "\n")
    qbo = BigQbo()
    card_lines(monkeypatch, 600)  # the 300-line card of today refuses it (bundle-refused-300 below)
    keep("bundle-4", sets_of(gw, monkeypatch, qbo, round_of_work(qbo)), "bundle")
    # ten sets of every kind, on the 600-line card Estmere's own Hermes patch is raising to
    card_lines(monkeypatch, 600)
    qbo = BigQbo()
    inv = seed_invoices(qbo, 120)
    payments = seed_receipts(qbo, 12)
    qbo.after_post = recompute_ar
    # each page is the set's own card (9200b6b87): sets large enough to take their compact layout alone, and two small full-layout sets
    sets = [
        [removal("Invoice", i, "Delete the superseded invoice") for i in inv[0:12]],
        [redate(i) for i in inv[12:32]],
        [amount_fix(qbo.store["Invoice"][i]) for i in inv[32:52]],
        [redate(i) for i in inv[52:54]],
        [raised(p) for p in payments],
        [redate(inv[54])],
        [removal("Invoice", i) for i in inv[55:70]],
        [redate(i) for i in inv[70:90]],
        [amount_fix(qbo.store["Invoice"][inv[90]])],
        [removal("Invoice", i, operation="void") for i in inv[91:103]],
    ]
    keep("bundle-10", sets_of(gw, monkeypatch, qbo, sets), "bundle")
    # the same ten sets with three journal-entry deletes first: alone, that set takes the short journal summary (`brief`), which this plugin does not draw
    # yet, so the whole bundle is the native card (a negative fixture)
    qbo = BigQbo()
    for ident, n, links in (("901", 40, 6), ("902", 12, 0), ("903", 8, 0)):
        qbo.store["JournalEntry"][ident] = true_up(ident, n, links, first_link=60000 + 1000 * int(ident[-1]))
    seed_invoices(qbo, 120)  # the same invoices and payments as above (the seeds are deterministic), so the other nine sets are unchanged
    seed_receipts(qbo, 12)
    qbo.after_post = recompute_ar
    sets[0] = [removal("JournalEntry", i, "Delete the superseded true-up") for i in ("901", "902", "903")]
    out = keep("bundle-brief-10", sets_of(gw, monkeypatch, qbo, sets), "bundle")
    assert out["sets"][0]["ledger_change_set"].get("brief") is True

