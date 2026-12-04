"""/v1/realtime - one full-duplex WebSocket for voice agents: listen (STT) and speak (TTS) on the same
connection, with automatic barge-in (caller starts talking -> bot audio stops instantly).

Client -> server
  binary frames                        caller audio (PCM16 LE or G.711 mu-law, mono)
  {"type":"session.update", "stt":{...}, "tts":{...}, "barge_in":true}
  {"type":"speak", "text":"...", "id":"optional"}
  {"type":"cancel"}                     stop speaking now, drop queued speech
  {"type":"input.flush"}               finalize the current utterance now
  {"type":"ping"} / {"type":"close"}

Server -> client
  session.created / session.updated    effective config
  speech.started                       VAD heard the caller start talking
  speech.interrupted                   bot speech was cut off by the caller (barge-in)
  transcript.partial / transcript.final
  audio.start, <binary audio>, audio.done
  cancelled, pong, error, session.closed (with usage for this session)
"""
from __future__ import annotations

import asyncio
import json
import logging
import uuid

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app import metrics
from app.audio import AudioError
from app.auth import QuotaExceeded
from app.live import LiveSTT, Speaker, build_stt_config, validate_tts_config
from app.ws import SttMeter, _safe_close, open_socket, tts_quota_hook

log = logging.getLogger("realtime")
realtime_router = APIRouter()
MAX_FRAME = 256 * 1024


@realtime_router.websocket("/v1/realtime")
async def realtime(ws: WebSocket):
    opened = await open_socket(ws, "realtime", (), any_scope=("stt", "tts"))
    if not opened:
        return
    p, rt = opened
    s = rt.settings
    session_id = uuid.uuid4().hex[:16]
    send_lock = asyncio.Lock()
    can_listen, can_speak = p.has("stt"), p.has("tts")
    tts_chars = 0

    async def send_json(obj: dict) -> None:
        async with send_lock:
            await ws.send_json(obj)

    async def send_bytes(data: bytes) -> None:
        async with send_lock:
            await ws.send_bytes(data)

    async def stt_emit(evt: dict) -> None:
        if evt["type"] in ("partial", "final"):
            evt = {**evt, "type": f"transcript.{evt['type']}"}
        await send_json(evt)

    state = {"barge_in": True}
    speaker: Speaker | None = None

    async def on_speech_start() -> None:
        await send_json({"type": "speech.started"})
        if state["barge_in"] and speaker is not None and speaker.speaking:
            await speaker.cancel()
            await send_json({"type": "speech.interrupted"})

    quota_hook = tts_quota_hook(rt, p)

    async def on_text(text: str) -> None:
        nonlocal tts_chars
        await quota_hook(text)
        tts_chars += len(text)

    stt_cfg = build_stt_config(s, None)
    tts_cfg = {"voice": s.tts_voice, "speed": 1.0, "format": "pcm", "sample_rate": None}
    stt = LiveSTT(rt, stt_cfg, stt_emit, on_speech_start)
    speaker = Speaker(rt, p, tts_cfg, send_json, send_bytes, on_text=on_text, event_names=("audio.start", "audio.done"))
    meter = SttMeter(rt, p)
    billed_before = 0.0  # seconds from STT sessions replaced by session.update
    close_code, close_reason = 1000, ""

    def public_config() -> dict:
        return {
            "stt": {k: stt.cfg[k] for k in ("encoding", "sample_rate", "language", "endpoint_ms", "partials", "prompt")},
            "tts": dict(speaker.cfg),
            "barge_in": state["barge_in"],
        }

    try:
        await send_json({
            "type": "session.created",
            "session_id": session_id,
            "scopes": sorted(p.scopes),
            "config": public_config(),
        })
        while True:
            msg = await asyncio.wait_for(ws.receive(), s.live_idle_timeout_s)
            if msg["type"] == "websocket.disconnect":
                break
            if not rt.auth.check_ws_rate(p):
                close_code, close_reason = 4429, "message rate exceeded"
                break
            data = msg.get("bytes")
            if data is not None:
                if len(data) > MAX_FRAME:
                    close_code, close_reason = 1009, "audio frame too large"
                    break
                if not can_listen:
                    await send_json({"type": "error", "message": "This API key lacks the 'stt' scope"})
                    continue
                if data:
                    await stt.feed(data)
                    await meter.tick(billed_before + stt.seconds)
                continue
            text = msg.get("text")
            if not text:
                continue
            if len(text) > MAX_FRAME:
                close_code, close_reason = 1009, "message too large"
                break
            try:
                req = json.loads(text)
            except json.JSONDecodeError:
                await send_json({"type": "error", "message": "messages must be JSON objects"})
                continue
            if not isinstance(req, dict):
                await send_json({"type": "error", "message": "messages must be JSON objects"})
                continue
            t = req.get("type")
            if t == "session.update":
                try:
                    new_stt = None
                    if req.get("stt") is not None:
                        if stt.in_speech:
                            raise ValueError("cannot change stt config while the caller is speaking")
                        new_stt = build_stt_config(s, {**stt.cfg, **req["stt"]} if isinstance(req["stt"], dict) else req["stt"])
                    new_tts = None
                    if req.get("tts") is not None:
                        if not isinstance(req["tts"], dict):
                            raise ValueError("tts must be a JSON object")
                        if speaker.speaking:
                            raise ValueError("cancel active speech before changing tts config")
                        new_tts = validate_tts_config(req["tts"], speaker.cfg)
                    if "barge_in" in req and not isinstance(req["barge_in"], bool):
                        raise ValueError("barge_in must be boolean")
                except (ValueError, TypeError) as exc:
                    await send_json({"type": "error", "message": str(exc)})
                    continue
                if new_stt is not None:
                    billed_before += stt.seconds
                    stt = LiveSTT(rt, new_stt, stt_emit, on_speech_start)
                if new_tts is not None:
                    speaker.cfg = new_tts
                if "barge_in" in req:
                    state["barge_in"] = req["barge_in"]
                await send_json({"type": "session.updated", "config": public_config()})
            elif t == "speak":
                if not can_speak:
                    await send_json({"type": "error", "id": req.get("id"), "message": "This API key lacks the 'tts' scope"})
                    continue
                err = speaker.enqueue(req.get("text", ""), req.get("id"))
                if err:
                    await send_json({"type": "error", "id": req.get("id"), "message": err})
            elif t == "cancel":
                await speaker.cancel()
                await send_json({"type": "cancelled"})
            elif t == "input.flush":
                if can_listen:
                    await stt.finalize()
            elif t == "ping":
                await send_json({"type": "pong"})
            elif t == "close":
                if can_listen:
                    await stt.finalize()
                break
            else:
                await send_json({"type": "error", "message": f"unknown message type {t!r}"})
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except QuotaExceeded as exc:
        close_code, close_reason = 4402, str(exc)[:120]
        try:
            await send_json({"type": "error", "message": str(exc), "code": "quota_exceeded"})
        except Exception:  # noqa: BLE001
            pass
    except (ValueError, KeyError, TypeError, AudioError) as exc:
        try:
            await send_json({"type": "error", "message": f"bad request: {exc}"})
        except Exception:  # noqa: BLE001
            pass
    except Exception:  # noqa: BLE001
        log.exception("realtime session crashed")
    finally:
        total = billed_before + stt.seconds
        try:
            await meter.final(total)  # first, and cancellation-safe: the caller may have hung up
        except Exception:  # noqa: BLE001
            log.exception("realtime metering failed")
        await speaker.close()
        metrics.WS_ACTIVE.labels("realtime").dec()
        rt.auth.ws_release(p)
        try:
            await send_json({
                "type": "session.closed",
                "session_id": session_id,
                "usage": {"stt_seconds": round(total, 3), "tts_chars": tts_chars},
            })
        except Exception:  # noqa: BLE001
            pass
        await _safe_close(ws, close_code, close_reason)
