from __future__ import annotations

import asyncio
import json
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
        self.clone = CloneClient(s.clone_url, s.clone_token, s.clone_timeout_seconds)
        self.jobs = JobManager(self)
        self.intents = None
        self.embedder = None
        self.prerender_status: dict[str, dict[str, int]] = {}
        self.background: set = set()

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
        from app.embeddings import build_embedder

        self.embedder = build_embedder(s.embed_model, s.backend)  # loads lazily on first use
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

    # ---- clone sentence cache ----
    # Cloned voices are slow to generate on CPU (several seconds per sentence), but most of what a
    # voice agent says is fixed text. Each synthesized sentence is kept on disk per voice + language
    # + delivery settings, so a line is generated once and replayed instantly afterwards (see
    # POST /v1/voices/{id}/prerender). Deleting the voice deletes its cache.
    def _clone_cache_path(self, vid: str, text: str, style: dict):
        import hashlib

        key = json.dumps({"t": " ".join(text.split()), "l": style.get("language") or "en", "e": style.get("exaggeration"), "temp": style.get("temperature")}, sort_keys=True)
        return self.settings.data_dir / "voices" / vid / "cache" / (hashlib.sha256(key.encode()).hexdigest()[:40] + ".npz")

    def _clone_cache_get(self, vid: str, text: str, style: dict):
        p = self._clone_cache_path(vid, text, style)
        if not p.is_file():
            return None
        try:
            with np.load(p) as z:
                return z["audio"].astype(np.float32), int(z["sr"])
        except Exception:
            return None

    def _clone_cache_put(self, vid: str, text: str, style: dict, audio, sr: int) -> None:
        p = self._clone_cache_path(vid, text, style)
        if not p.parent.parent.is_dir():  # voice was deleted meanwhile
            return
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(".tmp.npz")
            np.savez_compressed(tmp, audio=np.asarray(audio, dtype=np.float32), sr=np.array(sr))
            tmp.replace(p)
        except OSError:
            pass

    # ---- TTS ----
    async def tts_chunks(
        self, text: str, voice: str, speed: float, owner: str, style: dict | None = None, ssml: bool | None = None
    ):
        """Async iterator of (float32 chunk, sample_rate), synthesized AHEAD of the consumer.

        Without read-ahead, sentence N+1 only starts once sentence N has been handed over, so a short
        sentence followed by a long one leaves the line silent while the long one is made (measured:
        1.3-1.4 s gaps mid-turn on 2 CPU cores). A producer task keeps synthesizing into a buffer while
        audio is being played; cancelling the consumer (barge-in, hang-up) cancels the producer."""
        agen = self._tts_chunks(text, voice, speed, owner, style, ssml)
        q: asyncio.Queue = asyncio.Queue(maxsize=256)
        end = object()

        async def pump() -> None:
            try:
                async for item in agen:
                    await q.put(item)
                await q.put(end)
            except BaseException as exc:  # noqa: BLE001 - forwarded to the consumer
                await q.put(exc)

        task = asyncio.create_task(pump())
        try:
            while True:
                item = await q.get()
                if item is end:
                    break
                if isinstance(item, BaseException):
                    raise item
                yield item
        finally:
            task.cancel()
            try:
                await task
            except BaseException:  # noqa: BLE001
                pass
            await agen.aclose()

    async def _tts_chunks(
        self, text: str, voice: str, speed: float, owner: str, style: dict | None = None, ssml: bool | None = None
    ):
        """Async iterator of (float32 chunk, sample_rate). Handles stock Kokoro voices and clone:<id> voices.

        SSML (app/ssml.py) is used when ssml=True, or auto-detected when the text starts with <speak>:
        each segment is synthesized at its own rate and exact silences are inserted for breaks."""
        from app.prosody import shift_pitch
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
            plan = segments or [None]
            first = True
            try:
                async with self.tts_gate:
                    for seg in plan:
                        if seg is not None and not seg.text.strip():
                            if seg.pause_ms and not first:
                                yield np.zeros(int(csr * seg.pause_ms / 1000), dtype=np.float32), csr
                            continue
                        seg_text = text if seg is None else seg.text
                        cached = self._clone_cache_get(vid, seg_text, style or {})
                        if cached is not None:
                            audio, csr = cached
                        else:
                            audio, csr = await self.clone.synthesize(vid, seg_text, style or {})
                            self._clone_cache_put(vid, seg_text, style or {}, audio, csr)
                        if seg is not None and seg.pitch:
                            audio = await asyncio.to_thread(shift_pitch, audio, csr, seg.pitch)
                        if first:
                            metrics.TTS_FIRST_CHUNK.observe(time.perf_counter() - t0)
                            first = False
                        yield audio, csr
            except Busy:
                metrics.BUSY_REJECTIONS.labels("tts").inc()
                raise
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
                        if seg.pitch:
                            chunk = await asyncio.to_thread(shift_pitch, chunk, sr, seg.pitch)
                        if first:
                            metrics.TTS_FIRST_CHUNK.observe(time.perf_counter() - t0)
                            first = False
                        yield chunk, sr
        except Busy:
            metrics.BUSY_REJECTIONS.labels("tts").inc()
            raise
