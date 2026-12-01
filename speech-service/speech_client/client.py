from __future__ import annotations

import asyncio
import os
import time
from pathlib import Path
from typing import Any

import httpx

DEFAULT_URL = "http://127.0.0.1:8000"


class SpeechAPIError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(f"HTTP {status}: {message}")
        self.status, self.message = status, message


def _error_message(r: httpx.Response) -> str:
    try:
        body = r.json()
    except ValueError:
        return r.text[:500] or r.reason_phrase
    if isinstance(body, dict):
        if isinstance(body.get("error"), dict):
            return str(body["error"].get("message"))
        detail = body.get("detail")
        if isinstance(detail, list):  # pydantic validation errors
            return "; ".join(f"{'.'.join(map(str, d.get('loc', [])))}: {d.get('msg')}" for d in detail)
        if detail:
            return str(detail)
    return str(body)[:500]


def _settings(base_url: str | None, api_key: str | None) -> tuple[str, str]:
    url = (base_url or os.environ.get("SPEECH_URL") or DEFAULT_URL).rstrip("/")
    key = api_key or os.environ.get("SPEECH_API_KEY") or ""
    if not key:
        raise ValueError("No API key: pass api_key=... or set SPEECH_API_KEY")
    return url, key


def _audio_arg(audio: str | Path | bytes, filename: str | None) -> tuple[str, bytes]:
    if isinstance(audio, (bytes, bytearray)):
        return filename or "audio.wav", bytes(audio)
    p = Path(audio).expanduser()
    return filename or p.name, p.read_bytes()


def _speech_body(text: str, voice: str, format: str, speed: float, sample_rate: int | None, **extra) -> dict:
    body = {"model": "kokoro", "input": text, "voice": voice, "response_format": format, "speed": speed}
    if sample_rate:
        body["sample_rate"] = sample_rate
    body.update({k: v for k, v in extra.items() if v is not None})
    return body


class AsyncSpeechClient:
    """Async REST client. Everything needs only ``base_url`` + ``api_key`` (or SPEECH_URL / SPEECH_API_KEY)."""

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        *,
        timeout: float = 300.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.base_url, self.api_key = _settings(base_url, api_key)
        self._http = httpx.AsyncClient(
            base_url=self.base_url,
            headers={"Authorization": f"Bearer {self.api_key}"},
            timeout=timeout,
            transport=transport,
        )

    async def __aenter__(self) -> "AsyncSpeechClient":
        return self

    async def __aexit__(self, *exc) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _req(self, method: str, path: str, **kw) -> httpx.Response:
        r = await self._http.request(method, path, **kw)
        if r.status_code >= 400:
            raise SpeechAPIError(r.status_code, _error_message(r))
        return r

    # ---- discovery / account
    async def status(self) -> dict:
        return (await self._req("GET", "/", headers={"Accept": "application/json"})).json()

    async def me(self) -> dict:
        return (await self._req("GET", "/v1/me")).json()

    async def stock_voices(self) -> dict:
        return (await self._req("GET", "/v1/voices/stock")).json()

    async def cloned_voices(self) -> list[dict]:
        return (await self._req("GET", "/v1/voices")).json()["voices"]

    # ---- STT
    async def transcribe(
        self,
        audio: str | Path | bytes,
        *,
        filename: str | None = None,
        language: str | None = None,
        timestamps: bool = False,
        prompt: str | None = None,
    ) -> dict:
        """Transcribe a file (<= server sync limit, default 10 min). Returns verbose JSON."""
        name, data = _audio_arg(audio, filename)
        form: dict[str, Any] = {"response_format": "verbose_json", "word_timestamps": str(timestamps).lower()}
        if language:
            form["language"] = language
        if prompt:
            form["prompt"] = prompt
        r = await self._req("POST", "/v1/audio/transcriptions", files={"file": (name, data)}, data=form)
        return r.json()

    async def submit_job(self, audio: str | Path | bytes, *, filename: str | None = None, language: str | None = None) -> str:
        name, data = _audio_arg(audio, filename)
        form = {"language": language} if language else {}
        r = await self._req("POST", "/v1/jobs/transcriptions", files={"file": (name, data)}, data=form)
        return r.json()["id"]

    async def job(self, job_id: str) -> dict:
        return (await self._req("GET", f"/v1/jobs/{job_id}")).json()

    async def job_result(self, job_id: str) -> dict:
        return (await self._req("GET", f"/v1/jobs/{job_id}/result", params={"format": "verbose_json"})).json()

    async def transcribe_long(
        self,
        audio: str | Path | bytes,
        *,
        filename: str | None = None,
        language: str | None = None,
        poll_every: float = 2.0,
        timeout: float = 3600.0,
    ) -> dict:
        """Submit a background job and wait for it (any length up to the server maximum)."""
        jid = await self.submit_job(audio, filename=filename, language=language)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            info = await self.job(jid)
            if info["status"] == "completed":
                return await self.job_result(jid)
            if info["status"] == "failed":
                raise SpeechAPIError(422, info.get("error") or "job failed")
            await asyncio.sleep(poll_every)
        raise TimeoutError(f"job {jid} still running after {timeout}s")

    # ---- TTS
    async def speak(
        self,
        text: str,
        *,
        voice: str = "af_heart",
        format: str = "mp3",
        speed: float = 1.0,
        sample_rate: int | None = None,
        **style,
    ) -> bytes:
        """Synthesize speech. format: wav | mp3 | flac | opus | pcm | ulaw."""
        r = await self._req("POST", "/v1/audio/speech", json=_speech_body(text, voice, format, speed, sample_rate, **style))
        return r.content

    async def speak_stream(self, text: str, *, voice: str = "af_heart", format: str = "pcm", speed: float = 1.0, sample_rate: int | None = None):
        """Async iterator of raw audio chunks as they are generated (format pcm or ulaw)."""
        body = _speech_body(text, voice, format, speed, sample_rate, stream=True)
        async with self._http.stream("POST", "/v1/audio/speech", json=body) as r:
            if r.status_code >= 400:
                await r.aread()
                raise SpeechAPIError(r.status_code, _error_message(r))
            async for chunk in r.aiter_bytes():
                yield chunk


class SpeechClient:
    """Blocking REST client with the same methods as AsyncSpeechClient (except streaming)."""

    def __init__(self, base_url: str | None = None, api_key: str | None = None, *, timeout: float = 300.0):
        self.base_url, self.api_key = _settings(base_url, api_key)
        self._http = httpx.Client(base_url=self.base_url, headers={"Authorization": f"Bearer {self.api_key}"}, timeout=timeout)

    def __enter__(self) -> "SpeechClient":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def close(self) -> None:
        self._http.close()

    def _req(self, method: str, path: str, **kw) -> httpx.Response:
        r = self._http.request(method, path, **kw)
        if r.status_code >= 400:
            raise SpeechAPIError(r.status_code, _error_message(r))
        return r

    def status(self) -> dict:
        return self._req("GET", "/", headers={"Accept": "application/json"}).json()

    def me(self) -> dict:
        return self._req("GET", "/v1/me").json()

    def stock_voices(self) -> dict:
        return self._req("GET", "/v1/voices/stock").json()

    def transcribe(self, audio: str | Path | bytes, *, filename: str | None = None, language: str | None = None, timestamps: bool = False, prompt: str | None = None) -> dict:
        name, data = _audio_arg(audio, filename)
        form: dict[str, Any] = {"response_format": "verbose_json", "word_timestamps": str(timestamps).lower()}
        if language:
            form["language"] = language
        if prompt:
            form["prompt"] = prompt
        return self._req("POST", "/v1/audio/transcriptions", files={"file": (name, data)}, data=form).json()

    def transcribe_long(self, audio: str | Path | bytes, *, filename: str | None = None, language: str | None = None, poll_every: float = 2.0, timeout: float = 3600.0) -> dict:
        name, data = _audio_arg(audio, filename)
        jid = self._req("POST", "/v1/jobs/transcriptions", files={"file": (name, data)}, data={"language": language} if language else {}).json()["id"]
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            info = self._req("GET", f"/v1/jobs/{jid}").json()
            if info["status"] == "completed":
                return self._req("GET", f"/v1/jobs/{jid}/result", params={"format": "verbose_json"}).json()
            if info["status"] == "failed":
                raise SpeechAPIError(422, info.get("error") or "job failed")
            time.sleep(poll_every)
        raise TimeoutError(f"job {jid} still running after {timeout}s")

    def speak(self, text: str, *, voice: str = "af_heart", format: str = "mp3", speed: float = 1.0, sample_rate: int | None = None, **style) -> bytes:
        return self._req("POST", "/v1/audio/speech", json=_speech_body(text, voice, format, speed, sample_rate, **style)).content

    def realtime_token(self) -> dict:
        """Single-use browser token for wss://.../v1/realtime?token=... (mint on your backend)."""
        return self._req("POST", "/v1/realtime/sessions").json()
