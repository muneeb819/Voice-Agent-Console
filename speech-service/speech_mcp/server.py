from __future__ import annotations

import asyncio
import base64
import binascii
import ipaddress
import json
import re
import socket
import time
import uuid
from pathlib import Path
from typing import Annotated, Callable, Literal
from urllib.parse import urlparse

import httpx
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import AudioContent, TextContent, ToolAnnotations
from pydantic import Field

from speech_client.client import AsyncSpeechClient, SpeechAPIError

INSTRUCTIONS = """Self-hosted speech service: speech-to-text (Faster-Whisper) and text-to-speech (Kokoro-82M).
- transcribe_audio: turn a recording into text (any length; long files run as a background job).
- synthesize_speech: turn text into an audio file. Use list_voices to pick a voice (default af_heart, US female).
- get_usage: see this API key's limits and how much of the monthly quota is used."""

AUDIO_MIME = {"mp3": "audio/mpeg", "wav": "audio/wav", "flac": "audio/flac", "opus": "audio/ogg"}
AUDIO_EXT = {"mp3": ".mp3", "wav": ".wav", "flac": ".flac", "opus": ".ogg"}

ClientFactory = Callable[[Context], AsyncSpeechClient]


class ToolInputError(ValueError):
    pass


def _is_public_host(host: str) -> bool:
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            return False
    return True


async def _download(url: str, max_bytes: int, public_only: bool) -> tuple[bytes, str]:
    u = urlparse(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ToolInputError("audio_url must be an http(s) URL")
    if public_only and not await asyncio.to_thread(_is_public_host, u.hostname):
        raise ToolInputError("audio_url must point to a public internet host")
    name = Path(u.path).name or "audio"
    buf = bytearray()
    # Redirects are not followed when public_only: each hop would need the same host check.
    async with httpx.AsyncClient(timeout=60, follow_redirects=not public_only) as http:
        async with http.stream("GET", url) as r:
            if r.status_code >= 400:
                raise ToolInputError(f"Download failed: HTTP {r.status_code}")
            async for chunk in r.aiter_bytes():
                buf += chunk
                if len(buf) > max_bytes:
                    raise ToolInputError(f"Audio larger than {max_bytes >> 20} MB")
    return bytes(buf), name


def build_server(
    client_factory: ClientFactory,
    *,
    mode: Literal["local", "hosted"] = "local",
    allow_urls: bool = True,
    max_audio_mb: int = 25,
    output_dir: Path | None = None,
) -> MCPServer:
    """Build the MCP server. ``mode="local"`` may read/write files on this machine; ``"hosted"`` never does."""
    mcp = MCPServer(name="speech-service", title="Self-hosted Speech (STT + TTS)", instructions=INSTRUCTIONS, version="1.0.0")
    max_bytes = max_audio_mb << 20
    local = mode == "local"
    out_dir = (output_dir or Path.home() / "speech-mcp-output").expanduser()

    async def load_audio(audio_path: str | None, audio_url: str | None, audio_base64: str | None, filename: str | None) -> tuple[bytes, str]:
        given = [x for x in (audio_path, audio_url, audio_base64) if x]
        if len(given) != 1:
            raise ToolInputError("Give exactly one of audio_path, audio_url or audio_base64")
        if audio_path:
            if not local:
                raise ToolInputError("audio_path only works with the local (stdio) MCP server; use audio_url or audio_base64")
            p = Path(audio_path).expanduser()
            if not p.is_file():
                raise ToolInputError(f"No such file: {p}")
            if p.stat().st_size > max_bytes:
                raise ToolInputError(f"File larger than {max_audio_mb} MB")
            return await asyncio.to_thread(p.read_bytes), filename or p.name
        if audio_url:
            if not allow_urls:
                raise ToolInputError("audio_url is disabled on this server (SPEECH_MCP_ALLOW_URLS=false); send audio_base64")
            data, name = await _download(audio_url, max_bytes, public_only=not local)
            return data, filename or name
        raw = re.sub(r"^data:[^,]*,", "", audio_base64.strip())
        if len(raw) * 3 // 4 > max_bytes:
            raise ToolInputError(f"Audio larger than {max_audio_mb} MB")
        try:
            return base64.b64decode(raw, validate=True), filename or "audio.wav"
        except (binascii.Error, ValueError):
            raise ToolInputError("audio_base64 is not valid base64") from None

    def shape(result: dict, timestamps: bool) -> dict:
        out = {
            "text": result.get("text", ""),
            "language": result.get("language"),
            "duration_seconds": round(float(result.get("duration") or 0), 2),
        }
        if timestamps:
            out["segments"] = [
                {"start": round(s["start"], 2), "end": round(s["end"], 2), "text": s["text"].strip()}
                for s in result.get("segments", [])
            ]
        return out

    async def wait_job(client: AsyncSpeechClient, jid: str, ctx: Context, wait_seconds: float, timestamps: bool) -> dict:
        deadline = time.monotonic() + wait_seconds
        while True:
            info = await client.job(jid)
            if info["status"] == "completed":
                return {"job_id": jid, "status": "completed", **shape(await client.job_result(jid), timestamps)}
            if info["status"] == "failed":
                return {"job_id": jid, "status": "failed", "error": info.get("error")}
            if time.monotonic() >= deadline:
                return {
                    "job_id": jid,
                    "status": info["status"],
                    "note": "Still transcribing. Call get_transcription_job with this job_id to fetch the result.",
                }
            await ctx.report_progress(min(wait_seconds, time.monotonic() - (deadline - wait_seconds)), wait_seconds, f"job {info['status']}")
            await asyncio.sleep(2)

    def fail(exc: Exception) -> str:
        if isinstance(exc, SpeechAPIError):
            hint = {
                401: " Check the API key.",
                403: " This API key is missing the needed scope.",
                429: " Rate limit or monthly quota reached; see get_usage.",
                503: " The server is busy; retry in a few seconds.",
            }.get(exc.status, "")
            return f"Speech service error {exc.status}: {exc.message}.{hint}"
        return str(exc)

    # ------------------------------------------------------------------ tools
    @mcp.tool(
        title="Transcribe audio",
        annotations=ToolAnnotations(readOnlyHint=True, openWorldHint=True),
    )
    async def transcribe_audio(
        ctx: Context,
        audio_path: Annotated[str | None, Field(description="Path to an audio/video file on this computer (local server only)")] = None,
        audio_url: Annotated[str | None, Field(description="Public http(s) URL of the recording")] = None,
        audio_base64: Annotated[str | None, Field(description="Base64 audio bytes (data: URLs accepted)")] = None,
        filename: Annotated[str | None, Field(description="Original file name, helps format detection")] = None,
        language: Annotated[str | None, Field(description="ISO code like 'en' or 'es', or 'auto' to detect")] = None,
        timestamps: Annotated[bool, Field(description="Include per-segment start/end times")] = False,
        wait_seconds: Annotated[float, Field(ge=0, le=1800, description="For long files: how long to wait for the background job")] = 300,
    ) -> dict:
        """Transcribe speech in a recording (wav, mp3, m4a, ogg, flac, mp4, ...) to text.
        Files longer than the server's direct limit are queued as a background job automatically."""
        try:
            data, name = await load_audio(audio_path, audio_url, audio_base64, filename)
            async with client_factory(ctx) as client:
                try:
                    return shape(await client.transcribe(data, filename=name, language=language, timestamps=timestamps), timestamps)
                except SpeechAPIError as exc:
                    if exc.status != 413 or "jobs" not in exc.message:
                        raise
                await ctx.report_progress(0, wait_seconds, "Long recording: running it as a background job")
                jid = await client.submit_job(data, filename=name, language=language)
                return await wait_job(client, jid, ctx, wait_seconds, timestamps)
        except (SpeechAPIError, ToolInputError, OSError) as exc:
            raise ToolError(fail(exc)) from None

    @mcp.tool(title="Get transcription job", annotations=ToolAnnotations(readOnlyHint=True))
    async def get_transcription_job(
        ctx: Context,
        job_id: Annotated[str, Field(description="job_id returned by transcribe_audio")],
        timestamps: bool = False,
    ) -> dict:
        """Check a background transcription job and return its text when it has finished."""
        try:
            async with client_factory(ctx) as client:
                return await wait_job(client, job_id, ctx, 0, timestamps)
        except SpeechAPIError as exc:
            raise ToolError(fail(exc)) from None

    @mcp.tool(title="Synthesize speech", annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False))
    async def synthesize_speech(
        ctx: Context,
        text: Annotated[str, Field(min_length=1, max_length=20000, description="What to say")],
        voice: Annotated[str, Field(description="Kokoro voice (e.g. af_heart, am_michael, bf_emma), OpenAI alias (alloy, nova, onyx...) or clone:<id>")] = "af_heart",
        speed: Annotated[float, Field(ge=0.25, le=4.0)] = 1.0,
        format: Literal["mp3", "wav", "flac", "opus"] = "mp3",
        output_path: Annotated[str | None, Field(description="Local server only: where to save the file (default ~/speech-mcp-output/)")] = None,
    ) -> list:
        """Convert text to natural speech and return the audio (and, on the local server, save it to a file)."""
        try:
            async with client_factory(ctx) as client:
                audio = await client.speak(text, voice=voice, format=format, speed=speed)
        except SpeechAPIError as exc:
            raise ToolError(fail(exc)) from None
        info: dict = {"voice": voice, "format": format, "bytes": len(audio)}
        if local:
            target = Path(output_path).expanduser() if output_path else out_dir / f"speech-{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}{AUDIO_EXT[format]}"
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                await asyncio.to_thread(target.write_bytes, audio)
                info["saved_to"] = str(target)
            except OSError as exc:
                info["save_error"] = str(exc)
        return [
            AudioContent(type="audio", data=base64.b64encode(audio).decode(), mimeType=AUDIO_MIME[format]),
            TextContent(type="text", text=json.dumps(info)),
        ]

    @mcp.tool(title="List voices", annotations=ToolAnnotations(readOnlyHint=True))
    async def list_voices(ctx: Context) -> dict:
        """List the stock voices, OpenAI-style aliases and any cloned voices this key owns.
        Voice ids start with language+gender: a=US, b=UK; f=female, m=male (af_heart = US female)."""
        try:
            async with client_factory(ctx) as client:
                stock = await client.stock_voices()
                try:
                    cloned = await client.cloned_voices()
                except SpeechAPIError:
                    cloned = []
        except SpeechAPIError as exc:
            raise ToolError(fail(exc)) from None
        return {
            "stock_voices": stock["voices"],
            "aliases": stock["aliases"],
            "cloned_voices": [{"voice": f"clone:{v['id']}", "name": v.get("name")} for v in cloned],
        }

    @mcp.tool(title="API key usage", annotations=ToolAnnotations(readOnlyHint=True))
    async def get_usage(ctx: Context) -> dict:
        """This API key's scopes, limits, usage this month and remaining quota."""
        try:
            async with client_factory(ctx) as client:
                return await client.me()
        except SpeechAPIError as exc:
            raise ToolError(fail(exc)) from None

    @mcp.tool(title="Service status", annotations=ToolAnnotations(readOnlyHint=True))
    async def service_status(ctx: Context) -> dict:
        """Whether the speech service is up, which engines it runs and how many voices it has."""
        try:
            async with client_factory(ctx) as client:
                return await client.status()
        except SpeechAPIError as exc:
            raise ToolError(fail(exc)) from None
        except httpx.HTTPError as exc:
            raise ToolError(f"Cannot reach the speech service: {exc}") from None

    return mcp
