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
from urllib.parse import urlparse, parse_qs, urlencode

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
        if path in ("/.well-known/oauth-protected-resource",
                    "/.well-known/oauth-protected-resource/eda-mcp"):
            return self._json(eda_relay.oauth_protected_resource_metadata())
        if path in ("/.well-known/oauth-authorization-server",
                    "/.well-known/openid-configuration"):
            return self._json(eda_relay.oauth_authorization_server_metadata())
        if path == "/oauth/authorize":
            q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
            client, err = eda_relay.oauth_validate_authorize(q)
            if err:
                return self._json({k: v for k, v in err.items() if k != "redirect"}, 400)
            import html as _html
            fields = "".join(
                f'<input type="hidden" name="{_html.escape(k)}" value="{_html.escape(v)}">'
                for k, v in q.items())
            page = ("<!DOCTYPE html><meta charset=utf-8><title>Authorize</title>"
                    f"<h1>Authorize {_html.escape(client['client_name'])}</h1>"
                    "<p>Enter this instance's ADMIN_TOKEN to allow the MCP client.</p>"
                    '<form method="post" action="/oauth/authorize">' + fields +
                    '<input type="password" name="admin_token" placeholder="ADMIN_TOKEN">'
                    '<button name="decision" value="allow">Allow</button>'
                    '<button name="decision" value="deny">Deny</button></form>')
            body = page.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.wfile.write(body); return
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

    def _form(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        raw = self.rfile.read(n).decode("utf-8", "replace") if 0 < n <= 65536 else ""
        if "application/json" in self.headers.get("Content-Type", ""):
            try:
                return {k: str(v) for k, v in json.loads(raw or "{}").items()}
            except Exception:
                return {}
        return {k: v[0] for k, v in parse_qs(raw).items()}

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/oauth/register":
            code, obj = eda_relay.oauth_register(self._body())
            return self._json(obj, code)
        if path in ("/oauth/token", "/oauth/revoke"):
            basic = None
            authz = self.headers.get("Authorization", "")
            if authz.startswith("Basic "):
                basic = authz[6:].strip()
            fn = eda_relay.oauth_token if path == "/oauth/token" else eda_relay.oauth_revoke
            code, obj = fn(self._form(), basic)
            return self._json(obj, code)
        if path == "/oauth/authorize":
            form = self._form()
            client, err = eda_relay.oauth_validate_authorize(form)
            if err:
                return self._json({k: v for k, v in err.items() if k != "redirect"}, 400)
            sep = "&" if "?" in form["redirect_uri"] else "?"
            if form.get("decision") != "allow" or not hmac.compare_digest(
                    form.get("admin_token") or "", _admin_token()):
                back = {"error": "access_denied"}
                if form.get("state"):
                    back["state"] = form["state"]
                loc = form["redirect_uri"] + sep + urlencode(back)
            else:
                code_val = eda_relay.oauth_create_code(
                    client["client_id"], ADMIN_USER, form["redirect_uri"],
                    form["code_challenge"], form.get("scope") or "mcp")
                back = {"code": code_val}
                if form.get("state"):
                    back["state"] = form["state"]
                loc = form["redirect_uri"] + sep + urlencode(back)
            self.send_response(302)
            self.send_header("Location", loc)
            self.send_header("Content-Length", "0")
            self.end_headers(); return
        if path == "/eda-mcp":
            code, obj = eda_relay.mcp_request(
                self.headers.get("Authorization", ""), self._body())
            if obj is None:
                self.send_response(code)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if code == 401:
                body = json.dumps(obj, ensure_ascii=False).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("WWW-Authenticate",
                    'Bearer resource_metadata="' + eda_relay.OAUTH_ISSUER +
                    '/.well-known/oauth-protected-resource"')
                self.send_header("Content-Length", str(len(body)))
                self.end_headers(); self.wfile.write(body); return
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
    public = os.environ.get("PUBLIC_URL", "")
    if public:
        eda_relay.OAUTH_ISSUER = public.rstrip("/")
        eda_relay.OAUTH_RESOURCE = eda_relay.OAUTH_ISSUER + "/eda-mcp"
    eda_relay.init(os.path.join(DATA_DIR, "auth.db"))
    _admin_token()
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8080"))
    public = public or f"http://127.0.0.1:{port}"
    print(f"[server] eda-bridge relay v{eda_relay.VERSION} on {host}:{port}", flush=True)
    print(f"[server] plugin ws : {public.replace('http', 'ws', 1)}/eda-ws", flush=True)
    print(f"[server] mcp http  : {public}/eda-mcp", flush=True)
    print("[server] next: POST /api/eda/pair-code with ADMIN_TOKEN, "
          "enter the code in the EDA plugin", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
