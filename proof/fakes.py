#!/usr/bin/env python3
"""Fakes for the end-to-end proof, stdlib only. NOT QuickBooks, NOT a real model: they let the REAL member runtime (same image, same approval card code,
same MCP trust gate) run one turn without any credential.

  :18080  an OpenAI-compatible model that scripts the turn the re-test failed on:
            user message          -> a preview call (NO text before it)
            preview tool result   -> a write call with the preview's own preview_id and change_set, with NO text before it
            write tool result     -> one short closing sentence
  :18081  a fake Estie MCP server (streamable HTTP). estmere_qbo_api_preview returns a RECORDED gateway result (tests/fixtures/<name>.json, made by the
          gateway's own code from fake data); estmere_qbo_api_write acknowledges ($0, nothing is sent anywhere).
"""
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

FIXTURE = os.environ.get("ESTMERE_PROOF_FIXTURE", "je-edit")
HERE = os.path.dirname(os.path.abspath(__file__))
LOG = open(os.environ.get("ESTMERE_PROOF_LOG", "/tmp/fakes.log"), "a", buffering=1)


def log(*a):
    LOG.write(time.strftime("%H:%M:%S ") + " ".join(str(x) for x in a) + "\n")


def preview_result():
    with open(os.path.join(HERE, FIXTURE + ".json")) as fh:
        data = json.load(fh)
    data["operation"] = "preview"
    return json.dumps({"outcome": "success", "reason": "ok", "data": data})


# ---------------------------------------------------------------- model
def tool_name(tools, suffix):
    for t in tools or []:
        name = (t.get("function") or {}).get("name", "")
        if name.endswith(suffix):
            return name
    return None


def find_preview(content, depth=0):
    """The preview_id and change_set inside a tool result, however it is wrapped (an MCP envelope, a content list, JSON inside a string)."""
    if depth > 8:
        return None
    if isinstance(content, str):
        t = content.strip()
        # Hermes wraps a tool result in an <untrusted_tool_result> notice; the JSON starts after it.
        i = min([k for k in (t.find("{"), t.find("[")) if k >= 0], default=-1)
        if i < 0:
            return None
        try:
            return find_preview(json.JSONDecoder().raw_decode(t[i:])[0], depth + 1)
        except Exception:
            return None
    if isinstance(content, dict):
        if isinstance(content.get("change_set"), str) and isinstance(content.get("preview_id"), str):
            return content["preview_id"], content["change_set"]
        content = list(content.values())
    if isinstance(content, list):
        for item in content:
            found = find_preview(item, depth + 1)
            if found:
                return found
    return None


PREVIEW = "mcp__estie__estmere_qbo_api_preview"
WRITE = "mcp__estie__estmere_qbo_api_write"
# ESTMERE_PROOF_BRIDGE=1: call the tools through the tool_call bridge, as a seat with tool_search on does (RJ's, Dec 19); =batch: two previews in ONE tool_call
BRIDGE = os.environ.get("ESTMERE_PROOF_BRIDGE", "")


def call(name, args):
    return ("tool_call", {"calls": [{"name": name, "arguments": args}]}) if BRIDGE else (name, args)


def decide(body):
    messages, tools = body.get("messages", []), body.get("tools")
    last = messages[-1] if messages else {}
    if last.get("role") == "tool":
        called = {}
        for m in messages:
            for tc in m.get("tool_calls") or []:
                called[tc["id"]] = tc["function"]["name"] + " " + (tc["function"].get("arguments") or "")
        which = called.get(last.get("tool_call_id"), "")
        if "estmere_qbo_api_preview" in which:
            found = find_preview(last.get("content"))
            name = WRITE if BRIDGE else tool_name(tools, "estmere_qbo_api_write")
            if found and name:
                return {"tool": call(name, {"preview_id": found[0], "change_set": found[1]})}
        return {"text": "Done. That is everything the proof asks of me."}
    name = PREVIEW if BRIDGE else tool_name(tools, "estmere_qbo_api_preview")
    args = {"client": "Acme Co", "entity": "JournalEntry", "operation": "update", "summary": "proof", "body": {"Id": "145"}}
    if BRIDGE == "batch":
        return {"tool": ("tool_call", {"calls": [{"name": PREVIEW, "arguments": args}, {"name": PREVIEW, "arguments": {**args, "summary": "proof 2"}}]})}
    if name:
        return {"tool": call(name, args)}
    return {"text": "The proof tools are not available."}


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
        log("model tools:", [(t.get("function") or {}).get("name") for t in body.get("tools") or []][:60])
        log("model last:", json.dumps(body.get("messages", [{}])[-1])[:400])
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
        chunks = []
        delta = {"role": "assistant"}
        if "tool_calls" in msg:
            tc = msg["tool_calls"][0]
            delta["tool_calls"] = [{"index": 0, "id": tc["id"], "type": "function", "function": tc["function"]}]
        else:
            delta["content"] = msg["content"]
        for dl, fin in ((delta, None), ({}, finish)):
            chunks.append("data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": "mock-model", "choices": [{"index": 0, "delta": dl, "finish_reason": fin}]}) + "\n\n")
        chunks.append("data: " + json.dumps({"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": "mock-model", "choices": [], "usage": usage}) + "\n\n")
        chunks.append("data: [DONE]\n\n")
        self._send(200, "".join(chunks), "text/event-stream")


# ---------------------------------------------------------------- MCP
TOOLS = [
    {"name": "estmere_qbo_api_preview", "description": "Prepare a QuickBooks change and show it. Nothing is sent.", "inputSchema": {"type": "object", "properties": {"client": {"type": "string"}, "entity": {"type": "string"}, "operation": {"type": "string"}, "summary": {"type": "string"}, "body": {"type": "object"}}, "additionalProperties": True}, "annotations": {"readOnlyHint": True}},
    {"name": "estmere_qbo_api_write", "description": "Make the previewed QuickBooks change.", "inputSchema": {"type": "object", "properties": {"preview_id": {"type": "string"}, "change_set": {"type": "string"}}, "required": ["preview_id", "change_set"], "additionalProperties": True}, "annotations": {"readOnlyHint": False, "destructiveHint": True}},
]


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
        log("mcp", method, json.dumps(msg.get("params") or {})[:160])
        if rid is None:
            self.send_response(202)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if method == "initialize":
            return self._json({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": (msg.get("params") or {}).get("protocolVersion", "2025-03-26"), "capabilities": {"tools": {"listChanged": False}}, "serverInfo": {"name": "fake-estie", "version": "0"}}}, extra={"Mcp-Session-Id": "proof"})
        if method == "tools/list":
            return self._json({"jsonrpc": "2.0", "id": rid, "result": {"tools": TOOLS}})
        if method == "tools/call":
            name = (msg.get("params") or {}).get("name")
            if name == "estmere_qbo_api_preview":
                text = preview_result()
            else:
                text = json.dumps({"outcome": "success", "reason": "ok", "data": {"all_done": True, "note": "proof: nothing was sent to QuickBooks"}})
                log("WRITE called", json.dumps((msg.get("params") or {}).get("arguments", {}))[:120])
            return self._json({"jsonrpc": "2.0", "id": rid, "result": {"content": [{"type": "text", "text": text}], "isError": False}})
        return self._json({"jsonrpc": "2.0", "id": rid, "result": {}})


def serve(handler, port):
    srv = ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()


if __name__ == "__main__":
    serve(Model, 18080)
    serve(Mcp, 18081)
    log("fakes up, fixture", FIXTURE)
    while True:
        time.sleep(3600)
