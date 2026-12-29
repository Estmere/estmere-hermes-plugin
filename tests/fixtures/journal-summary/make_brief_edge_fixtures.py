"""Edge-case `brief` previews made with estie-connector-gateway's own formatter (qbo_changeset.compose / render_batch / summary_card_payload) and synthetic
data, for the Desktop plugin's tests. Cases from the 0.1.34 review: an account label hard-wrapped inside a word at the 40-column table edge, a long header
path whose wrapped value continues with `Name: ...`, and an unbalanced small entry.

Run: GATEWAY_DIR=<estie-connector-gateway> PLUGIN_FIXTURE_DIR=<out> python3 make_brief_edge_fixtures.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.environ["GATEWAY_DIR"])
from estie_connector_gateway import qbo_changeset as cs  # noqa: E402

OUT = Path(os.environ["PLUGIN_FIXTURE_DIR"])
DATE = "2026-12-29"
LONG_ACCOUNT = "6000 ConstructionOverhead:EquipmentMaintenance:SpecializedToolRepairs"
SHORT_ACCOUNT = "6000 Equipment repairs"
CREDIT_ACCOUNT = "2000 Accrued expenses"


def entry(i, *, debit_name=SHORT_ACCOUNT, extra=None, unbalanced=False, first=None):
    body = {"TxnDate": DATE, "DocNumber": f"JE-{i:02}", "Line": [
        {"DetailType": "JournalEntryLineDetail", "Amount": (first[k] if first and k < 2 else 11 if unbalanced and k == 0 else 10),
         "JournalEntryLineDetail": {"AccountRef": {"value": "12" if k % 2 == 0 else "34"}, "PostingType": "Debit" if k % 2 == 0 else "Credit"}}
        for k in range(36)]}
    body.update(extra or {})
    return cs.compose(client={"name": "Synthetic client", "slug": "synthetic"}, realm_id="1001", company="Synthetic client", entity="JournalEntry",
                      operation="create", summary="Month-end accrual for equipment repairs.", before=None, body=body, after=body,
                      names={("Account", "12"): debit_name, ("Account", "34"): CREDIT_ACCOUNT}, closing_date=None,
                      txn_dates={"before": None, "after": DATE}, summarize_small=True)


def keep(name, items):
    batch = cs.compose_batch(items)
    text = cs.render_batch(batch)
    preview_id = f"{name.replace('-', '')[:24]:0<24}"
    ledger = cs.summary_card_payload(batch, preview_id=preview_id, text_digest=cs.digest(text))
    assert ledger.get("brief") is True and ledger["layout"] == "journal-summary", name
    OUT.mkdir(parents=True, exist_ok=True)
    out = {"operation": "preview", "preview_id": preview_id, "change_set": text, "fingerprint": cs.set_fingerprint(batch), "count": len(items), "ledger_change_set": ledger}
    (OUT / f"{name}.json").write_text(json.dumps(out, indent=1) + "\n")
    return text


text = keep("brief-hard-wrap-account", [entry(i, debit_name=LONG_ACCOUNT) for i in range(18)])
assert "SpecializedToolRepairs" in text and any(len(line) == 76 and line.startswith("6000 ConstructionOverhead") for line in text.splitlines())
preface = "Repair costs were already approved as part of"
text = keep("brief-long-path-colon", [entry(i, extra={"CustomField": [{"StringValue": f"{preface} Scope: replacement equipment for the south yard."}]}) for i in range(18)])
assert any(line.startswith("Scope: ") for line in text.splitlines()), "the long path's value must wrap onto a line starting `Scope: `"
text = keep("brief-unbalanced", [entry(i, unbalanced=(i == 0)) for i in range(18)])
assert "do not match; QuickBooks will refuse this entry" in " ".join(text.split())
# review round 2: debits 10,001.00 and credits 9,999.00 make the warning's first line exactly 76 columns, so the drawn value keeps a line break
text = keep("brief-unbalanced-full-width", [entry(i, first=(10001 - 170, 9999 - 170) if i == 0 else None) for i in range(18)])
assert any(line.startswith("WARNING: Debits 10,001.00") and len(line) == 76 for line in text.splitlines()), "the warning's first line must fill 76 columns"
