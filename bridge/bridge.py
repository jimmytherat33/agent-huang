#!/usr/bin/env python3
"""Agent Huang local bridge.

Lets a program on this machine drive/debug the Agent Huang Chrome extension
directly (run tools in tabs/frames, send prompts, list scripts) without a
human relaying messages between two agents.

Run:
    python bridge/bridge.py            # serve on http://127.0.0.1:8765
    python bridge/bridge.py ping
    python bridge/bridge.py state
    python bridge/bridge.py tool run_js '{"code":"return 1+1"}'
    python bridge/bridge.py tool list_frames '{}'
    python bridge/bridge.py msg '{"type":"list-scripts"}'
    python bridge/bridge.py prompt "summarize this page"

Setup: tick "Enable local bridge" in Agent Huang Settings and Save.
Localhost only (127.0.0.1), no token. Stdlib only.
"""
import json
import secrets
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HOST = "127.0.0.1"
PORT = 8765


class State:
    def __init__(self):
        self.cond = threading.Condition()
        self.queue = []
        self.results = {}
        self.last_poll = 0.0
        self.seq = 0

    def enqueue(self, typ, args):
        with self.cond:
            self.seq += 1
            cid = "%d-%s" % (self.seq, secrets.token_hex(4))
            self.queue.append({"id": cid, "type": typ, "args": args or {}})
            self.cond.notify_all()
            return cid

    def poll(self, timeout=25):
        with self.cond:
            self.last_poll = time.time()
            deadline = time.time() + timeout
            while not self.queue:
                remaining = deadline - time.time()
                if remaining <= 0:
                    break
                self.cond.wait(remaining)
                self.last_poll = time.time()
            if self.queue:
                return self.queue.pop(0)
            return None

    def put_result(self, cid, payload):
        with self.cond:
            self.results[cid] = payload
            self.cond.notify_all()

    def wait_result(self, cid, timeout):
        with self.cond:
            deadline = time.time() + timeout
            while cid not in self.results:
                remaining = deadline - time.time()
                if remaining <= 0:
                    return None
                self.cond.wait(remaining)
            return self.results.pop(cid)

    def connected(self):
        return self.last_poll > 0 and (time.time() - self.last_poll) < 40

    def pending(self):
        with self.cond:
            return len(self.queue)


STATE = State()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send_json(self, obj, status=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Bridge-Token")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _check_auth(self, query=None, body=None):
        # Localhost-only bridge: no token. The bind address is the boundary.
        return True

    def _read_json_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return {}

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Bridge-Token")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        qs = parse_qs(parsed.query)
        path = parsed.path.rstrip("/") or "/"
        if path == "/":
            return self._send_json({"ok": True, "service": "agent-huang-bridge"})
        if path == "/ping":
            return self._send_json({
                "ok": True,
                "extensionConnected": STATE.connected(),
                "pending": STATE.pending(),
            })
        if not self._check_auth(qs):
            return self._send_json({"ok": False, "error": "bad token"}, 401)
        if path == "/poll":
            cmd = STATE.poll(25)
            return self._send_json(cmd or {})
        if path == "/state":
            return self._send_json({
                "ok": True,
                "extensionConnected": STATE.connected(),
                "pending": STATE.pending(),
            })
        if path == "/send":
            typ = (qs.get("type") or [""])[0]
            raw_args = (qs.get("args") or ["{}"])[0]
            try:
                args = json.loads(raw_args)
            except Exception:
                args = {}
            timeout = float((qs.get("timeout") or ["120"])[0] or 120)
            cid = STATE.enqueue(typ, args)
            res = STATE.wait_result(cid, timeout)
            if res is None:
                return self._send_json({"id": cid, "ok": False, "timeout": True}, 504)
            out = {"id": cid}
            out.update(res)
            return self._send_json(out)
        return self._send_json({"ok": False, "error": "not found"}, 404)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        body = self._read_json_body()
        if path == "/result":
            if not self._check_auth(body=body):
                return self._send_json({"ok": False, "error": "bad token"}, 401)
            cid = str(body.get("id") or "")
            if cid:
                STATE.put_result(cid, {
                    "ok": bool(body.get("ok", True)),
                    "result": body.get("result"),
                    "error": body.get("error"),
                })
            return self._send_json({"ok": True})
        if path == "/send":
            if not self._check_auth(body=body):
                return self._send_json({"ok": False, "error": "bad token"}, 401)
            timeout = float(body.get("timeout") or 120)
            cid = STATE.enqueue(str(body.get("type") or ""), body.get("args") or {})
            res = STATE.wait_result(cid, timeout)
            if res is None:
                return self._send_json({"id": cid, "ok": False, "timeout": True}, 504)
            out = {"id": cid}
            out.update(res)
            return self._send_json(out)
        return self._send_json({"ok": False, "error": "not found"}, 404)


def serve():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print("Agent Huang bridge listening on http://%s:%d" % (HOST, PORT))
    print("Tick 'Enable local bridge' in Agent Huang Settings and Save.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


def cli_request(method, path, body=None, timeout=180):
    url = "http://%s:%d%s" % (HOST, PORT, path)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode("utf-8") or "{}")
        except Exception:
            return {"ok": False, "error": "HTTP %s" % e.code}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def main(argv):
    if len(argv) < 2 or argv[1] == "serve":
        return serve()
    cmd = argv[1]
    if cmd == "ping":
        print(json.dumps(cli_request("GET", "/ping"), indent=2))
        return 0
    if cmd == "state":
        print(json.dumps(cli_request("GET", "/state"), indent=2))
        return 0
    if cmd == "tool":
        name = argv[2] if len(argv) > 2 else ""
        tool_args = json.loads(argv[3]) if len(argv) > 3 else {}
        timeout = float(argv[4]) if len(argv) > 4 else 180
        out = cli_request("POST", "/send", {"type": "tool", "args": {"name": name, "toolArgs": tool_args}, "timeout": timeout}, timeout=timeout + 10)
        print(json.dumps(out, indent=2))
        return 0
    if cmd == "msg":
        msg = json.loads(argv[2]) if len(argv) > 2 else {}
        timeout = float(argv[3]) if len(argv) > 3 else 60
        out = cli_request("POST", "/send", {"type": "message", "args": {"msg": msg}, "timeout": timeout}, timeout=timeout + 10)
        print(json.dumps(out, indent=2))
        return 0
    if cmd == "prompt":
        text = " ".join(argv[2:])
        out = cli_request("POST", "/send", {"type": "prompt", "args": {"text": text, "timeoutMs": 600000}, "timeout": 620}, timeout=640)
        print(json.dumps(out, indent=2))
        return 0
    if cmd == "send":
        payload = json.loads(argv[2]) if len(argv) > 2 else {}
        out = cli_request("POST", "/send", payload, timeout=float(payload.get("timeout") or 180) + 10)
        print(json.dumps(out, indent=2))
        return 0
    print("usage: bridge.py [serve|ping|state|tool NAME JSON [TIMEOUT]|msg JSON [TIMEOUT]|prompt TEXT...|send JSON]", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv) or 0)
