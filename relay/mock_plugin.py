#!/usr/bin/env python3
"""Mock EasyEDA plugin: stdlib WebSocket client for testing the relay.

Usage:
  python3 mock_plugin.py --url wss://ppx945.cc.cd/eda-ws --code XXXX-XXXX
  python3 mock_plugin.py --url ws://127.0.0.1:8080/eda-ws --device-token TOKEN
Options: --duration SECONDS (default 60), --account-json '{"username":...}'

Connects, sends hello, prints paired/ready (device_token masked unless
--show-token), answers rpc calls with fake data, replies to pings.
"""
import argparse
import base64
import hashlib
import json
import os
import socket
import ssl
import struct
import sys
import time
from urllib.parse import urlparse

FAKE = {
    "ping": {"pong": True, "plugin": "mock", "time": None},
    "account_info": {"username": "mock-user", "nickname": "Mock 嘉立创账号",
                     "avatar": ""},
    "project_info": {"name": "MockProject", "type": "schematic",
                     "uuid": "mock-uuid-0001", "document": "Sheet1"},
    "schematic_components": {"count": 2, "components": [
        {"designator": "R1", "value": "10k", "footprint": "R0603"},
        {"designator": "U1", "value": "RK3588", "footprint": "BGA"}]},
    "pcb_info": {"width_mm": 50, "height_mm": 50, "layers": 8,
                 "components": 581, "nets": 420, "tracks": 3000},
    "drc_run": {"scope": "all", "errors": 0, "warnings": 1,
                "violations": [{"type": "clearance", "detail": "mock"}]},
}


class WSClient:
    def __init__(self, url):
        u = urlparse(url)
        self.path = u.path or "/"
        if u.query:
            self.path += "?" + u.query
        host = u.hostname
        port = u.port or (443 if u.scheme == "wss" else 80)
        raw = socket.create_connection((host, port), timeout=30)
        if u.scheme == "wss":
            raw = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
        self.sock = raw
        self.buf = b""
        key = base64.b64encode(os.urandom(16)).decode()
        req = (f"GET {self.path} HTTP/1.1\r\nHost: {host}:{port}\r\n"
               "Upgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
        self.sock.sendall(req.encode())
        resp = b""
        while b"\r\n\r\n" not in resp:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("handshake eof: " + resp[:200].decode(errors="replace"))
            resp += chunk
        head, _, rest = resp.partition(b"\r\n\r\n")
        if b" 101" not in head.split(b"\r\n")[0]:
            raise ConnectionError("handshake failed: " + head[:300].decode(errors="replace"))
        expect = base64.b64encode(hashlib.sha1(
            (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        if expect.encode() not in head:
            raise ConnectionError("bad Sec-WebSocket-Accept")
        self.buf = rest
        print("ws connected:", head.split(b"\r\n")[0].decode(), flush=True)

    def _read_exact(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("eof")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def send_frame(self, opcode, payload=b""):
        if isinstance(payload, str):
            payload = payload.encode()
        mask = os.urandom(4)
        header = bytes([0x80 | opcode])
        n = len(payload)
        if n < 126:
            header += bytes([0x80 | n])
        elif n < 65536:
            header += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            header += bytes([0x80 | 127]) + struct.pack(">Q", n)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(header + mask + masked)

    def send_json(self, obj):
        self.send_frame(0x1, json.dumps(obj, ensure_ascii=False))

    def recv_msg(self, timeout):
        """Returns (opcode, payload) for a complete data/control frame."""
        self.sock.settimeout(timeout)
        frag_op, parts = None, []
        while True:
            b1, b2 = self._read_exact(2)
            fin, opcode = bool(b1 & 0x80), b1 & 0x0F
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack(">H", self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack(">Q", self._read_exact(8))[0]
            mask = self._read_exact(4) if b2 & 0x80 else None
            payload = self._read_exact(length) if length else b""
            if mask:
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
            if opcode in (0x8, 0x9, 0xA):
                return opcode, payload
            if opcode in (0x1, 0x2):
                frag_op, parts = opcode, [payload]
            elif opcode == 0x0:
                parts.append(payload)
            if fin:
                return frag_op, b"".join(parts)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="wss://ppx945.cc.cd/eda-ws")
    ap.add_argument("--code")
    ap.add_argument("--device-token")
    ap.add_argument("--duration", type=float, default=60)
    ap.add_argument("--account-json",
                    help='hello account JSON, e.g. {"username":"x","uuid":"y"}')
    ap.add_argument("--show-token", action="store_true",
                    help="print full device_token from paired (test use only)")
    args = ap.parse_args()
    if not args.code and not args.device_token:
        ap.error("need --code or --device-token")
    ws = WSClient(args.url)
    hello = {"type": "hello",
             "client": {"name": "mock-plugin", "version": "0.0.1",
                        "eda": "EasyEDA mock"},
             "account": json.loads(args.account_json) if args.account_json else
                        {"username": "mock-user",
                         "nickname": "Mock 嘉立创账号", "avatar": ""}}
    if args.code:
        hello["code"] = args.code
    else:
        hello["device_token"] = args.device_token
    ws.send_json(hello)
    deadline = time.time() + args.duration
    while time.time() < deadline:
        try:
            opcode, payload = ws.recv_msg(max(0.1, deadline - time.time()))
        except (TimeoutError, socket.timeout):
            break
        if opcode == 0x9:
            ws.send_frame(0xA, payload)
            print("ping -> pong", flush=True)
            continue
        if opcode == 0x8:
            print("close frame received", flush=True)
            break
        if opcode == 0xA:
            continue
        msg = json.loads(payload.decode())
        mtype = msg.get("type")
        if mtype == "paired":
            tok = msg.get("device_token", "")
            shown = tok if args.show_token else (tok[:6] + "…(masked)")
            print(f"paired device_id={msg.get('device_id')} device_token={shown}",
                  flush=True)
            ws.send_json({"type": "ping"})
            print("sent json ping (expect pong)", flush=True)
        elif mtype == "ready":
            print(f"ready device_id={msg.get('device_id')}", flush=True)
            ws.send_json({"type": "ping"})
            print("sent json ping (expect pong)", flush=True)
        elif mtype == "error":
            print("error from relay:", msg.get("error"), flush=True)
            return 1
        elif mtype == "ping":
            ws.send_json({"type": "pong"})
        elif mtype == "pong":
            print("json pong received OK", flush=True)
        elif mtype == "rpc":
            tool = msg.get("tool")
            result = dict(FAKE.get(tool) or {"echo_tool": tool,
                                              "args": msg.get("args")})
            if tool == "ping":
                result["time"] = int(time.time())
            if tool == "drc_run" and isinstance(msg.get("args"), dict):
                result["scope"] = msg["args"].get("scope", "all")
            ws.send_json({"type": "rpc_result", "id": msg.get("id"),
                          "ok": True, "result": result})
            print(f"rpc {tool} -> ok", flush=True)
        else:
            print("unknown msg type:", mtype, flush=True)
    try:
        ws.send_frame(0x8)
    except Exception:
        pass
    print("mock plugin done", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
