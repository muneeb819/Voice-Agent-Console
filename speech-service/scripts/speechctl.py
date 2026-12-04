#!/usr/bin/env python3
"""Admin CLI for API keys. Standard library only, so it runs anywhere.

  export SPEECH_URL=https://speech.example.com SPEECH_ADMIN_KEY=<one of SPEECH_ADMIN_KEYS>
  speechctl.py create acme --scopes stt,tts --stt-hours 100 --tts-chars 2000000 --rpm 600
  speechctl.py list
  speechctl.py show <id>
  speechctl.py limit <id> --stt-hours 200 --streams 20      (use "none" to clear a limit)
  speechctl.py disable <id> | enable <id> | rotate <id> | revoke <id>
  speechctl.py usage [--period 2026-12]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request


def call(method: str, path: str, body: dict | None = None):
    url = os.environ.get("SPEECH_URL", "http://127.0.0.1:8000").rstrip("/") + path
    key = os.environ.get("SPEECH_ADMIN_KEY")
    if not key:
        sys.exit("Set SPEECH_ADMIN_KEY (one of the server's SPEECH_ADMIN_KEYS secrets)")
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        sys.exit(f"HTTP {e.code}: {e.read().decode(errors='replace')}")
    except urllib.error.URLError as e:
        sys.exit(f"Cannot reach {url}: {e.reason}")


def limit_value(v: str | None, cast):
    if v is None:
        return ...
    return None if v.lower() in ("none", "null", "unlimited") else cast(v)


def limits(a) -> dict:
    out = {}
    for field, raw, cast in (
        ("rate_limit_per_min", a.rpm, int),
        ("max_concurrent_streams", a.streams, int),
        ("monthly_tts_chars", a.tts_chars, int),
        ("expires_in_days", a.expires_days, float),
    ):
        v = limit_value(raw, cast)
        if v is not ...:
            out[field] = v
    hours = limit_value(a.stt_hours, float)
    if hours is not ...:
        out["monthly_stt_seconds"] = None if hours is None else hours * 3600
    return out


def table(rows: list[dict]) -> None:
    cols = ("id", "name", "status", "scopes", "stt_used", "stt_limit", "tts_used", "tts_limit", "rpm")
    lines = [cols]
    for k in rows:
        u = k.get("usage", {})
        lines.append((
            k["id"], k["name"][:24], k["status"], ",".join(k["scopes"]),
            f"{u.get('stt_seconds', 0) / 3600:.2f}h", "-" if k["monthly_stt_seconds"] is None else f"{k['monthly_stt_seconds'] / 3600:.1f}h",
            str(u.get("tts_chars", 0)), "-" if k["monthly_tts_chars"] is None else str(k["monthly_tts_chars"]),
            str(k["rate_limit_per_min"] or "default"),
        ))
    widths = [max(len(str(r[i])) for r in lines) for i in range(len(cols))]
    for r in lines:
        print("  ".join(str(c).ljust(w) for c, w in zip(r, widths)))


def main() -> None:
    ap = argparse.ArgumentParser(description="Manage Speech Service API keys")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def add_limits(p):
        p.add_argument("--rpm", help="requests per minute")
        p.add_argument("--streams", help="max concurrent WebSockets")
        p.add_argument("--stt-hours", help="monthly speech-to-text hours")
        p.add_argument("--tts-chars", help="monthly text-to-speech characters")
        p.add_argument("--expires-days", help="key expires after N days")

    c = sub.add_parser("create")
    c.add_argument("name")
    c.add_argument("--scopes", default="stt,tts", help="comma list of stt,tts,clone,admin")
    add_limits(c)
    sub.add_parser("list").add_argument("--all", action="store_true", help="include revoked keys")
    sub.add_parser("show").add_argument("id")
    lim = sub.add_parser("limit")
    lim.add_argument("id")
    lim.add_argument("--scopes")
    lim.add_argument("--name")
    add_limits(lim)
    for name in ("disable", "enable", "rotate", "revoke"):
        sub.add_parser(name).add_argument("id")
    sub.add_parser("usage").add_argument("--period")
    a = ap.parse_args()

    if a.cmd == "create":
        k = call("POST", "/v1/admin/keys", {"name": a.name, "scopes": a.scopes.split(","), **{k: v for k, v in limits(a).items() if v is not None}})
        print(f"Created key {k['id']} for {k['name']} (scopes: {', '.join(k['scopes'])})")
        print(f"\n  {k['key']}\n\nThis is the only time the key is shown. Give it to the customer now.")
    elif a.cmd == "list":
        table(call("GET", "/v1/admin/keys" + ("?include_revoked=true" if a.all else ""))["data"])
    elif a.cmd == "show":
        print(json.dumps(call("GET", f"/v1/admin/keys/{a.id}"), indent=2))
    elif a.cmd == "limit":
        body = limits(a)
        if a.scopes:
            body["scopes"] = a.scopes.split(",")
        if a.name:
            body["name"] = a.name
        print(json.dumps(call("PATCH", f"/v1/admin/keys/{a.id}", body), indent=2))
    elif a.cmd in ("disable", "enable"):
        k = call("PATCH", f"/v1/admin/keys/{a.id}", {"disabled": a.cmd == "disable"})
        print(f"{k['id']} is now {k['status']}")
    elif a.cmd == "rotate":
        k = call("POST", f"/v1/admin/keys/{a.id}/rotate")
        print(f"New secret for {k['id']} (old one no longer works):\n\n  {k['key']}\n")
    elif a.cmd == "revoke":
        call("DELETE", f"/v1/admin/keys/{a.id}")
        print(f"{a.id} revoked")
    elif a.cmd == "usage":
        rep = call("GET", "/v1/admin/usage" + (f"?period={a.period}" if a.period else ""))
        print(f"Usage for {rep['period']}")
        for r in rep["data"]:
            print(f"  {r['name']:<28} {r['stt_seconds'] / 3600:8.2f} h STT  {r['tts_chars']:>10} TTS chars  {r['requests']:>8} requests")


if __name__ == "__main__":
    main()
