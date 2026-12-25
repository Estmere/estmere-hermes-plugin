"""Native approval texts whose Arguments block is cut the way Hermes core cuts it (1,200 characters, in the call's own argument order), for the plugin's tests.

The Arguments block is made by core's OWN `_format_trust_gate_arguments` (tools/mcp_tool_handlers.py at hermes-agent 8fc0374447, the version members run):
its source is read from that file and run as is, with core's own `agent.redact`. The rest of the text is the je-edit native card around it (core patch
0002/0003: the readable text, the tool line, the Gate line).

    python3 tests/fixtures/native/make_capped.py <hermes-agent checkout at 8fc0374447>

Writes bundle-10-*.native.json next to this file. Review round 2 of PR #20: with `change_set` first, a bundle's text fills the 1,200 characters and
`preview_id` is cut, so the approval names no preview.
"""

from __future__ import annotations

import ast
import json
import sys
from pathlib import Path
from typing import Any

core = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(core))
here = Path(__file__).resolve().parent
fixtures = here.parent

source = (core / "tools/mcp_tool_handlers.py").read_text()
tree = ast.parse(source)
wanted = {"_TRUST_GATE_ARGUMENTS_MAX_CHARS", "_TRUST_GATE_ARGUMENTS_TRUNCATION_MARKER", "_is_secret_argument_name", "_mask_secret_fields", "_format_trust_gate_arguments"}
nodes = [n for n in tree.body if (isinstance(n, ast.FunctionDef) and n.name in wanted)
         or (isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id in wanted for t in n.targets))]
assert len(nodes) == len(wanted), [getattr(n, "name", None) for n in nodes]
scope: dict[str, Any] = {"json": json, "Any": Any}
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(core / "tools/mcp_tool_handlers.py"), "exec"), scope)
fmt = scope["_format_trust_gate_arguments"]
assert scope["_TRUST_GATE_ARGUMENTS_MAX_CHARS"] == 1_200

template = json.loads((here / "je-edit.native.json").read_text())
je = json.loads((fixtures / "je-edit.json").read_text())
head = template["command"][: template["command"].index(je["change_set"])]
middle = template["command"][template["command"].index(je["change_set"]) + len(je["change_set"]): template["command"].index("Arguments:\n") + len("Arguments:\n")]


def native(text: str, args: dict[str, Any]) -> dict[str, Any]:
    return {**template, "command": head + text + middle + fmt(args)}


bundle = json.loads((fixtures / "rows-bundles/bundle-10.json").read_text())
s = bundle["sets"][1]
set2 = "\n".join(bundle["change_set"].split("\n")[s["first_line"] - 1: s["last_line"]])
SET2_ID = "7" * 32  # the id the tests give set 2's standalone preview

out = {
    "bundle-10-change-set-first": native(bundle["change_set"], {"change_set": bundle["change_set"], "preview_id": bundle["preview_id"]}),
    "bundle-10-preview-id-first": native(bundle["change_set"], {"preview_id": bundle["preview_id"], "change_set": bundle["change_set"]}),
    "bundle-10-set-2-change-set-first": native(set2, {"change_set": set2, "preview_id": SET2_ID}),
}
for name, value in out.items():
    (here / f"{name}.native.json").write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")
    args = value["command"][value["command"].index("Arguments:\n") + len("Arguments:\n"):]
    print(name, len(args), "preview_id named" if '"preview_id"' in args else "preview_id CUT", args.endswith("... [arguments truncated]"))
