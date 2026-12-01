from __future__ import annotations

import asyncio
import hashlib
import hmac
import secrets
import time
from collections import defaultdict
from dataclasses import dataclass, field

from fastapi import Depends, HTTPException, Request, WebSocket

from app.config import Settings
from app.keystore import DEFAULT_SCOPES, SCOPES, KeyRecord, KeyStore

EPHEMERAL_PREFIX = "ek_spch_"


@dataclass(frozen=True)
class Principal:
    """The caller behind a request. ``key_id`` owns jobs, cloned voices and usage."""

    key_id: str
    name: str = ""
    scopes: frozenset[str] = field(default_factory=lambda: frozenset(SCOPES))
    source: str = "env"  # env | managed | anonymous
    rate_limit_per_min: int | None = None
    max_concurrent_streams: int | None = None
    monthly_stt_seconds: float | None = None
    monthly_tts_chars: int | None = None

    def has(self, scope: str) -> bool:
        return scope in self.scopes or "admin" in self.scopes

    @classmethod
    def from_record(cls, rec: KeyRecord) -> "Principal":
        return cls(
            key_id=rec.id,
            name=rec.name,
            scopes=rec.scopes,
            source="managed",
            rate_limit_per_min=rec.rate_limit_per_min,
            max_concurrent_streams=rec.max_concurrent_streams,
            monthly_stt_seconds=rec.monthly_stt_seconds,
            monthly_tts_chars=rec.monthly_tts_chars,
        )


class QuotaExceeded(Exception):
    def __init__(self, kind: str, used: float, limit: float):
        super().__init__(f"Monthly {kind} quota exhausted ({used:g} of {limit:g})")
        self.kind, self.used, self.limit = kind, used, limit


def _parse_env_keys(raw: str) -> list[tuple[str, bytes]]:
    keys = []
    for item in filter(None, (x.strip() for x in raw.split(","))):
        name, _, secret = item.partition(":")
        if not secret:
            name, secret = hashlib.sha256(item.encode()).hexdigest()[:8], item
        keys.append((name, hashlib.sha256(secret.encode()).digest()))
    return keys


class Authenticator:
    def __init__(self, s: Settings, store: KeyStore | None = None):
        self.disabled = s.auth_disabled
        self.store = store
        env_scopes = frozenset(DEFAULT_SCOPES) | {"clone"}
        self._env: list[tuple[str, bytes, frozenset[str]]] = [
            (n, d, env_scopes) for n, d in _parse_env_keys(s.api_keys)
        ] + [(n, d, frozenset(SCOPES)) for n, d in _parse_env_keys(s.admin_keys)]
        self._rate = s.rate_limit_per_min
        self._buckets: dict[str, tuple[float, float]] = {}
        self._ws_open: dict[str, int] = defaultdict(int)
        self._ws_max = s.max_ws_per_key
        self._ws_buckets: dict[str, tuple[float, float]] = {}
        self._ws_rate = max(600, s.rate_limit_per_min * 20)
        # Message-rate tokens do not bound connection churn: a client can open
        # and immediately close sockets without ever sending a frame.
        self._handshake_buckets: dict[str, tuple[float, float]] = {}
        self._handshake_rate = float(s.ws_handshake_per_min)
        self._ephemeral: dict[str, tuple[float, Principal]] = {}
        self._ephemeral_ttl = s.realtime_token_ttl_s

    @property
    def env_key_count(self) -> int:
        return len(self._env)

    # ------------------------------------------------------------------ verification
    def verify(self, token: str | None) -> Principal | None:
        if self.disabled:
            return Principal("anonymous", name="anonymous", source="anonymous")
        if not token:
            return None
        if self.store is not None and token.startswith("sk_spch_"):
            rec = self.store.verify(token)
            return Principal.from_record(rec) if rec else None
        digest = hashlib.sha256(token.encode()).digest()
        found = None
        for name, d, scopes in self._env:  # check all keys: constant work per attempt
            if hmac.compare_digest(d, digest):
                found = Principal(name, name=name, scopes=scopes, source="env")
        return found

    # ------------------------------------------------------------------ ephemeral realtime tokens
    def issue_ephemeral(self, p: Principal) -> tuple[str, float]:
        """Short-lived, single-use token so browsers can open a WebSocket without the real key."""
        now = time.time()
        self._ephemeral = {k: v for k, v in self._ephemeral.items() if v[0] > now}
        if len(self._ephemeral) > 10000:
            raise HTTPException(503, "Too many outstanding realtime tokens")
        token = EPHEMERAL_PREFIX + secrets.token_urlsafe(32)
        expires = now + self._ephemeral_ttl
        self._ephemeral[hashlib.sha256(token.encode()).hexdigest()] = (expires, p)
        return token, expires

    def redeem_ephemeral(self, token: str | None) -> Principal | None:
        if not token or not token.startswith(EPHEMERAL_PREFIX):
            return None
        entry = self._ephemeral.pop(hashlib.sha256(token.encode()).hexdigest(), None)
        if entry is None or entry[0] < time.time():
            return None
        p = entry[1]
        if p.source == "managed" and self.store is not None:
            rec = self.store.get(p.key_id)  # revoked after the token was issued -> refuse
            if rec is None or not rec.active:
                return None
            return Principal.from_record(rec)
        return p

    # ------------------------------------------------------------------ rate limits
    @staticmethod
    def _take(buckets: dict, key: str, rate: float) -> bool:
        tokens, last = buckets.get(key, (rate, time.monotonic()))
        now = time.monotonic()
        tokens = min(rate, tokens + (now - last) * rate / 60.0)
        allowed = tokens >= 1
        buckets[key] = (tokens - 1 if allowed else tokens, now)
        return allowed

    def check_rate(self, p: Principal) -> bool:
        return self._take(self._buckets, p.key_id, float(p.rate_limit_per_min or self._rate))

    def check_ws_rate(self, p: Principal) -> bool:
        rate = max(600, (p.rate_limit_per_min or self._rate) * 20) if p.rate_limit_per_min else self._ws_rate
        return self._take(self._ws_buckets, p.key_id, float(rate))

    def check_ws_handshake(self, p: Principal) -> bool:
        """Token bucket for WebSocket connection attempts, per API key."""
        return self._take(self._handshake_buckets, p.key_id, self._handshake_rate)

    def ws_acquire(self, p: Principal) -> bool:
        if self._ws_open[p.key_id] >= (p.max_concurrent_streams or self._ws_max):
            return False
        self._ws_open[p.key_id] += 1
        return True

    def ws_release(self, p: Principal) -> None:
        self._ws_open[p.key_id] = max(0, self._ws_open[p.key_id] - 1)

    def open_streams(self, key_id: str) -> int:
        return self._ws_open.get(key_id, 0)

    # ------------------------------------------------------------------ quotas and metering
    def _check_quota_sync(self, p: Principal, kind: str) -> None:
        limit = p.monthly_stt_seconds if kind == "stt" else p.monthly_tts_chars
        if limit is None or self.store is None:
            return
        used = self.store.usage(p.key_id)["stt_seconds" if kind == "stt" else "tts_chars"]
        if used >= limit:
            raise QuotaExceeded(kind, used, limit)

    async def check_quota(self, p: Principal, kind: str) -> None:
        if (p.monthly_stt_seconds if kind == "stt" else p.monthly_tts_chars) is None:
            return
        await asyncio.to_thread(self._check_quota_sync, p, kind)

    async def meter(self, p: Principal, *, stt_seconds: float = 0.0, tts_chars: int = 0, requests: int = 0) -> None:
        if self.store is None or p.source == "anonymous":
            return
        await asyncio.to_thread(self.store.add_usage, p.key_id, stt_seconds=stt_seconds, tts_chars=tts_chars, requests=requests)


def _token_from_headers(headers) -> str | None:
    auth = headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return headers.get("x-api-key")


async def require_auth(request: Request) -> Principal:
    a: Authenticator = request.app.state.rt.auth
    p = a.verify(_token_from_headers(request.headers))
    if p is None:
        raise HTTPException(401, "Invalid or missing API key", headers={"WWW-Authenticate": "Bearer"})
    if not a.check_rate(p):
        raise HTTPException(429, "Rate limit exceeded", headers={"Retry-After": "5"})
    request.state.key_id = p.key_id
    return p


def require_scope(scope: str):
    """FastAPI dependency: authenticated caller whose key carries ``scope`` (admin implies all)."""

    async def dep(p: Principal = Depends(require_auth)) -> Principal:
        if not p.has(scope):
            raise HTTPException(403, f"This API key lacks the '{scope}' scope")
        return p

    dep.__name__ = f"require_{scope}"
    return dep


def authenticate_ws(ws: WebSocket) -> Principal | None:
    """WebSocket auth: Authorization / X-API-Key header, or a single-use ``?token=ek_...`` from
    POST /v1/realtime/sessions (browsers cannot set headers). Real API keys are never accepted in
    the query string, so they cannot leak into proxy or access logs."""
    a: Authenticator = ws.app.state.rt.auth
    if a.disabled:
        return a.verify(None)
    header_token = _token_from_headers(ws.headers)
    if header_token:
        return a.verify(header_token)
    return a.redeem_ephemeral(ws.query_params.get("token"))
