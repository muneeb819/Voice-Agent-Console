from __future__ import annotations

import asyncio
import html as html_lib
import json
import logging
import re
import uuid
from pathlib import Path
from typing import Literal

import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel, Field, field_validator

from app import formats
from app.audio import AudioError, FORMAT_MIME, StreamEncoder, decode_file, encode_audio
from app.auth import Principal, QuotaExceeded, require_auth, require_scope
from app.engines.base import Busy
from app.voices import CloneDisabled

log = logging.getLogger("routes")
router = APIRouter()
RESULT_FORMATS = {"json", "verbose_json", "text", "srt", "vtt"}

OPENAI_VOICE_ALIASES = {
    "alloy": "af_alloy",
    "ash": "am_adam",
    "ballad": "bm_george",
    "coral": "af_kore",
    "echo": "am_echo",
    "fable": "bm_fable",
    "nova": "af_nova",
    "onyx": "am_onyx",
    "sage": "af_sarah",
    "shimmer": "af_bella",
    "verse": "am_liam",
}
VOICE_PATTERN = re.compile(r"^(clone:[0-9a-f]{32}|[a-z]{2}_[a-z0-9]+)$")


def rt(request: Request):
    return request.app.state.rt


async def enforce_quota(r, p: Principal, kind: str) -> None:
    try:
        await r.auth.check_quota(p, kind)
    except QuotaExceeded as exc:
        raise HTTPException(429, str(exc), headers={"X-Quota-Exceeded": kind})


async def save_upload(upload: UploadFile, dest: Path, max_bytes: int) -> None:
    size = 0
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        with dest.open("wb") as f:
            while chunk := await upload.read(1 << 20):
                size += len(chunk)
                if size > max_bytes:
                    raise HTTPException(413, f"Upload exceeds {max_bytes // (1 << 20)} MB limit")
                f.write(chunk)
    except BaseException:
        dest.unlink(missing_ok=True)
        raise
    if size == 0:
        dest.unlink(missing_ok=True)
        raise HTTPException(400, "Empty upload")


def render(result: dict, fmt: str):
    if fmt == "json":
        return JSONResponse({"text": result["text"]})
    if fmt == "verbose_json":
        return JSONResponse(result)
    if fmt == "text":
        return PlainTextResponse(formats.to_text(result))
    if fmt == "srt":
        return PlainTextResponse(formats.to_srt(result), media_type="application/x-subrip")
    return PlainTextResponse(formats.to_vtt(result), media_type="text/vtt")


def _lang(request: Request, language: str | None) -> str | None:
    if language is None or language == "":
        return rt(request).settings.stt_language
    return None if language == "auto" else language


# ------------------------------------------------------------------ health & discovery
@router.get("/", include_in_schema=False)
async def root_status(request: Request):
    r = rt(request)
    is_ready = bool(r.ready and await r.clone.healthy())
    stock = r.tts.voices() if r.ready else []
    payload = {
        "service": "speech-service",
        "platform": "MMA Digital Labs speech engines",
        "components": {
            "stt": {"name": "MMA Speech Recognition Engine", "model": r.stt.name, "ownership": "in-house"},
            "tts": {"name": "MMA Voice Synthesis Engine", "model": r.tts.name, "ownership": "in-house"},
        },
        "status": "ready" if is_ready else "starting",
        "stt": r.stt.name,
        "tts": r.tts.name,
        "clone": r.clone.enabled,
        "stock_voices_count": len(stock),
        "features": ["ssml", "realtime", "mcp", "managed-keys"]
        + (["intents"] if r.intents is not None else [])
        + (["pitch"] if _pitch_available() else [])
        + (["embeddings"] if r.embedder is not None and r.embedder.enabled else []),
        "endpoints": [
            "GET /healthz",
            "GET /readyz",
            "GET /v1/models",
            "GET /v1/voices/stock",
            "GET /v1/voices",
            "POST /v1/audio/speech",
            "POST /v1/audio/transcriptions",
            "WS /v1/stream/stt",
            "WS /v1/stream/tts",
            "WS /v1/realtime",
            "POST /v1/intents/classify",
            "POST /v1/embeddings",
            "POST /v1/realtime/sessions",
            "GET /v1/me",
            "/v1/admin/keys (admin)",
            "POST /mcp (Model Context Protocol)",
        ],
    }
    accept = (request.headers.get("accept") or "").lower()
    if "text/html" in accept:
        voices_pills = "".join(
            f'<span style="display:inline-block;padding:3px 9px;border-radius:999px;background:#132030;border:1px solid #243b55;font-size:12px;margin:3px">{v}</span>'
            for v in map(html_lib.escape, stock[:28])
        )
        html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Self-Hosted Speech Service — Live Engine Status</title>
<style>
  body{{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#0b0f14;color:#e6edf3;padding:28px}}
  .wrap{{max-width:860px;margin:0 auto}}
  .card{{background:#111822;border:1px solid #1f2d3d;border-radius:14px;padding:22px;margin-bottom:16px}}
  .badge{{display:inline-block;padding:4px 11px;border-radius:999px;font-size:12px;font-weight:700;background:{"#0d3321" if is_ready else "#3b260b"};color:{"#3fb950" if is_ready else "#f0ad4e"};border:1px solid {"#238636" if is_ready else "#9e6a03"}}}
  code{{background:#0d1117;padding:2px 7px;border-radius:6px;color:#58a6ff;font-size:13px}}
  .grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-top:14px}}
  .kpi{{background:#0d131c;border:1px solid #1e2a3a;border-radius:10px;padding:12px}}
  .kpi b{{display:block;font-size:18px;margin-top:4px;color:#00f2fe}}
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <h1 style="margin:0;font-size:20px">⚡ MMA Digital Labs — Self-Hosted Speech Service</h1>
      <span class="badge">● {"ONLINE & READY" if is_ready else "STARTING"}</span>
    </div>
    <p style="color:#8b949e;margin:8px 0 0;font-size:14px">OpenAI-compatible REST &amp; Low-Latency WebSocket STT/TTS Microservice (linked to Voice Agent Console on port 5533).</p>
    <div class="grid">
      <div class="kpi"><span style="font-size:12px;color:#8b949e">STT Engine</span><b>{r.stt.name}</b></div>
      <div class="kpi"><span style="font-size:12px;color:#8b949e">TTS Engine</span><b>{r.tts.name}</b></div>
      <div class="kpi"><span style="font-size:12px;color:#8b949e">Stock Voices</span><b>{len(stock)} Ready</b></div>
      <div class="kpi"><span style="font-size:12px;color:#8b949e">Voice Cloning</span><b>{"Enabled" if r.clone.enabled else "Isolated/Off"}</b></div>
    </div>
  </div>
  <div class="card">
    <h2 style="margin:0 0 10px;font-size:15px">Available Stock Voices ({len(stock)})</h2>
    <div>{voices_pills}</div>
  </div>
  <div class="card">
    <h2 style="margin:0 0 10px;font-size:15px">Active REST &amp; WebSocket Endpoints</h2>
    <div style="line-height:1.9;font-size:13.5px">
      {"<br>".join(f"• <code>{ep}</code>" for ep in payload["endpoints"])}
    </div>
  </div>
</div>
</body>
</html>"""
        return HTMLResponse(html)
    return payload


@router.get("/healthz", include_in_schema=False)
async def healthz():
    return {"status": "ok"}


@router.get("/readyz", include_in_schema=False)
async def readyz(request: Request):
    r = rt(request)
    if not r.ready or not await r.clone.healthy():
        raise HTTPException(503, "not ready")
    return {"status": "ready", "stt": r.stt.name, "tts": r.tts.name, "clone": r.clone.enabled}


@router.get("/metrics", include_in_schema=False)
async def metrics_endpoint(p: Principal = Depends(require_auth)):
    if p.source == "managed" and not p.has("admin"):
        raise HTTPException(403, "Metrics need an admin key or a SPEECH_API_KEYS key")
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


@router.get("/v1/models")
async def list_models(request: Request, _: Principal = Depends(require_auth)):
    r = rt(request)
    return {
        "object": "list",
        "data": [
            {"id": r.settings.stt_model, "object": "model", "owned_by": "speech-service", "kind": "stt"},
            {"id": "whisper-1", "object": "model", "owned_by": "speech-service", "kind": "stt"},
            {"id": "kokoro", "object": "model", "owned_by": "speech-service", "kind": "tts"},
            {"id": "tts-1", "object": "model", "owned_by": "speech-service", "kind": "tts"},
        ],
    }


# ------------------------------------------------------------------ STT
@router.post("/v1/audio/transcriptions")
async def transcribe(
    request: Request,
    file: UploadFile = File(...),
    model: str = Form("whisper-1"),
    language: str | None = Form(None, max_length=32),
    response_format: str = Form("json"),
    word_timestamps: bool = Form(False),
    vad_filter: bool = Form(True),
    prompt: str | None = Form(None, max_length=2000),
    beam_size: int = Form(5, ge=1, le=10),
    p: Principal = Depends(require_scope("stt")),
):
    _ = model
    r = rt(request)
    s = r.settings
    if response_format not in RESULT_FORMATS:
        raise HTTPException(400, f"response_format must be one of {sorted(RESULT_FORMATS)}")
    await enforce_quota(r, p, "stt")
    tmp = s.data_dir / "tmp" / uuid.uuid4().hex
    try:
        await save_upload(file, tmp, s.max_upload_mb << 20)
        audio = await asyncio.to_thread(decode_file, tmp, s.max_audio_seconds)
    finally:
        tmp.unlink(missing_ok=True)
    if len(audio) / 16000 > s.sync_max_seconds:
        raise HTTPException(413, f"Audio over {s.sync_max_seconds}s: submit it to POST /v1/jobs/transcriptions")
    result = await r.transcribe(
        audio,
        language=_lang(request, language),
        word_timestamps=word_timestamps or response_format == "verbose_json",
        vad_filter=vad_filter,
        beam_size=beam_size,
        prompt=prompt,
    )
    await r.auth.meter(p, stt_seconds=len(audio) / 16000, requests=1)
    return render(result, response_format)


# ------------------------------------------------------------------ jobs
@router.post("/v1/jobs/transcriptions", status_code=202)
async def create_job(
    request: Request,
    file: UploadFile = File(...),
    language: str | None = Form(None, max_length=32),
    word_timestamps: bool = Form(True),
    vad_filter: bool = Form(True),
    prompt: str | None = Form(None, max_length=2000),
    beam_size: int = Form(5, ge=1, le=10),
    p: Principal = Depends(require_scope("stt")),
):
    r = rt(request)
    s = r.settings
    await enforce_quota(r, p, "stt")
    if r.jobs.queue.full():
        raise HTTPException(503, "Job queue full", headers={"Retry-After": "30"})
    params = {
        "language": _lang(request, language),
        "word_timestamps": word_timestamps,
        "vad_filter": vad_filter,
        "prompt": prompt,
        "beam_size": beam_size,
    }
    jid = await asyncio.to_thread(r.jobs.store.create, p.key_id, file.filename or "upload", params)
    try:
        await save_upload(file, r.jobs.upload_path(jid), s.max_upload_mb << 20)
    except BaseException:
        r.jobs.upload_path(jid).unlink(missing_ok=True)
        await asyncio.to_thread(r.jobs.store.abort_queued, jid)
        raise
    if not r.jobs.submit(jid):
        r.jobs.upload_path(jid).unlink(missing_ok=True)
        await asyncio.to_thread(r.jobs.store.abort_queued, jid)
        raise HTTPException(503, "Job queue full", headers={"Retry-After": "30"})
    return {"id": jid, "status": "queued"}


async def _owned_job(request: Request, jid: str, p: Principal) -> dict:
    job = await asyncio.to_thread(rt(request).jobs.store.get, jid)
    if not job or job["owner"] != p.key_id:
        raise HTTPException(404, "Job not found")
    return job


@router.get("/v1/jobs/{jid}")
async def job_status(request: Request, jid: str, p: Principal = Depends(require_scope("stt"))):
    j = await _owned_job(request, jid, p)
    return {k: j[k] for k in ("id", "status", "created", "updated", "filename", "error")}


@router.get("/v1/jobs/{jid}/result")
async def job_result(request: Request, jid: str, format: str = "verbose_json", p: Principal = Depends(require_scope("stt"))):
    j = await _owned_job(request, jid, p)
    if j["status"] != "completed":
        raise HTTPException(409, f"Job is {j['status']}")
    if format not in RESULT_FORMATS:
        raise HTTPException(400, f"format must be one of {sorted(RESULT_FORMATS)}")
    return render(json.loads(rt(request).jobs.result_path(jid).read_text()), format)


@router.delete("/v1/jobs/{jid}", status_code=204)
async def job_delete(request: Request, jid: str, p: Principal = Depends(require_scope("stt"))):
    j = await _owned_job(request, jid, p)
    if j["status"] in ("queued", "running"):
        raise HTTPException(409, "Job still active")
    r = rt(request)
    if not await asyncio.to_thread(r.jobs.store.delete, jid):
        raise HTTPException(409, "Job still active")
    r.jobs.result_path(jid).unlink(missing_ok=True)


# ------------------------------------------------------------------ TTS
class SpeechRequest(BaseModel):
    model: str = "kokoro"
    input: str = Field(min_length=1)
    voice: str = Field("af_heart")
    response_format: Literal["wav", "pcm", "ulaw", "flac", "mp3", "opus"] = "wav"
    speed: float = Field(1.0, ge=0.25, le=4.0)
    sample_rate: int | None = None
    stream: bool = False
    # Delivery controls for Chatterbox voices (ignored by Kokoro). They can also
    # arrive as query parameters, which is how the console passes each bot's
    # settings through Deepgram's OpenAI-compatible speak provider.
    exaggeration: float | None = Field(None, ge=0.25, le=2.0)
    temperature: float | None = Field(None, ge=0.3, le=1.5)
    # Language for cloned voices on a multilingual clone worker ("en", "es", "hi", ...).
    language: str | None = Field(None, pattern=r"^[a-z]{2}(-[A-Za-z]{2})?$")
    # SSML subset (app/ssml.py). None = auto-detect input starting with <speak>.
    ssml: bool | None = None

    @field_validator("voice", mode="before")
    @classmethod
    def _normalize_voice(cls, v: str) -> str:
        raw = str(v or "af_heart").strip()
        mapped = OPENAI_VOICE_ALIASES.get(raw.lower(), raw)
        if not VOICE_PATTERN.match(mapped):
            raise ValueError(f"Unknown voice format '{raw}'")
        return mapped


@router.get("/v1/voices/stock")
async def stock_voices(request: Request, _: Principal = Depends(require_scope("tts"))):
    from app.engines.tts_kokoro import voice_language

    voices = rt(request).tts.voices()
    return {"voices": voices, "aliases": OPENAI_VOICE_ALIASES, "languages": {v: voice_language(v) for v in voices}}


def _query_float(request: Request, name: str, fallback, lo: float, hi: float):
    raw = request.query_params.get(name)
    if raw is None or raw == "":
        return fallback
    try:
        value = float(raw)
    except ValueError:
        raise HTTPException(400, f"{name} must be a number")
    if not lo <= value <= hi:
        raise HTTPException(400, f"{name} must be between {lo} and {hi}")
    return value


def _style_from(request: Request, body: "SpeechRequest") -> dict:
    """Chatterbox delivery settings: body fields win, then query parameters."""
    style = {}
    exaggeration = body.exaggeration if body.exaggeration is not None else _query_float(request, "exaggeration", None, 0.25, 2.0)
    temperature = body.temperature if body.temperature is not None else _query_float(request, "temperature", None, 0.3, 1.5)
    if exaggeration is not None:
        style["exaggeration"] = exaggeration
    if temperature is not None:
        style["temperature"] = temperature
    language = getattr(body, "language", None) or request.query_params.get("language")
    if language and re.fullmatch(r"[a-z]{2}(-[A-Za-z]{2})?", language):
        style["language"] = language
    return style


@router.post("/v1/audio/speech")
async def speech(request: Request, body: SpeechRequest, p: Principal = Depends(require_scope("tts"))):
    from app.ssml import SSMLError, looks_like_ssml, plain_text

    r = rt(request)
    raw = body.input.strip()
    is_ssml = looks_like_ssml(raw) if body.ssml is None else body.ssml
    if is_ssml:
        try:
            from app.ssml import parse

            parse(raw)
        except SSMLError as exc:
            raise HTTPException(400, str(exc))
    text = plain_text(raw) if is_ssml else raw
    if not text or not any(ch.isalnum() for ch in text):
        raise HTTPException(400, "input must contain speakable text")
    if len(text) > r.settings.max_tts_chars:
        raise HTTPException(413, f"input exceeds {r.settings.max_tts_chars} characters")
    if body.voice.startswith("clone:") and not r.clone.enabled:
        raise HTTPException(501, "Voice cloning is not enabled on this deployment")
    if body.voice.startswith("clone:") and not p.has("clone"):
        raise HTTPException(403, "This API key lacks the 'clone' scope")
    await enforce_quota(r, p, "tts")
    await r.auth.meter(p, tts_chars=len(text), requests=1)
    style = _style_from(request, body)
    speed = _query_float(request, "speed", body.speed, 0.25, 4.0)
    try:
        if body.stream:
            enc_probe = StreamEncoder(body.response_format, 24000, body.sample_rate)
            gen = r.tts_chunks(raw, body.voice, speed, p.key_id, style, ssml=is_ssml)
            try:
                first = await gen.__anext__()
            except StopAsyncIteration:
                await gen.aclose()
                raise HTTPException(400, "Input produced no speakable audio")

            async def body_iter():
                enc = StreamEncoder(body.response_format, first[1], body.sample_rate)
                enc_sr = first[1]
                try:
                    out = enc.feed(first[0])
                    if out:
                        yield out
                    async for chunk, sr in gen:
                        if sr != enc_sr:
                            flushed = enc.finish()
                            if flushed:
                                yield flushed
                            enc = StreamEncoder(body.response_format, sr, body.sample_rate)
                            enc_sr = sr
                        out = enc.feed(chunk)
                        if out:
                            yield out
                    tail = enc.finish()
                    if tail:
                        yield tail
                finally:
                    await gen.aclose()

            return StreamingResponse(
                body_iter(),
                media_type=FORMAT_MIME[body.response_format],
                headers={"X-Sample-Rate": str(enc_probe.out_rate)},
            )
        parts, sr = [], 24000
        async for chunk, sr in r.tts_chunks(raw, body.voice, speed, p.key_id, style, ssml=is_ssml):
            parts.append(chunk)
        if not parts:
            raise HTTPException(400, "Input produced no speakable audio")
        data, mime = await asyncio.to_thread(
            encode_audio, np.concatenate(parts), sr, body.response_format, body.sample_rate
        )
        return Response(data, media_type=mime)
    except KeyError:
        raise HTTPException(404, "Voice not found")
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    except Busy:
        raise HTTPException(503, "TTS capacity exhausted", headers={"Retry-After": "2"})
    except CloneDisabled:
        raise HTTPException(501, "Voice cloning is not enabled on this deployment")


# ------------------------------------------------------------------ caller intents
class IntentRequest(BaseModel):
    text: str | None = Field(None, max_length=2000)
    texts: list[str] | None = Field(None, max_length=64)


@router.post("/v1/intents/classify")
async def classify_intents(request: Request, body: IntentRequest, p: Principal = Depends(require_scope("stt"))):
    """What does the caller want? affirm, deny, request_human, ask_if_bot, opt_out, repeat,
    unsure, frustrated, callback, wait, or answer (they are answering the question)."""
    r = rt(request)
    if r.intents is None:
        raise HTTPException(503, "Intent model not installed on this deployment (set SPEECH_INTENT_MODEL)")
    texts = body.texts if body.texts is not None else ([body.text] if body.text is not None else [])
    texts = [str(t)[:2000] for t in texts]
    if not texts or any(not t.strip() for t in texts):
        raise HTTPException(400, "Provide non-empty text or texts")
    results = await asyncio.to_thread(r.intents.classify, texts)
    await r.auth.meter(p, requests=1)
    payload = {"model": r.intents.name, "results": results}
    if body.text is not None and body.texts is None:
        payload.update(results[0])
    return payload


class EmbeddingRequest(BaseModel):
    input: str | list[str]
    model: str | None = None  # accepted for OpenAI compatibility; the deployment's model is used


@router.post("/v1/embeddings")
async def embeddings(request: Request, body: EmbeddingRequest, p: Principal = Depends(require_scope("stt"))):
    """OpenAI-compatible sentence embeddings (normalized), for matching caller questions to an
    agent's own FAQ / objection data without an LLM. Up to 256 inputs of 2000 chars per call."""
    r = rt(request)
    if r.embedder is None or not r.embedder.enabled:
        raise HTTPException(503, "Embeddings are disabled on this deployment (SPEECH_EMBED_MODEL=off)")
    texts = [body.input] if isinstance(body.input, str) else list(body.input)
    if not texts or len(texts) > 256 or any(not isinstance(t, str) or not t.strip() for t in texts):
        raise HTTPException(400, "input must be 1-256 non-empty strings")
    texts = [t[:2000] for t in texts]
    try:
        vecs = await asyncio.to_thread(r.embedder.embed, texts)
    except Exception as exc:  # model download / load failure
        log.warning("embedding failed: %s", exc)
        raise HTTPException(503, "Embedding model unavailable") from None
    await r.auth.meter(p, requests=1)
    return {
        "object": "list",
        "model": r.embedder.model_name,
        "data": [{"object": "embedding", "index": i, "embedding": v} for i, v in enumerate(vecs)],
        "usage": {"prompt_tokens": sum(len(t.split()) for t in texts), "total_tokens": sum(len(t.split()) for t in texts)},
    }


# ------------------------------------------------------------------ voice cloning registry
@router.post("/v1/voices", status_code=201)
async def create_voice(
    request: Request,
    file: UploadFile = File(...),
    name: str = Form(..., max_length=80),
    speaker_name: str = Form(..., max_length=120),
    consent_confirmed: bool = Form(...),
    consent_statement: str = Form(..., min_length=10, max_length=1000),
    p: Principal = Depends(require_scope("clone")),
):
    """Register a reference voice. Requires an explicit consent record from the speaker."""
    r = rt(request)
    if not r.clone.enabled:
        raise HTTPException(501, "Voice cloning is not enabled on this deployment")
    if not consent_confirmed:
        raise HTTPException(400, "consent_confirmed must be true: the speaker must have authorised this voice")
    tmp = r.settings.data_dir / "tmp" / uuid.uuid4().hex
    try:
        await save_upload(file, tmp, 50 << 20)
        pcm = await asyncio.to_thread(decode_file, tmp, 120, 24000)
    except AudioError as exc:
        raise HTTPException(400, str(exc))
    finally:
        tmp.unlink(missing_ok=True)
    try:
        meta = await asyncio.to_thread(
            r.voices.create,
            owner=p.key_id,
            name=name,
            speaker_name=speaker_name,
            consent_statement=consent_statement,
            pcm24k=pcm,
        )
    except AudioError as exc:
        raise HTTPException(400, str(exc))
    return {"id": meta["id"], "voice": f"clone:{meta['id']}", "name": name, "duration": meta["duration"]}


class PrerenderRequest(BaseModel):
    texts: list[str] = Field(..., min_length=1, max_length=2000)
    language: str | None = Field(None, pattern=r"^[a-z]{2}(-[A-Za-z]{2})?$")
    exaggeration: float | None = Field(None, ge=0.25, le=2.0)
    temperature: float | None = Field(None, ge=0.3, le=1.5)


@router.post("/v1/voices/{voice_id}/prerender", status_code=202)
async def prerender_voice(request: Request, voice_id: str, body: PrerenderRequest, p: Principal = Depends(require_scope("clone"))):
    """Generate fixed lines in a cloned voice ahead of time (one sentence per entry, written exactly
    as it will be sent at call time). Later requests for these sentences are served from the cache
    instantly, so a cloned voice is usable live even on CPU for everything except dynamic text."""
    r = rt(request)
    if not r.clone.enabled:
        raise HTTPException(501, "Voice cloning is not enabled on this deployment")
    vid = voice_id.removeprefix("clone:")
    try:
        r.voices.get(vid, p.key_id)
    except KeyError:
        raise HTTPException(404, "voice not found")
    style = {k: v for k, v in {"language": body.language, "exaggeration": body.exaggeration, "temperature": body.temperature}.items() if v is not None}
    texts = list(dict.fromkeys(" ".join(t.split())[:2000] for t in body.texts if t.strip()))
    todo = [t for t in texts if r._clone_cache_get(vid, t, style) is None]
    await enforce_quota(r, p, "tts")
    await r.auth.meter(p, tts_chars=sum(len(t) for t in todo), requests=1)
    status = r.prerender_status.setdefault(vid, {"queued": 0, "done": 0, "failed": 0})
    status["queued"] += len(todo)

    async def work():
        for t in todo:
            try:
                async with r.tts_gate:
                    audio, sr = await r.clone.synthesize(vid, t, style)
                r._clone_cache_put(vid, t, style, audio, sr)
                status["done"] += 1
            except Exception as exc:  # keep going; report the count
                status["failed"] += 1
                log.warning("prerender failed: %s", exc)

    task = asyncio.create_task(work())
    r.background.add(task)
    task.add_done_callback(r.background.discard)
    return {"voice": f"clone:{vid}", "sentences": len(texts), "already_cached": len(texts) - len(todo), "queued": len(todo)}


@router.get("/v1/voices/{voice_id}/prerender")
async def prerender_status(request: Request, voice_id: str, p: Principal = Depends(require_scope("clone"))):
    r = rt(request)
    vid = voice_id.removeprefix("clone:")
    try:
        r.voices.get(vid, p.key_id)
    except KeyError:
        raise HTTPException(404, "voice not found")
    cache = r.settings.data_dir / "voices" / vid / "cache"
    return {"voice": f"clone:{vid}", "cached_sentences": len(list(cache.glob("*.npz"))) if cache.is_dir() else 0, **r.prerender_status.get(vid, {"queued": 0, "done": 0, "failed": 0})}


@router.get("/v1/voices")
async def list_voices(request: Request, p: Principal = Depends(require_scope("tts"))):
    return {"voices": rt(request).voices.list(p.key_id)}


@router.delete("/v1/voices/{vid}", status_code=204)
async def delete_voice(request: Request, vid: str, p: Principal = Depends(require_scope("clone"))):
    try:
        rt(request).voices.delete(vid, p.key_id)
    except KeyError:
        raise HTTPException(404, "Voice not found")


def _pitch_available() -> bool:
    from app.prosody import AVAILABLE

    return AVAILABLE
