"""Full-duplex realtime session over /v1/realtime (requires the ``websockets`` package).

    async with RealtimeSession(stt={"encoding": "ulaw", "sample_rate": 8000}) as rt:
        await rt.speak("Hi, this is Sarah. Do you have a minute?")
        asyncio.create_task(pump_microphone(rt))      # await rt.send_audio(frame) per 20 ms
        async for event in rt.events():
            if event["type"] == "transcript.final":
                print("caller:", event["text"])
            elif event["type"] == "audio":
                play(event["data"])                   # bot audio bytes
"""
from __future__ import annotations

import json
import os
from typing import AsyncIterator

from speech_client.client import DEFAULT_URL


class RealtimeSession:
    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        *,
        stt: dict | None = None,
        tts: dict | None = None,
        barge_in: bool = True,
    ):
        try:
            import websockets  # noqa: F401
        except ImportError as exc:  # pragma: no cover
            raise ImportError("pip install websockets  (needed for RealtimeSession)") from exc
        url = (base_url or os.environ.get("SPEECH_URL") or DEFAULT_URL).rstrip("/")
        self.ws_url = url.replace("https://", "wss://", 1).replace("http://", "ws://", 1) + "/v1/realtime"
        self.api_key = api_key or os.environ.get("SPEECH_API_KEY") or ""
        if not self.api_key:
            raise ValueError("No API key: pass api_key=... or set SPEECH_API_KEY")
        self._initial = {"type": "session.update", "barge_in": barge_in}
        if stt:
            self._initial["stt"] = stt
        if tts:
            self._initial["tts"] = tts
        self._ws = None
        self.session: dict | None = None

    async def __aenter__(self) -> "RealtimeSession":
        from websockets.asyncio.client import connect

        self._ws = await connect(self.ws_url, additional_headers={"Authorization": f"Bearer {self.api_key}"}, max_size=2**22)
        self.session = json.loads(await self._ws.recv())  # session.created
        await self._ws.send(json.dumps(self._initial))
        while True:  # wait for the config to be applied (or rejected)
            evt = json.loads(await self._ws.recv())
            if evt["type"] == "session.updated":
                self.session["config"] = evt["config"]
                return self
            if evt["type"] == "error":
                await self._ws.close()
                raise ValueError(evt["message"])

    async def __aexit__(self, *exc) -> None:
        if self._ws is not None:
            await self._ws.close()

    async def send_audio(self, frame: bytes) -> None:
        await self._ws.send(frame)

    async def speak(self, text: str, id: str | None = None) -> None:
        await self._ws.send(json.dumps({"type": "speak", "text": text, "id": id}))

    async def cancel(self) -> None:
        await self._ws.send(json.dumps({"type": "cancel"}))

    async def flush(self) -> None:
        await self._ws.send(json.dumps({"type": "input.flush"}))

    async def update(self, **config) -> None:
        await self._ws.send(json.dumps({"type": "session.update", **config}))

    async def close(self) -> None:
        await self._ws.send(json.dumps({"type": "close"}))

    async def events(self) -> AsyncIterator[dict]:
        """Yields JSON events; bot audio arrives as {"type": "audio", "data": bytes}."""
        from websockets.exceptions import ConnectionClosed

        try:
            async for msg in self._ws:
                if isinstance(msg, bytes):
                    yield {"type": "audio", "data": msg}
                else:
                    yield json.loads(msg)
        except ConnectionClosed:
            return
