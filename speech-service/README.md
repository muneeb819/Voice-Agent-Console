# Self-hosted Speech Service v1.4.0 (STT + TTS + Consented Voice Cloning)

Production-ready FastAPI speech microservice wrapping **faster-whisper** (STT), **Kokoro-82M** (TTS), and **Chatterbox Turbo** (optional consented voice cloning in an isolated container), wired directly into **Voice-Agent-Console** as a 1-click local STT + TTS provider.

**New in v1.2.0:** managed API keys (issue, limit, meter, rotate, revoke), a full-duplex
`/v1/realtime` WebSocket with automatic barge-in, and an MCP server (hosted at `/mcp`, or local
over stdio). Anyone you give a key to needs only the URL + key: see **[CLIENTS.md](CLIENTS.md)**.

## Quick Run

```bash
cp .env.example .env            # set SPEECH_ADMIN_KEYS (and/or SPEECH_API_KEYS) and SPEECH_DOMAIN
docker compose --profile tls up -d --build            # API + automatic HTTPS
docker compose --profile tls --profile clone up -d    # + voice cloning (set SPEECH_CLONE_URL/TOKEN first)
SPEECH_URL=https://your-domain SPEECH_KEY=... ./scripts/smoke.sh
```
Requires an NVIDIA GPU + NVIDIA Container Toolkit for `SPEECH_BACKEND=real`. First start downloads models into the `model-cache` volume.

## API keys (v1.2.0)

Two kinds of key, used the same way (`Authorization: Bearer <key>` or `X-API-Key`):

| Kind | Where it comes from | Scopes |
|---|---|---|
| Static | `SPEECH_API_KEYS=name:secret,...` in `.env` | `stt`, `tts`, `clone` |
| Admin | `SPEECH_ADMIN_KEYS=name:secret,...` in `.env` | everything + key management |
| Managed | issued at runtime by an admin, `sk_spch_<id>_<secret>` | any of `stt`, `tts`, `clone`, `admin` |

Managed keys are stored hashed (SHA-256) in `/data/keys.db`; the plaintext is shown once. Each
can carry its own requests/minute, concurrent-stream cap, monthly STT seconds, monthly TTS
characters and expiry. Usage is metered per key per calendar month (UTC): file and job STT by
audio length, live STT by audio streamed, TTS by characters actually synthesised.

```bash
export SPEECH_URL=https://speech.example.com SPEECH_ADMIN_KEY=<admin secret>
python scripts/speechctl.py create acme --scopes stt,tts --stt-hours 100 --tts-chars 2000000 --rpm 600
python scripts/speechctl.py list            # status, usage vs limits
python scripts/speechctl.py limit <id> --stt-hours 200
python scripts/speechctl.py disable <id>    # reversible;  enable <id>
python scripts/speechctl.py rotate <id>     # new secret, same id/limits/voices/jobs
python scripts/speechctl.py revoke <id>     # permanent
python scripts/speechctl.py usage --period 2026-12
```

| Endpoint | Purpose |
|---|---|
| `POST /v1/admin/keys` | Issue a key (returns `key` once) |
| `GET /v1/admin/keys`, `GET /v1/admin/keys/{id}` | List / inspect with this month's usage |
| `PATCH /v1/admin/keys/{id}` | Change name, scopes, limits, expiry, `disabled` (send `null` to clear a limit) |
| `POST /v1/admin/keys/{id}/rotate` | Replace the secret |
| `DELETE /v1/admin/keys/{id}` | Revoke |
| `GET /v1/admin/usage?period=YYYY-MM` | Usage of every key |
| `GET /v1/me` | Any key: its scopes, limits, usage and remaining quota |
| `POST /v1/realtime/sessions` | Any key: single-use 60 s token for browser WebSockets |

Errors: `401` bad/revoked/expired key, `403` missing scope, `429` rate limit or monthly quota
(`X-Quota-Exceeded: stt|tts`). WebSocket close codes: `4401` auth, `4402` quota, `4403` scope,
`4429` rate/stream limit.

## Realtime WebSocket `/v1/realtime` (v1.2.0)

One socket for a voice agent: send caller audio as binary frames, send `{"type":"speak"}` for the
bot, receive transcripts and bot audio. When the caller starts talking over the bot
(`speech.started`), bot audio stops at once and `speech.interrupted` is sent (`"barge_in": false`
to turn off). The existing `/v1/stream/stt` and `/v1/stream/tts` are unchanged. Full protocol and
examples: [CLIENTS.md](CLIENTS.md#realtime-websocket).

## MCP server (v1.2.0)

Tools: `transcribe_audio`, `get_transcription_job`, `synthesize_speech`, `list_voices`,
`get_usage`, `service_status`.

* **Hosted:** `https://<domain>/mcp` (Streamable HTTP, stateless). Clients send the API key as a
  header; every tool call runs as that key, so scopes, limits and metering apply. The hosted
  server never touches files; audio goes in as base64 (or a public URL if
  `SPEECH_MCP_ALLOW_URLS=true`, private/internal addresses are always refused).
* **Local (stdio):** `pip install ".[mcp]"` then `SPEECH_URL=... SPEECH_API_KEY=... speech-mcp`.
  Can read audio files from the user's disk and saves generated speech to
  `~/speech-mcp-output/`.

Config snippets for Claude, Cursor and others: [CLIENTS.md](CLIENTS.md#mcp).

## SSML subset (v1.4.0)

Kokoro and Chatterbox don't understand SSML, so the service does it: the input is split into
segments, each is synthesized at its own rate, and **exact** silences are inserted for breaks.
Works on `POST /v1/audio/speech` (plain and `stream:true`), `WS /v1/stream/tts` and `WS /v1/realtime`.
It's auto-detected when the input starts with `<speak>`, or forced with `"ssml": true`.
`GET /` lists `"ssml"` in `features`.

```xml
<speak>
  I'm so sorry to hear that.<break time="350ms"/>
  <prosody rate="slow">Your code is <say-as interpret-as="digits">830215</say-as>.</prosody>
  Call us on <say-as interpret-as="telephone">415-555-0142</say-as>.
  <emphasis level="strong">Never</emphasis> share your <sub alias="pin">PIN</sub>.
</speak>
```

Supported: `break` (time or strength), `prosody rate` (words, % or a factor; nests), `emphasis`,
`say-as` (digits, characters, telephone, cardinal, ordinal, date), `sub`, `p`, `s`. Other tags are
ignored and their text kept. DTD and entity declarations are rejected. Breaks are capped at 5 s
each and 15 s total. Usage is metered on spoken characters, not markup.

**Voices in more languages:** Spanish (`ef_dora`, `em_alex`), Hindi (`hf_alpha`, `hf_beta`,
`hm_omega`, `hm_psi`; Hindustani in Devanagari, understood by Urdu speakers), French (`ff_siwis`),
Italian (`if_sara`, `im_nicola`) and Portuguese (`pf_dora`, `pm_alex`). Write the text in that
language. `GET /v1/voices/stock` returns a `languages` map.

## Caller intents `POST /v1/intents/classify` (v1.3.0, 16 intents in v1.4.0)

`{"text": "can I talk to a real person"}` → `{"intent": "request_human", "confidence": 0.71, "top_similarity": 0.83, ...}`
(or `{"texts": [...]}` for up to 64 at once; needs the `stt` scope). Intents: `affirm`, `deny`,
`request_human`, `ask_if_bot`, `opt_out`, `repeat`, `unsure`, `frustrated`, `callback`, `wait`,
`answer` (the caller is answering the question; also the result below the similarity floor),
and in v1.4.0 `report_fraud`, `complex_request`, `account_request`, `language_switch`, `distress`,
plus code-mixed Urdu/Hindi-English and Spanish (haan ji, nahi, sí, ek minute…).

The model is `all-MiniLM-L6-v2` fine-tuned with `BatchAllTripletLoss` on 1,240 synthetic call
utterances; classification is a k-NN vote over the shipped exemplars, on CPU. Held-out,
hand-written test set (v1.4.0, 16 intents, 89 phrases): 1-NN accuracy 83.2% → 93.3% after
training. The deployed kNN-5 classifier went from 77.5% → 89.9%, with affirm, deny (including
code-mixed), ask_if_bot, opt_out, answer, report_fraud, account_request and language_switch at 100%. Retrain with your own (consented, redacted) transcripts:

```bash
cd training/caller_intent
python build_dataset.py && SMOKE_TEST=1 python train_caller_intent.py && python train_caller_intent.py
python eval_deploy.py models/caller-intent-minilm/final   # per-intent misses
cp -r models/caller-intent-minilm/final ../../models/caller-intent
```

`logs/experiments.md` keeps the run history.

## v1.5.0: pitch, embeddings, multilingual cloning, CPU

- **SSML pitch.** `<prosody pitch="+1.5st|-1st|high|low|+8%">` shifts a sentence's pitch with PSOLA, which keeps the voice's character. It is clamped to ±4 semitones so the voice stays natural. `GET /` lists `pitch` in `features` when `praat-parselmouth` is installed. Agents use it to brighten greetings, lower empathy lines and keep numbers level.
- **`POST /v1/embeddings`** (OpenAI-compatible) returns multilingual sentence embeddings (`SPEECH_EMBED_MODEL`, default `paraphrase-multilingual-MiniLM-L12-v2`). A voice agent uses them to match caller questions to its own FAQ and objection data without an LLM. An English FAQ matches a Spanish or Hindi question. Romanized Urdu/Hindi works when the data includes a few such phrasings.
- **Cloned voice in many languages.**
  - Run the clone worker with `CLONE_MODEL=multilingual` and pass `"language": "es"` (or `hi`, `ar`, `fr`, `de`, ... 23 languages) with a `clone:<id>` voice. The same voice then speaks that language.
  - Measured speaker similarity to the reference: 0.90–0.92 in English, Spanish and Hindi. The same speaker scores 0.95; other speakers score 0.52–0.67.
  - Urdu is not in the model; use Hindi.
- **Cloning on CPU.**
  - `CLONE_DEVICE=auto|cuda|cpu`; `docker-compose.cpu.yml` builds the worker with CPU torch.
  - CPU generation is slow: about 8–12× real time on 2 cores. So cloned sentences are cached on disk per voice and language.
  - `POST /v1/voices/{id}/prerender {"texts": [...], "language": "es"}` generates fixed lines ahead of time. Afterwards they stream in about 0.1 s. Progress: `GET /v1/voices/{id}/prerender`.
  - SSML pauses and pitch now apply to cloned voices too.
- **Metering fix.** The last seconds of a streaming STT or realtime session are billed even when the client hangs up mid-session. Before, a cancelled handler could skip the final usage write; this showed up as an intermittent CI failure.

## Network security defaults

The API container is published on **127.0.0.1:8000 only** so it is reachable by the local Voice Agent Console host but is not directly exposed on the public network. The optional Caddy profile reaches the API over the private Compose network and publishes HTTPS on ports 80/443. Keep the API port loopback-bound; do not change it to `0.0.0.0` for production. The default `SPEECH_CORS_ORIGINS` is empty (CORS disabled). If a browser must call the speech API directly, set it to an explicit comma-separated allowlist of trusted HTTPS origins—never use `*` in production. Server-to-server Console requests do not require browser CORS. Keep `SPEECH_API_KEYS` configured and unique per deployment.
Local GPU-less API exploration & integration testing: `make dev` (fake engines, docs at `/docs`). Tests: `make test`.

## API (Bearer or `X-API-Key`)

| Endpoint | Purpose |
|---|---|
| `POST /v1/audio/transcriptions` | OpenAI-compatible file STT (`json`, `verbose_json`, `text`, `srt`, `vtt`), up to `SPEECH_SYNC_MAX_SECONDS` |
| `POST /v1/jobs/transcriptions`, `GET /v1/jobs/{id}`, `/result`, `DELETE` | Durable SQLite WAL queue for long recordings (survives restarts, source audio deleted after processing) |
| `POST /v1/audio/speech` | OpenAI-compatible TTS: `wav pcm ulaw flac mp3 opus`, `sample_rate`, `speed`, `stream:true` (pcm/ulaw), Kokoro + OpenAI voice aliases (`alloy`, `nova`, `echo`, `onyx`, `fable`, `shimmer`) |
| `GET /v1/models`, `GET /v1/voices/stock` | Model discovery & stock Kokoro voice + OpenAI alias registry |
| `WS /v1/stream/stt` | Live STT: JSON config (`encoding: "pcm" \| "ulaw"`, `sample_rate: 8000\|16000\|24000\|48000`), then binary frames -> `partial` / `final` (VAD endpointing) |
| `WS /v1/stream/tts` | Streaming TTS with instant barge-in: `{"type":"speak","text":..}`, `{"type":"cancel"}` |
| `POST/GET/DELETE /v1/voices` | Register a cloned voice **with consent record**; use as `voice: "clone:<id>"` |
| `WS /v1/realtime` | Full-duplex voice-agent socket: STT + TTS + automatic barge-in (v1.2.0) |
| `POST /mcp` | Model Context Protocol endpoint (v1.2.0) |
| `/healthz` `/readyz` `/metrics` | Liveness, readiness (503 until sequential + batched STT & TTS warm), Prometheus (`/metrics` needs a static or admin key) |

Telephony (VICIdial/Asterisk & Voice-Agent-Console): request `response_format: "ulaw"` (8 kHz G.711) or `pcm` with `sample_rate: 8000`; stream live caller audio to `/v1/stream/stt` with `{"sample_rate": 8000, "encoding": "ulaw"}` or `"pcm"`.

## v1.1.0 Fixes Included
1. **Faster-Whisper Batched Inference Fix (`app/engines/stt_whisper.py`)**: Excludes `condition_on_previous_text` when `batch_size > 0` (`BatchedInferencePipeline.transcribe()`) and falls back to `WhisperModel.transcribe()` when `vad=False`; `_warmup()` exercises both sequential and batched paths.
2. **WebSocket Barge-In GPU Semaphore Fix (`app/ws.py`)**: Wraps `rt.tts_chunks(...)` in `contextlib.aclosing(...)` so `{"type": "cancel"}` immediately releases `tts_gate`.
3. **Stateful Resampler Continuity Fix (`app/ws.py`, `app/routes.py`)**: Tracks `enc_sr != sr` instead of hardcoded `sr != 24000` so non-24 kHz voices keep continuous `soxr.ResampleStream` filter state.
4. **OpenAI Voice Aliases & Speakable Text Guard (`app/routes.py`)**: Maps `alloy`, `nova`, `echo`, `onyx`, `fable`, `shimmer` to Kokoro voices and returns clean HTTP 400 on whitespace/punctuation-only text.
5. **Non-Blocking Thread-Safe VAD + Portable FFmpeg + 8 kHz G.711 u-law Live STT (`app/ws.py`, `app/engines/vad.py`, `app/audio.py`)**: Offloads VAD & resampling to worker threads, locks Silero ONNX inference, bundles `imageio-ffmpeg` fallback, and decodes 8 kHz G.711 `ulaw` natively.
