"""Managed API keys: issue, list, rotate, revoke, with per-key scopes, limits and monthly usage.

Keys look like ``sk_spch_<id>_<secret>``. Only a SHA-256 hash of the full key is stored; the
plaintext is returned exactly once, at creation or rotation. The ``<id>`` part is public and is
used to find the row, so verification is one indexed lookup plus a constant-time compare.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
import threading
import time
from contextlib import closing
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

KEY_PREFIX = "sk_spch_"
SCOPES = ("stt", "tts", "clone", "admin")
DEFAULT_SCOPES = ("stt", "tts")
_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"


def current_period(ts: float | None = None) -> str:
    return datetime.fromtimestamp(ts or time.time(), tz=timezone.utc).strftime("%Y-%m")


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def parse_key_id(token: str) -> str | None:
    if not token.startswith(KEY_PREFIX):
        return None
    kid, sep, secret = token[len(KEY_PREFIX):].partition("_")
    if not sep or len(kid) != 12 or len(secret) < 32:
        return None
    return kid


@dataclass(frozen=True)
class KeyRecord:
    id: str
    name: str
    scopes: frozenset[str]
    rate_limit_per_min: int | None
    max_concurrent_streams: int | None
    monthly_stt_seconds: float | None
    monthly_tts_chars: int | None
    expires_at: float | None
    disabled: bool
    revoked_at: float | None
    created: float
    last_used: float | None
    metadata: dict = field(default_factory=dict)

    @property
    def active(self) -> bool:
        if self.disabled or self.revoked_at:
            return False
        return not (self.expires_at and self.expires_at <= time.time())

    def public(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "scopes": sorted(self.scopes),
            "rate_limit_per_min": self.rate_limit_per_min,
            "max_concurrent_streams": self.max_concurrent_streams,
            "monthly_stt_seconds": self.monthly_stt_seconds,
            "monthly_tts_chars": self.monthly_tts_chars,
            "expires_at": self.expires_at,
            "disabled": self.disabled,
            "revoked_at": self.revoked_at,
            "status": "revoked" if self.revoked_at else ("disabled" if self.disabled else ("expired" if not self.active else "active")),
            "created": self.created,
            "last_used": self.last_used,
            "metadata": self.metadata,
        }


class KeyStore:
    """SQLite (WAL) store for API keys and monthly usage counters. Thread-safe."""

    _COLUMNS = (
        "id, name, scopes, rate_limit_per_min, max_concurrent_streams, monthly_stt_seconds, "
        "monthly_tts_chars, expires_at, disabled, revoked_at, created, last_used, metadata"
    )

    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        self._cache: dict[str, tuple[float, tuple[str, KeyRecord] | None]] = {}
        self._touched: dict[str, float] = {}
        with closing(self._conn()) as c, c:
            c.executescript(
                """
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS api_keys (
                    id TEXT PRIMARY KEY,
                    hash TEXT NOT NULL,
                    name TEXT NOT NULL,
                    scopes TEXT NOT NULL,
                    rate_limit_per_min INTEGER,
                    max_concurrent_streams INTEGER,
                    monthly_stt_seconds REAL,
                    monthly_tts_chars INTEGER,
                    expires_at REAL,
                    disabled INTEGER NOT NULL DEFAULT 0,
                    revoked_at REAL,
                    created REAL NOT NULL,
                    last_used REAL,
                    metadata TEXT NOT NULL DEFAULT '{}'
                );
                CREATE TABLE IF NOT EXISTS usage (
                    owner TEXT NOT NULL,
                    period TEXT NOT NULL,
                    stt_seconds REAL NOT NULL DEFAULT 0,
                    tts_chars INTEGER NOT NULL DEFAULT 0,
                    requests INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (owner, period)
                );
                """
            )

    def _conn(self) -> sqlite3.Connection:
        c = sqlite3.connect(self.path, timeout=10)
        c.row_factory = sqlite3.Row
        return c

    # ------------------------------------------------------------------ rows
    def _record(self, row: sqlite3.Row) -> KeyRecord:
        return KeyRecord(
            id=row["id"],
            name=row["name"],
            scopes=frozenset(filter(None, row["scopes"].split(","))),
            rate_limit_per_min=row["rate_limit_per_min"],
            max_concurrent_streams=row["max_concurrent_streams"],
            monthly_stt_seconds=row["monthly_stt_seconds"],
            monthly_tts_chars=row["monthly_tts_chars"],
            expires_at=row["expires_at"],
            disabled=bool(row["disabled"]),
            revoked_at=row["revoked_at"],
            created=row["created"],
            last_used=row["last_used"],
            metadata=json.loads(row["metadata"] or "{}"),
        )

    @staticmethod
    def _clean_scopes(scopes) -> str:
        cleaned = sorted({str(s).strip().lower() for s in scopes if str(s).strip()})
        bad = [s for s in cleaned if s not in SCOPES]
        if bad:
            raise ValueError(f"Unknown scope(s) {bad}; allowed: {list(SCOPES)}")
        if not cleaned:
            raise ValueError("A key needs at least one scope")
        return ",".join(cleaned)

    # ------------------------------------------------------------------ admin operations
    def create(
        self,
        name: str,
        scopes=DEFAULT_SCOPES,
        *,
        rate_limit_per_min: int | None = None,
        max_concurrent_streams: int | None = None,
        monthly_stt_seconds: float | None = None,
        monthly_tts_chars: int | None = None,
        expires_at: float | None = None,
        metadata: dict | None = None,
    ) -> tuple[KeyRecord, str]:
        kid = "".join(secrets.choice(_ID_ALPHABET) for _ in range(12))
        token = f"{KEY_PREFIX}{kid}_{secrets.token_urlsafe(32)}"
        with closing(self._conn()) as c, c:
            c.execute(
                "INSERT INTO api_keys (id, hash, name, scopes, rate_limit_per_min, max_concurrent_streams, "
                "monthly_stt_seconds, monthly_tts_chars, expires_at, created, metadata) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (
                    kid,
                    _hash(token),
                    name,
                    self._clean_scopes(scopes),
                    rate_limit_per_min,
                    max_concurrent_streams,
                    monthly_stt_seconds,
                    monthly_tts_chars,
                    expires_at,
                    time.time(),
                    json.dumps(metadata or {}),
                ),
            )
        return self.get(kid), token

    def get(self, kid: str) -> KeyRecord | None:
        with closing(self._conn()) as c:
            row = c.execute(f"SELECT {self._COLUMNS} FROM api_keys WHERE id=?", (kid,)).fetchone()
        return self._record(row) if row else None

    def list(self, include_revoked: bool = False) -> list[KeyRecord]:
        sql = f"SELECT {self._COLUMNS} FROM api_keys"
        if not include_revoked:
            sql += " WHERE revoked_at IS NULL"
        with closing(self._conn()) as c:
            return [self._record(r) for r in c.execute(sql + " ORDER BY created DESC")]

    _UPDATABLE = {
        "name",
        "scopes",
        "rate_limit_per_min",
        "max_concurrent_streams",
        "monthly_stt_seconds",
        "monthly_tts_chars",
        "expires_at",
        "disabled",
        "metadata",
    }

    def update(self, kid: str, **changes) -> KeyRecord | None:
        changes = {k: v for k, v in changes.items() if k in self._UPDATABLE}
        if "scopes" in changes:
            changes["scopes"] = self._clean_scopes(changes["scopes"])
        if "metadata" in changes:
            changes["metadata"] = json.dumps(changes["metadata"] or {})
        if "disabled" in changes:
            changes["disabled"] = int(bool(changes["disabled"]))
        if changes:
            cols = ", ".join(f"{k}=?" for k in changes)
            with closing(self._conn()) as c, c:
                cur = c.execute(
                    f"UPDATE api_keys SET {cols} WHERE id=? AND revoked_at IS NULL", (*changes.values(), kid)
                )
                if cur.rowcount == 0:
                    return None
        self.invalidate(kid)
        return self.get(kid)

    def rotate(self, kid: str) -> tuple[KeyRecord, str] | None:
        """New secret, same id: limits, usage, cloned voices and jobs stay with the key."""
        token = f"{KEY_PREFIX}{kid}_{secrets.token_urlsafe(32)}"
        with closing(self._conn()) as c, c:
            cur = c.execute("UPDATE api_keys SET hash=? WHERE id=? AND revoked_at IS NULL", (_hash(token), kid))
            if cur.rowcount == 0:
                return None
        self.invalidate(kid)
        return self.get(kid), token

    def revoke(self, kid: str) -> bool:
        with closing(self._conn()) as c, c:
            cur = c.execute("UPDATE api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL", (time.time(), kid))
        self.invalidate(kid)
        return cur.rowcount > 0

    def count_active(self) -> int:
        return sum(1 for k in self.list() if k.active)

    # ------------------------------------------------------------------ hot path
    def invalidate(self, kid: str) -> None:
        with self._lock:
            self._cache.pop(kid, None)

    def verify(self, token: str) -> KeyRecord | None:
        kid = parse_key_id(token)
        if kid is None:
            return None
        now = time.time()
        with self._lock:
            hit = self._cache.get(kid)
        if hit is None or hit[0] < now:
            with closing(self._conn()) as c:
                row = c.execute(f"SELECT hash, {self._COLUMNS} FROM api_keys WHERE id=?", (kid,)).fetchone()
            entry = (row["hash"], self._record(row)) if row else None
            with self._lock:
                self._cache[kid] = (now + 5.0, entry)
        else:
            entry = hit[1]
        if entry is None:
            hmac.compare_digest(_hash(token), _hash("x"))  # same work for unknown ids
            return None
        stored_hash, rec = entry
        if not hmac.compare_digest(stored_hash, _hash(token)) or not rec.active:
            return None
        self._touch(kid, now)
        return rec

    def _touch(self, kid: str, now: float) -> None:
        if now - self._touched.get(kid, 0) < 60:
            return
        self._touched[kid] = now
        try:
            with closing(self._conn()) as c, c:
                c.execute("UPDATE api_keys SET last_used=? WHERE id=?", (now, kid))
        except sqlite3.Error:
            pass  # last_used is best effort; never fail a request over it

    # ------------------------------------------------------------------ usage
    def add_usage(self, owner: str, *, stt_seconds: float = 0.0, tts_chars: int = 0, requests: int = 0) -> None:
        if not (stt_seconds or tts_chars or requests):
            return
        with closing(self._conn()) as c, c:
            c.execute(
                "INSERT INTO usage (owner, period, stt_seconds, tts_chars, requests) VALUES (?,?,?,?,?) "
                "ON CONFLICT(owner, period) DO UPDATE SET stt_seconds=stt_seconds+excluded.stt_seconds, "
                "tts_chars=tts_chars+excluded.tts_chars, requests=requests+excluded.requests",
                (owner, current_period(), float(stt_seconds), int(tts_chars), int(requests)),
            )

    def usage(self, owner: str, period: str | None = None) -> dict:
        period = period or current_period()
        with closing(self._conn()) as c:
            row = c.execute(
                "SELECT stt_seconds, tts_chars, requests FROM usage WHERE owner=? AND period=?", (owner, period)
            ).fetchone()
        return {
            "period": period,
            "stt_seconds": round(row["stt_seconds"], 3) if row else 0.0,
            "tts_chars": row["tts_chars"] if row else 0,
            "requests": row["requests"] if row else 0,
        }

    def usage_all(self, period: str | None = None) -> list[dict]:
        period = period or current_period()
        with closing(self._conn()) as c:
            rows = c.execute(
                "SELECT owner, stt_seconds, tts_chars, requests FROM usage WHERE period=? ORDER BY owner", (period,)
            ).fetchall()
        return [
            {"owner": r["owner"], "period": period, "stt_seconds": round(r["stt_seconds"], 3), "tts_chars": r["tts_chars"], "requests": r["requests"]}
            for r in rows
        ]
