#!/usr/bin/env python3
"""Standalone self-hosted relay server (single-user mode, pure stdlib).

Anyone can run their own instance:

    docker compose up -d          # or:
    python3 relay/server.py       # env: PORT, DATA_DIR, ADMIN_TOKEN

Single-user model: one admin account ("admin"). The admin token guards
pairing-code / MCP-token management; the plugin pairs with a one-time
code and binds the signed-in JLCEDA account to this instance (each
JLCEDA account can bind only one account — same rule as hosted).
Cloud AI clients call POST /eda-mcp with a pi_eda_ MCP token.

Environment:
  HOST          bind address        (default 0.0.0.0)
  PORT          listen port         (default 8080)
  DATA_DIR      sqlite + token dir  (default ./data)
  ADMIN_TOKEN   management token    (default: generated once, saved to
                                     DATA_DIR/admin-token.txt, printed)
  EDA_ACCOUNT_URL  binding page URL shown in MCP errors (default /)
  PUBLIC_URL    public base URL, only used in the startup hint

Put it behind HTTPS/WSS (Caddy/Nginx/Cloudflare Tunnel) before exposing
to the internet: the plugin needs wss:// and MCP clients need https://.
"""
import hmac
import json
import os
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import eda_relay

ADMIN_USER = "admin"
DATA_DIR = os.environ.get("DATA_DIR", "data")
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "")


def _admin_token():
    global ADMIN_TOKEN
    if ADMIN_TOKEN:
        return ADMIN_TOKEN
    path = os.path.join(DATA_DIR, "admin-token.txt")
    if os.path.exists(path):
        ADMIN_TOKEN = open(path).read().strip()
    else:
        ADMIN_TOKEN = "eda_admin_" + secrets.token_urlsafe(24)
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(path, "w") as fh:
            fh.write(ADMIN_TOKEN + "\n")
        os.chmod(path, 0o600)
        print(f"[server] generated ADMIN_TOKEN, saved to {path}", flush=True)
    return ADMIN_TOKEN


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # keep logs free of tokens/params
        print(f"[server] {self.command} {urlparse(self.path).path}", flush=True)

    def _json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _is_admin(self):
        auth = self.headers.get("Authorization", "")
        token = auth[7:].strip() if auth.startswith("Bearer ") else \
            self.headers.get("X-Admin-Token", "")
        return bool(token) and hmac.compare_digest(token, _admin_token())

    def _body(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        raw = self.rfile.read(n) if 0 < n <= 8 * 1024 * 1024 else b""
        try:
            return json.loads(raw or b"{}")
        except Exception:
            return {}

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/eda-ws":
            if not eda_relay.handle_ws(self):
                self._json({"error": "websocket upgrade required"}, 400)
            return
        if path == "/eda-mcp":
            return self._json(eda_relay.mcp_info())
        if path == "/api/eda/status":
            if not self._is_admin():
                return self._json({"ok": False, "error": "unauthorized"}, 401)
            return self._json(eda_relay.status(ADMIN_USER))
        if path in ("/", "/healthz"):
            return self._json({"name": "eda-bridge-relay",
                               "version": eda_relay.VERSION,
                               "mcp": "/eda-mcp", "plugin_ws": "/eda-ws",
                               "note": "单用户自托管实例：用 ADMIN_TOKEN 调 "
                                       "/api/eda/pair-code 生成配对码，插件填码绑定；"
                                       "再生成 MCP 令牌给 AI 客户端。"})
        return self._json({"error": "not found"}, 404)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/eda-mcp":
            code, obj = eda_relay.mcp_request(
                self.headers.get("Authorization", ""), self._body())
            if obj is None:
                self.send_response(code)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            return self._json(obj, code)
        if path in ("/api/eda/pair-code", "/api/eda/mcp-token", "/api/eda/revoke"):
            if not self._is_admin():
                return self._json({"ok": False, "error": "unauthorized"}, 401)
            body = self._body()
            if path == "/api/eda/pair-code":
                return self._json(eda_relay.create_pair_code(ADMIN_USER))
            if path == "/api/eda/mcp-token":
                return self._json(eda_relay.create_mcp_token(
                    ADMIN_USER, body.get("label", "")))
            ok = eda_relay.revoke(ADMIN_USER, body.get("kind"), body.get("id"))
            return self._json({"ok": ok})
        return self._json({"error": "not found"}, 404)


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    eda_relay.init(os.path.join(DATA_DIR, "auth.db"))
    _admin_token()
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8080"))
    public = os.environ.get("PUBLIC_URL", f"http://127.0.0.1:{port}")
    print(f"[server] eda-bridge relay v{eda_relay.VERSION} on {host}:{port}", flush=True)
    print(f"[server] plugin ws : {public.replace('http', 'ws', 1)}/eda-ws", flush=True)
    print(f"[server] mcp http  : {public}/eda-mcp", flush=True)
    print("[server] next: POST /api/eda/pair-code with ADMIN_TOKEN, "
          "enter the code in the EDA plugin", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
