"""Reusable realtime building blocks shared by /v1/stream/stt, /v1/stream/tts and /v1/realtime.

LiveSTT  - VAD-endpointed streaming transcription (partials + finals) over PCM16 or G.711 mu-law.
Speaker  - queued, interruptible streaming TTS (barge-in safe: the GPU slot is released at once).
"""
from __future__ import annotations

import asyncio
import logging
import time
from contextlib import aclosing
from typing import Awaitable, Callable

import numpy as np

from app.audio import AudioError, StreamEncoder, pcm16_to_float, resample, ulaw_to_float
from app.engines.base import Busy

log = logging.getLogger("live")
SR = 16000
Emit = Callable[[dict], Awaitable[None]]


def build_stt_config(settings, overrides: dict | None, default_rate: int | None = None) -> dict:
    """Validate a client STT config. Raises ValueError with a client-safe message.

    ``default_rate`` None means "by encoding" (8 kHz for mu-law, 16 kHz for PCM)."""
    cfg = {
        "language": settings.stt_language,
        "sample_rate": default_rate,
        "encoding": "pcm",  # pcm (s16le) | ulaw (G.711 mu-law)
        "endpoint_ms": settings.live_endpoint_ms,
        "partials": True,
        # Emit {"type": "speech_start"} the moment the VAD hears the caller start talking. A media
        # gateway uses it for barge-in: stop the agent's audio before any transcript exists.
        "speech_events": False,
        "prompt": None,
    }
    if overrides is not None:
        if not isinstance(overrides, dict):
            raise ValueError("config must be a JSON object")
        cfg.update({k: v for k, v in overrides.items() if k in cfg})
    if not isinstance(cfg["language"], str) or len(cfg["language"]) > 32:
        raise ValueError("language must be a short string")
    if cfg["prompt"] is not None and (not isinstance(cfg["prompt"], str) or len(cfg["prompt"]) > 2000):
        raise ValueError("prompt must be at most 2000 characters")
    if not isinstance(cfg["speech_events"], bool):
        raise ValueError("speech_events must be true or false")
    if not isinstance(cfg["partials"], bool):
        raise ValueError("partials must be boolean")
    encoding = str(cfg["encoding"]).lower()
    if encoding not in ("pcm", "linear16", "ulaw", "mulaw"):
        raise ValueError("encoding must be pcm or ulaw")
    cfg["encoding"] = "ulaw" if encoding in ("ulaw", "mulaw") else "pcm"
    try:
        rate = int(cfg["sample_rate"] or (8000 if cfg["encoding"] == "ulaw" else SR))
    except (TypeError, ValueError):
        raise ValueError("sample_rate must be an integer") from None
    if rate not in (8000, 16000, 24000, 48000):
        raise ValueError("sample_rate must be 8000/16000/24000/48000")
    cfg["sample_rate"] = rate
    try:
        endpoint_ms = int(cfg["endpoint_ms"])
    except (TypeError, ValueError):
        raise ValueError("endpoint_ms must be an integer") from None
    if not 100 <= endpoint_ms <= 5000:
        raise ValueError("endpoint_ms must be between 100 and 5000")
    cfg["endpoint_ms"] = endpoint_ms
    return cfg


class LiveSTT:
    def __init__(self, rt, cfg: dict, emit: Emit, on_speech_start: Callable[[], Awaitable[None]] | None = None):
        self.rt, self.cfg, self.emit, self.on_speech_start = rt, cfg, emit, on_speech_start
        s = rt.settings
        self.is_ulaw = cfg["encoding"] == "ulaw"
        self.in_rate = cfg["sample_rate"]
        self.language = None if cfg["language"] == "auto" else cfg["language"]
        self.endpoint = cfg["endpoint_ms"] * SR // 1000
        self.max_utt = s.live_max_utterance_s * SR
        self.partial_ms = s.live_partial_interval_ms
        self.idle = np.zeros(0, dtype=np.float32)  # rolling pre-roll while waiting for speech
        self.utt = np.zeros(0, dtype=np.float32)  # current utterance (includes pre-roll)
        self.in_speech = False
        self.since_check = 0
        self.total = 0  # samples received at 16 kHz -> billing seconds
        self.last_partial = time.monotonic()
        self.started_at = 0.0

    @property
    def seconds(self) -> float:
        return self.total / SR

    async def feed(self, data: bytes) -> None:
        samples = ulaw_to_float(data) if self.is_ulaw else pcm16_to_float(data)
        x = await asyncio.to_thread(resample, samples, self.in_rate, SR) if self.in_rate != SR else samples
        self.total += len(x)
        self.since_check += len(x)
        if self.in_speech:
            self.utt = np.concatenate([self.utt, x])
        else:
            self.idle = np.concatenate([self.idle, x])[-int(0.5 * SR):]
        if self.since_check < int(0.2 * SR):
            return
        self.since_check = 0
        rt = self.rt
        if not self.in_speech:
            sp = await asyncio.to_thread(rt.vad.spans, self.idle)
            if sp and sum(e - b for b, e in sp) >= int(0.1 * SR):
                self.in_speech, self.utt = True, self.idle.copy()
                self.started_at = (self.total - len(self.utt)) / SR
                self.last_partial = time.monotonic()
                if self.on_speech_start is not None:
                    await self.on_speech_start()
            return
        tail = self.utt[-2 * SR:]
        sp = await asyncio.to_thread(rt.vad.spans, tail)
        trailing = len(tail) - (sp[-1][1] if sp else 0)
        if trailing >= self.endpoint or len(self.utt) >= self.max_utt:
            await self.finalize()
        elif (
            self.cfg["partials"]
            and not rt.stt_gate.busy
            and (time.monotonic() - self.last_partial) * 1000 >= self.partial_ms
        ):
            self.last_partial = time.monotonic()
            try:
                res = await self._run(self.utt, beam_size=1)
                if res["text"]:
                    await self.emit({"type": "partial", "text": res["text"]})
            except Busy:
                pass

    async def _run(self, audio: np.ndarray, beam_size: int) -> dict:
        return await self.rt.transcribe(
            audio,
            mode="live",
            language=self.language,
            vad_filter=False,
            beam_size=beam_size,
            prompt=self.cfg["prompt"],
            batch_size=0,
        )

    async def finalize(self) -> None:
        audio, t_start = self.utt, self.started_at
        self.utt, self.idle, self.in_speech = np.zeros(0, dtype=np.float32), np.zeros(0, dtype=np.float32), False
        if len(audio) < int(0.3 * SR):
            return
        try:
            res = await self._run(audio, beam_size=3)
        except Busy:
            await self.emit({"type": "error", "message": "busy"})
            return
        if res["text"]:
            await self.emit({
                "type": "final",
                "text": res["text"],
                "start": round(t_start, 2),
                "end": round(t_start + len(audio) / SR, 2),
            })


def validate_tts_config(candidate: dict, current: dict) -> dict:
    """Return a validated copy of ``current`` updated with ``candidate``. Raises ValueError."""
    candidate = {k: v for k, v in candidate.items() if k in current}
    try:
        if not isinstance(candidate.get("voice", current["voice"]), str):
            raise ValueError("voice must be a string")
        speed = float(candidate.get("speed", current["speed"]))
        if not 0.25 <= speed <= 4.0:
            raise ValueError("speed must be between 0.25 and 4")
        fmt = candidate.get("format", current["format"])
        StreamEncoder(fmt, 24000, candidate.get("sample_rate", current["sample_rate"]))
        candidate["speed"] = speed
    except (TypeError, AudioError) as exc:
        raise ValueError(str(exc)) from exc
    return {**current, **candidate}


class Speaker:
    """Sequential, cancellable TTS. JSON events go to ``emit``; audio bytes go to ``send_bytes``.

    ``event_names`` lets /v1/realtime use namespaced events (audio.start/audio.done) while
    /v1/stream/tts keeps its original start/done names.
    """

    def __init__(
        self,
        rt,
        principal,
        cfg: dict,
        emit: Emit,
        send_bytes: Callable[[bytes], Awaitable[None]],
        on_text: Callable[[str], Awaitable[None]] | None = None,
        event_names: tuple[str, str] = ("start", "done"),
    ):
        self.rt, self.p, self.cfg = rt, principal, cfg
        self.emit, self.send_bytes, self.on_text = emit, send_bytes, on_text
        self.ev_start, self.ev_done = event_names
        self.queue: asyncio.Queue = asyncio.Queue(maxsize=32)
        self.epoch = 0
        self.task: asyncio.Task | None = None
        self.worker = asyncio.create_task(self._consumer())

    @property
    def speaking(self) -> bool:
        return self.task is not None or not self.queue.empty()

    def enqueue(self, text: str, sid) -> str | None:
        """Queue an utterance. Returns an error message instead of raising."""
        text = str(text or "").strip()
        if not text or not any(ch.isalnum() for ch in text) or len(text) > self.rt.settings.max_tts_chars:
            return "invalid text length"
        if self.queue.full():
            return "too many queued requests"
        self.queue.put_nowait({"id": sid, "text": text, "epoch": self.epoch})
        return None

    async def cancel(self) -> bool:
        """Barge-in: drop queued speech and stop the current utterance now. Returns True if anything stopped."""
        had = self.speaking
        self.epoch += 1
        while not self.queue.empty():
            self.queue.get_nowait()
        task = self.task
        if task:
            task.cancel()
            try:
                await task
            except BaseException:  # noqa: BLE001
                pass
        return had

    async def close(self) -> None:
        self.worker.cancel()
        if self.task:
            self.task.cancel()

    async def _consumer(self) -> None:
        while True:
            item = await self.queue.get()
            if item["epoch"] != self.epoch:
                continue
            self.task = asyncio.create_task(self._speak(item))
            try:
                await self.task
            except asyncio.CancelledError:
                if not self.task.cancelled():
                    raise  # consumer itself cancelled
            finally:
                self.task = None

    async def _speak(self, item: dict) -> None:
        if item["epoch"] != self.epoch:
            return
        sid, cfg = item.get("id"), dict(self.cfg)
        try:
            if self.on_text is not None:
                await self.on_text(item["text"])
            enc: StreamEncoder | None = None
            enc_sr: int | None = None
            started = False
            # aclosing ensures rt.tts_gate Semaphore is released immediately on barge-in cancel
            async with aclosing(
                self.rt.tts_chunks(item["text"], cfg["voice"], float(cfg["speed"]), self.p.key_id)
            ) as gen:
                async for chunk, sr in gen:
                    if item["epoch"] != self.epoch:
                        return
                    if enc is None or enc_sr != sr:
                        if enc is not None:
                            flushed = enc.finish()
                            if flushed and item["epoch"] == self.epoch:
                                await self.send_bytes(flushed)
                        enc = StreamEncoder(cfg["format"], sr, cfg["sample_rate"])
                        enc_sr = sr
                        if not started:
                            await self.emit({"type": self.ev_start, "id": sid, "sample_rate": enc.out_rate, "format": cfg["format"]})
                            started = True
                    out = enc.feed(chunk)
                    if out and item["epoch"] == self.epoch:
                        await self.send_bytes(out)
            if item["epoch"] != self.epoch:
                return
            tail = enc.finish() if (started and enc is not None) else b""
            if tail:
                await self.send_bytes(tail)
            await self.emit({"type": self.ev_done, "id": sid})
        except asyncio.CancelledError:
            raise
        except Busy:
            await self.emit({"type": "error", "id": sid, "message": "busy"})
        except (ValueError, KeyError, AudioError) as exc:
            await self.emit({"type": "error", "id": sid, "message": str(exc)})
        except Exception:  # noqa: BLE001
            log.exception("tts utterance failed")
            await self.emit({"type": "error", "id": sid, "message": "synthesis failed"})
