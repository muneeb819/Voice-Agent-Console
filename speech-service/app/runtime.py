from __future__ import annotations

import asyncio
import logging
import time

import numpy as np

from app import metrics
from app.auth import Authenticator
from app.config import Settings
from app.engines.base import Busy, Gate, aiter_blocking
from app.engines.vad import build_vad
from app.jobs import JobManager
from app.keystore import KeyStore
from app.voices import CloneClient, VoiceStore

log = logging.getLogger("runtime")


class Runtime:
    """Process-wide state: models are loaded once at startup and shared by every request."""

    def __init__(self, s: Settings, keys: KeyStore | None = None):
        self.settings = s
        self.keys = keys or KeyStore(s.data_dir / "keys.db")
        self.auth = Authenticator(s, self.keys)
        self.ready = False
        self.stt = self.tts = self.vad = None
        self.stt_gate = Gate(s.stt_concurrency, s.gate_timeout_seconds)
        self.tts_gate = Gate(s.tts_concurrency, s.gate_timeout_seconds)
        self.voices = VoiceStore(s.data_dir / "voices")
        self.clone = CloneClient(s.clone_url, s.clone_token)
        self.jobs = JobManager(self)
        self.intents = None

    async def startup(self) -> None:
        s = self.settings
        if s.backend == "fake":
            from app.engines.fake import FakeSTT, FakeTTS

            self.stt, self.tts = FakeSTT(), FakeTTS()
        else:
            from app.engines.stt_whisper import WhisperSTT
            from app.engines.tts_kokoro import KokoroTTS

            log.info("loading models", extra={"event": "load"})
            self.stt = await asyncio.to_thread(WhisperSTT, s)
            self.tts = await asyncio.to_thread(KokoroTTS, s)
        from app.intents import build_classifier

        self.intents = await asyncio.to_thread(build_classifier, s.intent_model, s.backend)
        self.vad = build_vad("energy" if s.backend == "fake" else s.vad, s.vad_energy_threshold)
        await self._warmup()
        await self.jobs.start()
        self.ready = True
        log.info("ready", extra={"event": "ready"})

    async def _warmup(self) -> None:
        s = self.settings
        tone = (0.15 * np.sin(2 * np.pi * 300 * np.arange(16000) / 16000)).astype(np.float32)
        await asyncio.to_thread(
            self.stt.transcribe,
            tone,
            language=s.stt_language,
            word_timestamps=False,
            vad=False,
            beam_size=1,
            batch_size=0,
            prompt=None,
        )
        if s.stt_batch_size > 0:
            await asyncio.to_thread(
                self.stt.transcribe,
                tone,
                language=s.stt_language,
                word_timestamps=False,
                vad=True,
                beam_size=1,
                batch_size=s.stt_batch_size,
                prompt=None,
            )
        await asyncio.to_thread(lambda: list(self.tts.stream("Ready.", s.tts_voice, 1.0)))

    async def shutdown(self) -> None:
        self.ready = False
        await self.jobs.stop()
        await self.clone.close()

    # ---- STT ----
    async def transcribe(
        self,
        audio: np.ndarray,
        *,
        mode: str = "sync",
        wait_forever: bool = False,
        language: str | None,
        word_timestamps: bool = False,
        vad_filter: bool = True,
        beam_size: int = 5,
        prompt: str | None = None,
        batch_size: int | None = None,
    ) -> dict:
        s = self.settings
        gate = self.stt_gate
        t0 = time.perf_counter()

        async def run() -> dict:
            return await asyncio.to_thread(
                self.stt.transcribe,
                audio,
                language=language,
                word_timestamps=word_timestamps,
                vad=vad_filter,
                beam_size=beam_size,
                batch_size=s.stt_batch_size if batch_size is None else batch_size,
                prompt=prompt,
            )

        try:
            if wait_forever:
                async with gate._sem:  # background jobs queue behind interactive traffic without timing out
                    result = await run()
            else:
                async with gate:
                    result = await run()
        except Busy:
            metrics.BUSY_REJECTIONS.labels("stt").inc()
            raise
        metrics.STT_AUDIO_SECONDS.labels(mode).inc(len(audio) / 16000)
        metrics.STT_PROC_SECONDS.labels(mode).observe(time.perf_counter() - t0)
        return result

    # ---- TTS ----
    async def tts_chunks(
        self, text: str, voice: str, speed: float, owner: str, style: dict | None = None, ssml: bool | None = None
    ):
        """Async iterator of (float32 chunk, sample_rate). Handles stock Kokoro voices and clone:<id> voices.

        SSML (app/ssml.py) is used when ssml=True, or auto-detected when the text starts with <speak>:
        each segment is synthesized at its own rate and exact silences are inserted for breaks."""
        from app.ssml import looks_like_ssml, parse, plain_text

        is_ssml = looks_like_ssml(text) if ssml is None else ssml
        segments = parse(text) if is_ssml else None  # SSMLError (a ValueError) -> 400 / WS error
        if is_ssml:
            text = plain_text(text) or text
        voice = {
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
        }.get(voice.strip().lower(), voice.strip())
        if voice.startswith("clone:"):
            vid = voice[6:]
            self.voices.get(vid, owner)  # KeyError if missing / not owned
            self.voices.audit_generation(owner, vid, len(text))
            metrics.TTS_CHARS.labels("clone").inc(len(text))
            t0 = time.perf_counter()
            try:
                async with self.tts_gate:
                    audio, sr = await self.clone.synthesize(vid, text, style or {})
            except Busy:
                metrics.BUSY_REJECTIONS.labels("tts").inc()
                raise
            metrics.TTS_FIRST_CHUNK.observe(time.perf_counter() - t0)
            yield audio, sr
            return
        if voice not in self.tts.voices():
            raise ValueError(f"Unknown voice '{voice}'")
        metrics.TTS_CHARS.labels("stock").inc(len(text))
        t0 = time.perf_counter()
        first = True
        sr = self.tts.sample_rate
        plan = segments if segments is not None else None
        try:
            async with self.tts_gate:
                if plan is None:
                    async for chunk in aiter_blocking(lambda: self.tts.stream(text, voice, speed)):
                        if first:
                            metrics.TTS_FIRST_CHUNK.observe(time.perf_counter() - t0)
                            first = False
                        yield chunk, sr
                    return
                for seg in plan:
                    if not seg.text.strip():
                        if seg.pause_ms and not first:  # leading silence would only add latency
                            yield np.zeros(int(sr * seg.pause_ms / 1000), dtype=np.float32), sr
                        continue
                    rate = max(0.25, min(4.0, speed * seg.rate))
                    async for chunk in aiter_blocking(lambda t=seg.text, r=rate: self.tts.stream(t, voice, r)):
                        if first:
                            metrics.TTS_FIRST_CHUNK.observe(time.perf_counter() - t0)
                            first = False
                        yield chunk, sr
        except Busy:
            metrics.BUSY_REJECTIONS.labels("tts").inc()
            raise
