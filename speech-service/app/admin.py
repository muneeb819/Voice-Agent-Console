"""API-key management (admin), self-service usage (/v1/me) and browser realtime tokens."""
from __future__ import annotations

import asyncio
import re
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from app.auth import Principal, require_auth, require_scope
from app.keystore import DEFAULT_SCOPES, SCOPES, current_period

admin_router = APIRouter()
_PERIOD = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _store(request: Request):
    return request.app.state.rt.keys


class KeyCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120, description="Who or what uses this key, e.g. 'acme-prod'")
    scopes: list[str] = Field(default_factory=lambda: list(DEFAULT_SCOPES), description=f"Any of {list(SCOPES)}")
    rate_limit_per_min: int | None = Field(None, ge=1, le=100000, description="HTTP requests per minute; null = server default")
    max_concurrent_streams: int | None = Field(None, ge=1, le=1000, description="Open WebSockets at once; null = server default")
    monthly_stt_seconds: float | None = Field(None, ge=0, description="Audio seconds per calendar month (UTC); null = unlimited")
    monthly_tts_chars: int | None = Field(None, ge=0, description="Characters synthesised per month; null = unlimited")
    expires_in_days: float | None = Field(None, gt=0, le=3650)
    metadata: dict = Field(default_factory=dict)

    @field_validator("scopes")
    @classmethod
    def _scopes(cls, v: list[str]) -> list[str]:
        bad = [s for s in v if s not in SCOPES]
        if bad or not v:
            raise ValueError(f"scopes must be a non-empty subset of {list(SCOPES)}")
        return v

    @field_validator("metadata")
    @classmethod
    def _meta(cls, v: dict) -> dict:
        if len(str(v)) > 4000:
            raise ValueError("metadata too large")
        return v


class KeyUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    scopes: list[str] | None = None
    rate_limit_per_min: int | None = Field(None, ge=1, le=100000)
    max_concurrent_streams: int | None = Field(None, ge=1, le=1000)
    monthly_stt_seconds: float | None = Field(None, ge=0)
    monthly_tts_chars: int | None = Field(None, ge=0)
    expires_in_days: float | None = Field(None, gt=0, le=3650)
    disabled: bool | None = None
    metadata: dict | None = None

    @field_validator("scopes")
    @classmethod
    def _scopes(cls, v):
        if v is not None and (not v or any(s not in SCOPES for s in v)):
            raise ValueError(f"scopes must be a non-empty subset of {list(SCOPES)}")
        return v


def _with_usage(store, rec, period: str | None = None) -> dict:
    out = rec.public()
    out["usage"] = store.usage(rec.id, period)
    return out


# ------------------------------------------------------------------ admin: keys
@admin_router.post("/v1/admin/keys", status_code=201, tags=["admin"])
async def create_key(request: Request, body: KeyCreate, _: Principal = Depends(require_scope("admin"))):
    """Issue a key. The plaintext `key` is shown only in this response: store it now."""
    store = _store(request)
    expires = time.time() + body.expires_in_days * 86400 if body.expires_in_days else None
    rec, token = await asyncio.to_thread(
        store.create,
        body.name,
        body.scopes,
        rate_limit_per_min=body.rate_limit_per_min,
        max_concurrent_streams=body.max_concurrent_streams,
        monthly_stt_seconds=body.monthly_stt_seconds,
        monthly_tts_chars=body.monthly_tts_chars,
        expires_at=expires,
        metadata=body.metadata,
    )
    return {**rec.public(), "key": token}


@admin_router.get("/v1/admin/keys", tags=["admin"])
async def list_keys(request: Request, include_revoked: bool = False, _: Principal = Depends(require_scope("admin"))):
    store = _store(request)

    def build():
        return [_with_usage(store, r) for r in store.list(include_revoked)]

    return {"object": "list", "data": await asyncio.to_thread(build)}


@admin_router.get("/v1/admin/keys/{kid}", tags=["admin"])
async def get_key(request: Request, kid: str, _: Principal = Depends(require_scope("admin"))):
    store = _store(request)
    rec = await asyncio.to_thread(store.get, kid)
    if rec is None:
        raise HTTPException(404, "Key not found")
    return await asyncio.to_thread(_with_usage, store, rec)


@admin_router.patch("/v1/admin/keys/{kid}", tags=["admin"])
async def update_key(request: Request, kid: str, body: KeyUpdate, _: Principal = Depends(require_scope("admin"))):
    """Change limits, scopes, name or disable/enable. Send a field as null to clear a limit."""
    changes = body.model_dump(exclude_unset=True)
    if "expires_in_days" in changes:
        days = changes.pop("expires_in_days")
        changes["expires_at"] = time.time() + days * 86400 if days else None
    if changes.get("name", "") is None:
        raise HTTPException(400, "name cannot be null")
    if "scopes" in changes and changes["scopes"] is None:
        raise HTTPException(400, "scopes cannot be null")
    rec = await asyncio.to_thread(_store(request).update, kid, **changes)
    if rec is None:
        raise HTTPException(404, "Key not found or revoked")
    return rec.public()


@admin_router.post("/v1/admin/keys/{kid}/rotate", tags=["admin"])
async def rotate_key(request: Request, kid: str, _: Principal = Depends(require_scope("admin"))):
    """Replace the secret. The old secret stops working at once; id, limits, usage, voices and jobs stay."""
    out = await asyncio.to_thread(_store(request).rotate, kid)
    if out is None:
        raise HTTPException(404, "Key not found or revoked")
    rec, token = out
    return {**rec.public(), "key": token}


@admin_router.delete("/v1/admin/keys/{kid}", status_code=204, tags=["admin"])
async def revoke_key(request: Request, kid: str, _: Principal = Depends(require_scope("admin"))):
    """Revoke permanently (kept for the audit trail; use PATCH disabled=true for a reversible pause)."""
    if not await asyncio.to_thread(_store(request).revoke, kid):
        raise HTTPException(404, "Key not found or already revoked")


@admin_router.get("/v1/admin/usage", tags=["admin"])
async def usage_report(request: Request, period: str | None = None, _: Principal = Depends(require_scope("admin"))):
    """Usage of every key (and env-configured key names) for a month, default the current one."""
    if period is not None and not _PERIOD.match(period):
        raise HTTPException(400, "period must look like YYYY-MM")
    store = _store(request)
    rows = await asyncio.to_thread(store.usage_all, period)
    names = {k.id: k.name for k in await asyncio.to_thread(store.list, True)}
    for r in rows:
        r["name"] = names.get(r["owner"], r["owner"])
    return {"period": period or current_period(), "data": rows}


# ------------------------------------------------------------------ self service
@admin_router.get("/v1/me", tags=["account"])
async def whoami(request: Request, p: Principal = Depends(require_auth)):
    """The calling key: scopes, limits, this month's usage and what is left."""
    rt = request.app.state.rt
    s = rt.settings
    usage = await asyncio.to_thread(rt.keys.usage, p.key_id)

    def left(limit, used):
        return None if limit is None else max(0, round(limit - used, 3))

    return {
        "id": p.key_id,
        "name": p.name,
        "type": p.source,
        "scopes": sorted(p.scopes),
        "limits": {
            "rate_limit_per_min": p.rate_limit_per_min or s.rate_limit_per_min,
            "max_concurrent_streams": p.max_concurrent_streams or s.max_ws_per_key,
            "monthly_stt_seconds": p.monthly_stt_seconds,
            "monthly_tts_chars": p.monthly_tts_chars,
        },
        "usage": usage,
        "remaining": {
            "stt_seconds": left(p.monthly_stt_seconds, usage["stt_seconds"]),
            "tts_chars": left(p.monthly_tts_chars, usage["tts_chars"]),
        },
        "open_streams": rt.auth.open_streams(p.key_id),
    }


@admin_router.post("/v1/realtime/sessions", tags=["realtime"])
async def realtime_session(request: Request, p: Principal = Depends(require_auth)):
    """Mint a single-use token (default 60 s) so a browser can open
    `wss://host/v1/realtime?token=...` without ever seeing the real API key.
    Call this from your backend, hand the token to the page."""
    if not (p.has("stt") or p.has("tts")):
        raise HTTPException(403, "This API key lacks the 'stt' or 'tts' scope")
    token, expires = request.app.state.rt.auth.issue_ephemeral(p)
    return {"token": token, "expires_at": expires, "ws_path": "/v1/realtime"}
