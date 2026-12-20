#!/usr/bin/env python3
"""Fakes for the Double-card proof, stdlib only. NOT Double, NOT a real model: they let the REAL member runtime (same image, same plain approval card, same
MCP trust gate) run the Double calls whose approval cards RJ found unreadable, without any credential and without touching Double.

  :18080  an OpenAI-compatible model. The user message names a scenario ("scenario: update_end_close"); the model then calls, through the tool_call bridge
          (as a seat with tool_search on does), the scenario's Double reads one by one and finally its write, with NO text before any call.
  :18082  a fake Double MCP server (streamable HTTP) with SYNTHETIC data (fake people, a fake client; the ids of RJ's Dec 20 call are kept so the write's
          arguments are byte for byte the ones he saw). Reads return Double's real result shapes; a write only logs "WRITE called".
"""
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG = open(os.environ.get("ESTMERE_PROOF_LOG", "/tmp/fakes.log"), "a", buffering=1)


def log(*a):
    LOG.write(time.strftime("%H:%M:%S ") + " ".join(str(x) for x in a) + "\n")


USERS = [
    {"id": 31137, "name": "Riley Owner", "email": "riley@example.com", "role": "superAdmin", "avatarUrl": None, "phoneNumber": None, "lastSeen": "Fri Dec 18 2026"},
    {"id": 38323, "name": "Erin Preparer", "email": "erin@example.com", "role": "practiceEmployee", "avatarUrl": None, "phoneNumber": None, "lastSeen": "Fri Dec 18 2026"},
    {"id": 31185, "name": "Morgan Manager", "email": "morgan@example.com", "role": "practiceAdmin", "avatarUrl": None, "phoneNumber": None, "lastSeen": "Fri Dec 18 2026"},
]
ASSIGNEES = {"preparer": {"userId": 38323, "userName": "Erin Preparer"}, "reviewer": {"userId": 38323, "userName": "Erin Preparer"}, "manager": {"userId": 31185, "userName": "Morgan Manager"}}
CLIENTS = [{"id": 83024, "name": "Acme Painting LLC", "platform": "qbo", "branchId": None, "archivedAt": None, "closeFrequency": "monthly", "assignees": ASSIGNEES}]
CLOSE = {"id": 3981219, "clientId": 83024, "monthDate": "11-2026", "yearMonth": "202611", "status": "waitingOnClient", "reason": None, **ASSIGNEES, "dueDate": "2026-12-15"}

READS = {
    "get_end_close": lambda a: CLOSE,
    "list_users": lambda a: {"users": USERS, "total": len(USERS)},
    "list_clients": lambda a: {"clients": CLIENTS, "total": len(CLIENTS)},
}

# scenario -> [(tool, args), ...]: the reads, then the write (last).
SCENARIOS = {
    "update_end_close": [("get_end_close", {"endCloseId": 3981219}), ("list_users", {}), ("list_clients", {}), ("update_end_close", {"endCloseId": 3981219, "preparer": 31137, "reviewer": 31137})],
    "add_question": [("list_clients", {}), ("add_question", {"clientId": 83024, "subject": "November bank statement", "message": "Could you upload the November statement for the operating account?"})],
    "create_client": [("list_users", {}), ("create_client", {"name": "Birch Builders LLC", "workflowType": "close_only", "preparer": 38323, "reviewer": 31137, "manager": 31185})],
    "create_user": [("list_clients", {}), ("create_user", {"name": "Jamie Newhire", "email": "jamie@example.com", "role": "Standard", "selectedAccounts": [83024]})],
    "exclude_bank_feed_transactions": [("list_clients", {}), ("exclude_bank_feed_transactions", {"clientId": 83024, "bankFeedTransactionIds": [5550101, 5550102, 5550103], "confirm": True})],
    "update_user": [("list_users", {}), ("update_user", {"userId": 38323, "role": "practiceAdmin"})],
    "delete_bank_feed_rule": [("list_clients", {}), ("delete_bank_feed_rule", {"clientId": 83024, "ruleIds": [77], "confirm": True})],
    # no read before the write: every id stays "(name not found)" and the card is still drawn
    "update_end_close_cold": [("update_end_close", {"endCloseId": 3981219, "preparer": 31137, "reviewer": 31137})],
}
WRITES = {steps[-1][0] for steps in SCENARIOS.values()}


# ---------------------------------------------------------------- model
def decide(body):
    messages = body.get("messages", [])
    scenario = None
    for m in messages:
        if m.get("role") == "user" and isinstance(m.get("content"), str) and "scenario:" in m["content"]:
            scenario = m["content"].split("scenario:", 1)[1].strip().split()[0]
    steps = SCENARIOS.get(scenario or "")
    if not steps:
        return {"text": "Unknown scenario."}
    done = sum(1 for m in messages if m.get("role") == "tool")
    if done >= len(steps):
        return {"text": "Done. That is everything the proof asks of me."}
    tool, args = steps[done]
    return {"tool": ("tool_call", {"calls": [{"name": f"mcp__double__{tool}", "arguments": args}]})}


class Model(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json"):
        raw = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"):
            return self._send(200, json.dumps({"object": "list", "data": [{"id": "mock-model", "object": "model"}]}))
        self._send(404, "{}")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        d = decide(body)
        log("model ->", json.dumps(d)[:200])
        cid = "chatcmpl-%d" % int(time.time() * 1000)
        msg = {"role": "assistant", "content": d.get("text")}
        finish = "stop"
        if "tool" in d:
            msg = {"role": "assistant", "content": None, "tool_calls": [{"id": "call_%d" % int(time.time() * 1000), "type": "function", "function": {"name": d["tool"][0], "arguments": json.dumps(d["tool"][1])}}]}
            finish = "tool_calls"
        usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        if not body.get("stream"):
            return self._send(200, json.dumps({"id": cid, "object": "chat.completion", "created": int(time.time()), "model": "mock-model", "choices": [{"index": 0, "message": msg, "finish_reason": finish}], "usage": usage}))
        delta = {"role": "assistant"}
        if "tool_calls" in msg:
            tc = msg["tool_calls"][0]
            delta["tool_calls"] = [{"index": 0, "id": tc["id"], "type": "function", "function": tc["function"]}]
        else:
            delta["content"] = msg["content"]
        chunks = ["data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": "mock-model", "choices": [{"index": 0, "delta": dl, "finish_reason": fin}]}) + "\n\n" for dl, fin in ((delta, None), ({}, finish))]
        chunks.append("data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": "mock-model", "choices": [], "usage": usage}) + "\n\n")
        chunks.append("data: [DONE]\n\n")
        self._send(200, "".join(chunks), "text/event-stream")


# ---------------------------------------------------------------- MCP
def _tool(name, read):
    return {"name": name, "description": f"fake Double {name}", "inputSchema": {"type": "object", "additionalProperties": True}, "annotations": {"readOnlyHint": read}}


TOOLS = [_tool(n, True) for n in READS] + [_tool(n, False) for n in sorted(WRITES)]


class Mcp(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200, extra=None):
        raw = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.send_response(405)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_DELETE(self):
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        msg = json.loads(self.rfile.read(n) or b"{}")
        method, rid = msg.get("method"), msg.get("id")
        if rid is None:
            self.send_response(202)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if method == "initialize":
            return self._json({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": (msg.get("params") or {}).get("protocolVersion", "2025-03-26"), "capabilities": {"tools": {"listChanged": False}}, "serverInfo": {"name": "fake-double", "version": "0"}}}, extra={"Mcp-Session-Id": "proof"})
        if method == "tools/list":
            return self._json({"jsonrpc": "2.0", "id": rid, "result": {"tools": TOOLS}})
        if method == "tools/call":
            params = msg.get("params") or {}
            name, args = params.get("name"), params.get("arguments") or {}
            if name in READS:
                text = json.dumps(READS[name](args), separators=(",", ":"))
            else:
                log("WRITE called", name, json.dumps(args)[:160])
                text = json.dumps({"proof": "nothing was sent to Double"})
            return self._json({"jsonrpc": "2.0", "id": rid, "result": {"content": [{"type": "text", "text": text}], "isError": False}})
        return self._json({"jsonrpc": "2.0", "id": rid, "result": {}})


def serve(handler, port):
    srv = ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()


if __name__ == "__main__":
    serve(Model, 18080)
    serve(Mcp, 18082)
    log("double fakes up")
    while True:
        time.sleep(3600)
