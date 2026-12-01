"""Hosted MCP endpoint at /mcp (Streamable HTTP, stateless).

Any MCP client connects with just the URL and an API key header. Each tool call is executed
in-process against this same API (no network hop) *as the calling key*, so scopes, rate limits,
quotas and usage metering apply exactly as they do for REST callers.
"""
from __future__ import annotations

import json
import logging

import httpx
from mcp.server.mcpserver import Context
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager

from app.auth import _token_from_headers
from speech_client.client import AsyncSpeechClient
from speech_mcp.server import build_server

log = logging.getLogger("mcp")


class _Unauthorized(Exception):
    pass


def build_mcp(app, settings):
    """Returns (asgi_endpoint, session_manager)."""

    def client_for(ctx: Context) -> AsyncSpeechClient:
        token = _token_from_headers(ctx.headers or {})
        if not token and not settings.auth_disabled:
            raise _Unauthorized()
        return AsyncSpeechClient(
            base_url="http://speech.internal",
            api_key=token or "anonymous",
            transport=httpx.ASGITransport(app=app),
        )

    server = build_server(
        client_for,
        mode="hosted",
        allow_urls=settings.mcp_allow_urls,
        max_audio_mb=settings.mcp_max_audio_mb,
    )
    # Builds the session manager through the public API. host is not loopback, so the SDK's
    # DNS-rebinding guard (meant for unauthenticated localhost servers) stays off: every
    # request here must carry a valid API key instead.
    server.streamable_http_app(
        streamable_http_path="/mcp",
        stateless_http=True,
        json_response=True,
        host="0.0.0.0",
        max_request_body_size=(settings.mcp_max_audio_mb + 2) << 21,  # base64 audio inflates ~1.33x
    )
    manager: StreamableHTTPSessionManager = server.session_manager

    class Endpoint:
        """ASGI app (a class, so Starlette routes raw ASGI to it). API-key gate before any MCP work."""

        async def __call__(self, scope, receive, send):
            await gate(scope, receive, send)

    async def gate(scope, receive, send):
        if scope["type"] == "http":
            rt = app.state.rt
            headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
            p = rt.auth.verify(_token_from_headers(headers))
            status, msg = (401, "Invalid or missing API key") if p is None else (0, "")
            if p is not None and not rt.auth.check_rate(p):
                status, msg = 429, "Rate limit exceeded"
            if status:
                body = json.dumps({"error": {"message": msg, "type": "auth" if status == 401 else "rate_limit"}}).encode()
                extra = [(b"www-authenticate", b"Bearer")] if status == 401 else [(b"retry-after", b"5")]
                await send({"type": "http.response.start", "status": status, "headers": [(b"content-type", b"application/json"), *extra]})
                await send({"type": "http.response.body", "body": body})
                return
        await manager.handle_request(scope, receive, send)

    return Endpoint(), manager
