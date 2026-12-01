"""Local MCP server over stdio.

    SPEECH_URL=https://speech.example.com SPEECH_API_KEY=sk_spch_... python -m speech_mcp

Optional: SPEECH_MCP_OUTPUT_DIR (where synthesized audio is saved), SPEECH_MCP_MAX_AUDIO_MB (default 100).
For a hosted MCP endpoint you do not need this: the speech service serves one at /mcp.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path


def main() -> None:
    if not os.environ.get("SPEECH_API_KEY"):
        sys.stderr.write("speech-mcp: set SPEECH_API_KEY (and SPEECH_URL, default http://127.0.0.1:8000)\n")
        raise SystemExit(2)
    from speech_client.client import AsyncSpeechClient
    from speech_mcp.server import build_server

    out = os.environ.get("SPEECH_MCP_OUTPUT_DIR")
    server = build_server(
        lambda _ctx: AsyncSpeechClient(),
        mode="local",
        allow_urls=True,
        max_audio_mb=int(os.environ.get("SPEECH_MCP_MAX_AUDIO_MB", "100")),
        output_dir=Path(out) if out else None,
    )
    server.run("stdio")


if __name__ == "__main__":
    main()
