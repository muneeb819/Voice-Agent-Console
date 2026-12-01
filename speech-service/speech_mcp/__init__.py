"""MCP (Model Context Protocol) server exposing the Self-hosted Speech Service as tools.

Two ways to use it, both need only a URL and an API key:
  * Local (stdio):  SPEECH_URL=https://speech.example.com SPEECH_API_KEY=sk_spch_... speech-mcp
  * Hosted (HTTP):  point any MCP client at https://speech.example.com/mcp with header
                    "Authorization: Bearer sk_spch_..."  (served by the speech service itself)
"""
from speech_mcp.server import build_server

__all__ = ["build_server"]
