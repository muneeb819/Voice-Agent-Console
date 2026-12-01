# Using the Speech Service

You need two things from the operator: the **URL** (for example `https://speech.example.com`)
and an **API key** (`sk_spch_...`). Nothing else to configure.

```bash
export SPEECH_URL=https://speech.example.com
export SPEECH_API_KEY=sk_spch_xxxxxxxxxxxx_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
curl -s -H "Authorization: Bearer $SPEECH_API_KEY" $SPEECH_URL/v1/me   # check the key, limits, usage
```

Contents: [REST](#rest) · [Python](#python) · [OpenAI SDKs](#openai-sdks) ·
[Realtime WebSocket](#realtime-websocket) · [Browser](#browser) · [MCP](#mcp) · [Errors](#errors)

## REST

```bash
# Text to speech (wav mp3 flac opus pcm ulaw)
curl -s -H "Authorization: Bearer $SPEECH_API_KEY" -H "Content-Type: application/json" \
  -d '{"input":"Hello! Thanks for calling.","voice":"af_heart","response_format":"mp3"}' \
  $SPEECH_URL/v1/audio/speech -o hello.mp3

# Speech to text (files up to 10 minutes; longer ones: POST /v1/jobs/transcriptions)
curl -s -H "Authorization: Bearer $SPEECH_API_KEY" -F file=@call.wav -F response_format=json \
  $SPEECH_URL/v1/audio/transcriptions

# Voices
curl -s -H "Authorization: Bearer $SPEECH_API_KEY" $SPEECH_URL/v1/voices/stock
```

Voice ids: first letter is the accent (`a` US, `b` UK), second is gender (`f`/`m`), e.g. `af_heart`,
`am_michael`, `bf_emma`. OpenAI names (`alloy`, `nova`, `onyx`, `echo`, `fable`, `shimmer`...) also work.

## Python

```bash
pip install "speech-service-client[realtime] @ git+https://github.com/muneeb819/voice-agent-console#subdirectory=speech-service"
```

```python
from speech_client import SpeechClient

client = SpeechClient()                      # reads SPEECH_URL + SPEECH_API_KEY
open("hello.mp3", "wb").write(client.speak("Hello there!", voice="af_heart", format="mp3"))
print(client.transcribe("call.wav")["text"])
print(client.transcribe_long("meeting.mp3")["text"])   # any length, runs as a background job
print(client.me()["remaining"])
```

`AsyncSpeechClient` has the same methods as coroutines, plus `speak_stream()` for audio chunks as
they are generated.

## OpenAI SDKs

The REST API is OpenAI-compatible, so existing OpenAI code works by changing the base URL:

```python
from openai import OpenAI
client = OpenAI(base_url="https://speech.example.com/v1", api_key="sk_spch_...")
client.audio.speech.create(model="tts-1", voice="nova", input="Hello!").write_to_file("hi.mp3")
print(client.audio.transcriptions.create(model="whisper-1", file=open("call.wav", "rb")).text)
```

```js
import OpenAI from "openai";
const client = new OpenAI({ baseURL: "https://speech.example.com/v1", apiKey: "sk_spch_..." });
```

## Realtime WebSocket

`wss://<host>/v1/realtime` with header `Authorization: Bearer <key>`. One socket does both
directions: your audio in, transcripts and bot speech out.

**You send**

| Message | Meaning |
|---|---|
| binary frame | Caller audio, mono. PCM16 little-endian (default 16 kHz) or G.711 µ-law (8 kHz). 20–100 ms frames work well. |
| `{"type":"session.update","stt":{...},"tts":{...},"barge_in":true}` | Change settings (any part optional) |
| `{"type":"speak","text":"...","id":"greet"}` | Say something (queued in order) |
| `{"type":"cancel"}` | Stop speaking now and drop queued speech |
| `{"type":"input.flush"}` | Finish the current utterance now (don't wait for silence) |
| `{"type":"ping"}` / `{"type":"close"}` | Keep-alive / end the session |

`stt` settings: `encoding` (`pcm`/`ulaw`), `sample_rate` (8000/16000/24000/48000), `language`
(`en`, ... or `auto`), `endpoint_ms` (silence that ends an utterance, 100–5000, default 600),
`partials` (bool), `prompt` (domain words). `tts` settings: `voice`, `speed` (0.25–4),
`format` (`pcm`/`ulaw`), `sample_rate` (output rate, e.g. 8000 for phone lines).

**You receive**

| Event | Meaning |
|---|---|
| `session.created` / `session.updated` | Session id, your key's scopes, effective config |
| `speech.started` | The caller started talking |
| `speech.interrupted` | Bot speech was cut off because the caller talked (barge-in) |
| `transcript.partial` / `transcript.final` | `text`; finals also have `start`/`end` seconds |
| `audio.start` → binary frames → `audio.done` | Bot speech for one `speak` (`id`, `sample_rate`, `format`) |
| `cancelled`, `pong`, `error` | |
| `session.closed` | `usage` for the session: `stt_seconds`, `tts_chars` |

Telephony (Asterisk/VICIdial AudioSocket, 8 kHz):
`{"type":"session.update","stt":{"encoding":"ulaw","sample_rate":8000},"tts":{"format":"ulaw","sample_rate":8000}}`
then pass µ-law frames straight through in both directions.

Echo: barge-in listens to whatever audio you send. On a phone line that is only the caller. In a
browser, turn on echo cancellation (as in the example below) or the bot may interrupt itself.

```python
import asyncio
from speech_client import RealtimeSession

async def main(frames):                       # frames: async iterator of 20 ms PCM16 16 kHz bytes
    async with RealtimeSession() as rt:
        await rt.speak("Hi! How can I help you today?")
        async def pump():
            async for f in frames:
                await rt.send_audio(f)
        asyncio.create_task(pump())
        async for e in rt.events():
            if e["type"] == "transcript.final":
                await rt.speak(f"You said: {e['text']}")
            elif e["type"] == "audio":
                ...                           # play e["data"] (PCM16 24 kHz unless you set tts.sample_rate)
```

The single-purpose sockets `/v1/stream/stt` and `/v1/stream/tts` still work exactly as before.

## Browser

Browsers can't set headers on a WebSocket, and an API key must never be shipped to a web page. Your
**backend** mints a single-use token (valid 60 s), and the page connects with it:

```bash
curl -s -X POST -H "Authorization: Bearer $SPEECH_API_KEY" $SPEECH_URL/v1/realtime/sessions
# {"token":"ek_spch_...","expires_at":1764570000.0,"ws_path":"/v1/realtime"}
```

```js
const { token } = await (await fetch("/my-backend/speech-token", { method: "POST" })).json();
const ws = new WebSocket(`wss://speech.example.com/v1/realtime?token=${token}`);
ws.binaryType = "arraybuffer";
ws.onopen = () => ws.send(JSON.stringify({ type: "session.update",
  stt: { encoding: "pcm", sample_rate: 16000 }, tts: { format: "pcm", sample_rate: 24000 } }));
ws.onmessage = (m) => {
  if (m.data instanceof ArrayBuffer) return playPcm16(m.data, 24000);  // your audio player
  const e = JSON.parse(m.data);
  if (e.type === "transcript.final") console.log("caller:", e.text);
  if (e.type === "speech.interrupted") stopPlayback();
};
// Microphone: getUserMedia({audio:{echoCancellation:true}}) -> AudioWorklet -> 16 kHz Int16 -> ws.send(buf)
```

Only `ek_spch_` tokens are accepted in the URL; real keys in a query string are refused so they
never end up in proxy logs.

## MCP

Six tools for AI assistants: `transcribe_audio`, `get_transcription_job`, `synthesize_speech`,
`list_voices`, `get_usage`, `service_status`.

### Hosted (nothing to install)

URL `https://speech.example.com/mcp`, header `Authorization: Bearer sk_spch_...`.

Claude Code:

```bash
claude mcp add --transport http speech https://speech.example.com/mcp \
  --header "Authorization: Bearer sk_spch_..."
```

Cursor / VS Code / other clients (`mcp.json` style):

```json
{
  "mcpServers": {
    "speech": {
      "url": "https://speech.example.com/mcp",
      "headers": { "Authorization": "Bearer sk_spch_..." }
    }
  }
}
```

In Claude (web/desktop), add it as a custom connector with the same URL if your plan supports
connectors with custom headers; otherwise use the local server below.

### Local (stdio): can read and save files on your computer

```json
{
  "mcpServers": {
    "speech": {
      "command": "uvx",
      "args": [
        "--from", "git+https://github.com/muneeb819/voice-agent-console#subdirectory=speech-service",
        "--with", "mcp==2.3.0",
        "speech-mcp"
      ],
      "env": {
        "SPEECH_URL": "https://speech.example.com",
        "SPEECH_API_KEY": "sk_spch_..."
      }
    }
  }
}
```

With pip instead: `pip install "speech-service-client[mcp] @ git+https://github.com/muneeb819/voice-agent-console#subdirectory=speech-service"`
and use `"command": "speech-mcp"`. Generated audio is saved to `~/speech-mcp-output/`
(`SPEECH_MCP_OUTPUT_DIR` to change).

Example prompts: *"Transcribe ~/Downloads/call-0412.mp3 with timestamps"*, *"Read this script
aloud in a UK male voice and save it"*, *"How much of my monthly speech quota is left?"*

## Errors

| HTTP | WebSocket close | Meaning |
|---|---|---|
| 401 | 4401 | Missing, wrong, disabled, expired or revoked key |
| 403 | 4403 | The key lacks the scope (`stt`, `tts`, `clone`) |
| 429 | 4429 | Too many requests or open streams for this key (`Retry-After`) |
| 429 + `X-Quota-Exceeded` | 4402 | Monthly quota used up (`GET /v1/me` shows what's left) |
| 503 | 1013 | Server busy or starting; retry shortly |
