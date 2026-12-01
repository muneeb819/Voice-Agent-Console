"""Realtime websockets (single-purpose).

/v1/stream/stt  client -> JSON config, then binary PCM16 or G.711 ulaw mono frames; server -> partial/final JSON.
/v1/stream/tts  client -> JSON {"type":"speak","text":..}, {"type":"cancel"}; server -> binary audio + JSON events.

For one full-duplex socket (listen + speak + automatic barge-in) see /v1/realtime in app/realtime.py.
"""
from __future__ import annotations

import asyncio
import json
import logging

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app import metrics
from app.audio import AudioError
from app.auth import Principal, QuotaExceeded, authenticate_ws
from app.live import SR, LiveSTT, Speaker, build_stt_config, validate_tts_config

log = logging.getLogger("ws")
ws_router = APIRouter()
METER_EVERY_S = 10.0


async def open_socket(ws: WebSocket, kind: str, scopes: tuple[str, ...], any_scope: tuple[str, ...] = ()):
    """Authenticate, enforce scope / quota / connection limits, then accept. Returns (principal, runtime)."""
    p = authenticate_ws(ws)
    rt = ws.app.state.rt
    if p is None or not rt.ready:
        await ws.close(code=4401 if p is None else 1013)
        return None
    if not all(p.has(s) for s in scopes):
        await ws.close(code=4403, reason=f"API key lacks scope: {', '.join(s for s in scopes if not p.has(s))}")
        return None
    if any_scope and not any(p.has(s) for s in any_scope):
        await ws.close(code=4403, reason=f"API key needs one of: {', '.join(any_scope)}")
        return None
    try:
        for s in scopes:
            if s in ("stt", "tts"):
                await rt.auth.check_quota(p, s)
    except QuotaExceeded as exc:
        await ws.close(code=4402, reason=str(exc)[:120])
        return None
    if not rt.auth.check_ws_handshake(p):
        await ws.close(code=4429, reason="handshake rate exceeded")
        return None
    if not rt.auth.ws_acquire(p):
        await ws.close(code=4429)
        return None
    try:
        await ws.accept()
    except Exception:  # noqa: BLE001
        # A client that vanishes mid-handshake must not leak a concurrency slot;
        # leaked slots eventually lock the key out at max_ws_per_key.
        rt.auth.ws_release(p)
        raise
    metrics.WS_ACTIVE.labels(kind).inc()
    return p, rt


async def _open(ws: WebSocket, kind: str):
    """Backward-compatible alias for open_socket with the scope matching ``kind``."""
    return await open_socket(ws, kind, (kind,) if kind in ("stt", "tts") else ())


class SttMeter:
    """Bills streamed audio seconds in batches and enforces the monthly STT quota mid-stream."""

    def __init__(self, rt, p: Principal):
        self.rt, self.p, self.billed = rt, p, 0.0

    async def tick(self, seconds: float) -> None:
        if seconds - self.billed >= METER_EVERY_S:
            await self.flush(seconds)
            await self.rt.auth.check_quota(self.p, "stt")  # raises QuotaExceeded

    async def flush(self, seconds: float) -> None:
        delta, self.billed = seconds - self.billed, seconds
        if delta > 0:
            await self.rt.auth.meter(self.p, stt_seconds=delta)

    async def final(self, seconds: float) -> None:
        """Last flush when the socket ends. Runs in `finally`, often while the handler task is being
        cancelled because the client hung up; an await there would be cancelled and the last
        seconds never billed. The write runs as its own task and is shielded, so it completes."""
        task = asyncio.ensure_future(self.flush(seconds))
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            await asyncio.wait({task})  # finish billing, then let the cancellation through
            raise


def tts_quota_hook(rt, p: Principal):
    async def on_text(text: str) -> None:
        try:
            await rt.auth.check_quota(p, "tts")
        except QuotaExceeded as exc:
            raise ValueError(str(exc)) from None
        await rt.auth.meter(p, tts_chars=len(text))

    return on_text


async def _safe_close(ws: WebSocket, code: int = 1000, reason: str = "") -> None:
    try:
        await ws.close(code=code, reason=reason)
    except Exception:  # noqa: BLE001
        pass


# ---------------------------------------------------------------- live STT
@ws_router.websocket("/v1/stream/stt")
async def stream_stt(ws: WebSocket):
    opened = await open_socket(ws, "stt", ("stt",))
    if not opened:
        return
    p, rt = opened
    s = rt.settings
    stt: LiveSTT | None = None
    meter = SttMeter(rt, p)
    close_code, close_reason = 1000, ""
    try:
        first = await asyncio.wait_for(ws.receive(), 10)
        if first.get("text"):
            cfg = build_stt_config(s, json.loads(first["text"]), default_rate=SR)
            pending = None
        else:
            cfg = build_stt_config(s, None, default_rate=SR)
            pending = first
        stt = LiveSTT(rt, cfg, ws.send_json)
        if cfg["speech_events"]:
            live = stt

            async def speech_start() -> None:
                await ws.send_json({"type": "speech_start", "at": round(live.seconds, 2)})

            stt.on_speech_start = speech_start
        await ws.send_json({"type": "ready", "sample_rate": cfg["sample_rate"], "encoding": cfg["encoding"]})
        msg = pending
        while True:
            if msg is None:
                msg = await asyncio.wait_for(ws.receive(), s.live_idle_timeout_s)
            if msg["type"] == "websocket.disconnect":
                break
            if not rt.auth.check_ws_rate(p):
                close_code, close_reason = 4429, "message rate exceeded"
                break
            if msg.get("text"):
                parsed = json.loads(msg["text"])
                cmd = parsed.get("type") if isinstance(parsed, dict) else None
                msg = None
                if cmd == "flush":
                    await stt.finalize()
                elif cmd == "close":
                    await stt.finalize()
                    break
                continue
            data = msg.get("bytes")
            msg = None
            if not data:
                continue
            if len(data) > 256 * 1024:
                close_code, close_reason = 1009, "audio frame too large"
                break
            await stt.feed(data)
            await meter.tick(stt.seconds)
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except QuotaExceeded as exc:
        close_code, close_reason = 4402, str(exc)[:120]
    except (ValueError, KeyError, TypeError, json.JSONDecodeError, AudioError) as exc:
        try:
            await ws.send_json({"type": "error", "message": f"bad request: {exc}"})
        except Exception:  # noqa: BLE001
            pass
    except Exception:  # noqa: BLE001
        log.exception("live stt crashed")
    finally:
        metrics.WS_ACTIVE.labels("stt").dec()
        rt.auth.ws_release(p)
        if stt is not None:
            try:
                await meter.final(stt.seconds)
            except Exception:  # noqa: BLE001
                log.exception("stt metering failed")
        await _safe_close(ws, close_code, close_reason)


# ---------------------------------------------------------------- streaming TTS with barge-in
@ws_router.websocket("/v1/stream/tts")
async def stream_tts(ws: WebSocket):
    opened = await open_socket(ws, "tts", ("tts",))
    if not opened:
        return
    p, rt = opened
    s = rt.settings
    cfg = {"voice": s.tts_voice, "speed": 1.0, "format": "pcm", "sample_rate": None}
    speaker = Speaker(rt, p, cfg, ws.send_json, ws.send_bytes, on_text=tts_quota_hook(rt, p))
    close_code = 1000
    try:
        while True:
            msg = await asyncio.wait_for(ws.receive_text(), s.live_idle_timeout_s)
            if len(msg) > 256 * 1024 or not rt.auth.check_ws_rate(p):
                close_code = 1009 if len(msg) > 256 * 1024 else 4429
                break
            req = json.loads(msg)
            if not isinstance(req, dict):
                raise AttributeError("expected object")
            t = req.get("type")
            if t == "config":
                if speaker.speaking:
                    await ws.send_json({"type": "error", "message": "cancel active speech before reconfiguring"})
                    continue
                try:
                    speaker.cfg = validate_tts_config(req, speaker.cfg)
                except ValueError as exc:
                    await ws.send_json({"type": "error", "message": str(exc)})
                    continue
                await ws.send_json({"type": "configured"})
            elif t == "speak":
                err = speaker.enqueue(req.get("text", ""), req.get("id"))
                if err:
                    await ws.send_json({"type": "error", "message": err})
            elif t == "cancel":  # barge-in: drop queued speech and stop the current utterance now
                await speaker.cancel()
                await ws.send_json({"type": "cancelled"})
            elif t == "close":
                break
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except (json.JSONDecodeError, AttributeError, TypeError):
        try:
            await ws.send_json({"type": "error", "message": "messages must be JSON objects"})
        except Exception:  # noqa: BLE001
            pass
    except Exception:  # noqa: BLE001
        log.exception("tts stream crashed")
    finally:
        await speaker.close()
        metrics.WS_ACTIVE.labels("tts").dec()
        rt.auth.ws_release(p)
        await _safe_close(ws, close_code)
