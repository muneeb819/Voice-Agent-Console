"""Python client for the Self-hosted Speech Service.

    from speech_client import SpeechClient
    client = SpeechClient()                       # reads SPEECH_URL and SPEECH_API_KEY
    print(client.transcribe("call.wav")["text"])
    open("hi.mp3", "wb").write(client.speak("Hello there!", voice="af_heart", format="mp3"))

Async and realtime (full-duplex WebSocket) clients: AsyncSpeechClient, RealtimeSession.
"""
from speech_client.client import AsyncSpeechClient, SpeechAPIError, SpeechClient
from speech_client.realtime import RealtimeSession

__all__ = ["AsyncSpeechClient", "RealtimeSession", "SpeechAPIError", "SpeechClient"]
__version__ = "1.0.0"
