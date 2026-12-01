# MMA Digital Labs: voice agent architecture

| Component | Target | Implementation in this repo | Ownership |
|---|---|---|---|
| STT | MMA Speech Recognition Engine | `speech-service/`: Faster-Whisper (CPU or GPU), Silero VAD, live streaming with `speech_start` events | In-house |
| LLM | Separate LLM provider, interchangeable models | `MMA-Build-In-Agent/src/lib/llm/`: OpenAI-compatible APIs (OpenAI, Groq, OpenRouter, Together, vLLM, llama.cpp, Ollama, LM Studio) plus Anthropic. Profiles in env; each playbook picks a profile and model | Provider-independent |
| TTS | MMA Voice Synthesis Engine | `speech-service/`: Kokoro (stock voices), Chatterbox (your cloned voice, 23 languages), SSML pitch, pace and pauses | In-house |
| Orchestration | MMA Voice Agent Console | `MMA-Build-In-Agent/`: playbook engine, delivery planner, empathy, read-backs, handoffs, the console UI | In-house |
| Barge-in | Own interruption detection and handling | Phone: media gateway stops the agent on the STT engine's `speech_start`. Browser: neural VAD (Silero via transformers.js, served by the console) plus the turn-taking engine | In-house |
| Call management | Own session lifecycle and connection management | Console: `src/lib/calls/lifecycle.ts` (states, timeouts, concurrency, events). Gateway: `gateway/media-gateway.mjs` (Media Streams WebSocket and Asterisk AudioSocket) | In-house |

```
                 ┌──────────────── MMA Voice Agent Console (Next.js) ────────────────┐
 phone / dialer  │  playbook engine ─▶ optional LLM brain ─▶ any LLM provider         │
 (SIP, Asterisk, │        │   (guardrails: no invented figures, no "I'm human",        │
  VICIdial)      │        │    no card numbers, outage = deterministic flow)           │
     │           │  call lifecycle: connecting/active/on_hold/transferring/ended       │
     ▼           └────────▲───────────────────────────────┬──────────────────────────┘
 media gateway ───────────┘ turns, control, barge-in      │ reply = streaming URL
 (connections, pacing,                                    ▼
  barge-in, jitter buffer) ◀──── 8 kHz audio ──── MMA Voice Synthesis Engine (Kokoro / Chatterbox)
     │ caller audio
     ▼
 MMA Speech Recognition Engine (Whisper + VAD: speech_start → barge-in, final → turn)
```

## How a phone call runs

1. The carrier opens a Media Streams WebSocket (`/media`), or Asterisk opens an AudioSocket (VICIdial dialplan: `AudioSocket(${UUID},gateway:9092)` after `POST /prepare`).
2. The gateway starts a console session (`channel: phone`) and opens a live STT stream with `speech_events: true`.
3. The opening line streams from the TTS engine as 8 kHz µ-law. It is paced in 20 ms frames, behind an adaptive jitter buffer.
4. **Barge-in.** The caller starts talking, the STT engine sends `speech_start`, and the gateway aborts the stream, drops the queued audio and sends `clear` to the carrier. Measured: the agent stops **0.4–0.57 s** after the caller starts. The console records how much of the line was heard. If the question was cut off and the caller's words don't answer it, the agent says "Sorry, let me ask that again" and repeats the full question.
5. **Each turn.** The final transcript goes to `POST /api/playbook-sessions/:id/turn`, which decides in this order:
   - safety first;
   - then the deterministic parsers (instant, no LLM);
   - then the playbook's approved answers;
   - then, if the playbook allows it, the LLM.
6. **Session end.** A handoff sends `transfer:<team>`; the session goes `transferring` and then `ended (transferred)`. A caller hang-up ends it as `caller-hangup`. If the caller goes quiet, the console's sweep ends it with `NO-RESPONSE`.

## The LLM is optional, per playbook

| `llm.mode` | What the model does | What never goes to the model |
|---|---|---|
| `off` (default) | Nothing. The playbook runs on its own data. | |
| `fallback` | Answers questions the playbook's data doesn't cover, from the facts given, then the flow continues. | Emergencies, "stop calling", "a person please", "are you a robot", read-backs, compliance lines, card numbers |
| `drive` | Also understands free-form answers ("I could probably do around three hundred"), handles off-topic talk, and can hand off or end the call. | Same as above. The engine keeps the flow position, and answers go through the same parsers and read-backs. |

**Measured with a real local model** (Qwen2.5-1.5B Q4 on llama.cpp, 2 CPU cores, OpenAI-compatible):
- In `fallback` mode it answered "Is the building wheelchair accessible?" from the facts. For "Does the doctor speak Urdu?" it said it didn't know, and the engine re-asked.
- An LLM turn took 7–10 s on that box. A hosted provider typically takes 0.5–1.5 s.
- Clear answers never wait for the model: they're parsed in 0 ms.

**When the model fails:**
- If the provider goes down, the call continues on the deterministic engine. This was tested: the server ran out of memory mid-call and the conversation went on.
- Replies that break a guardrail are dropped. A real example: the guard blocked "$300" until it learned that the caller had said "three hundred" in words.

## Measured on a 2 vCPU / 8 GB box (real engines)

| | |
|---|---|
| Barge-in reaction (phone) | 0.40–0.57 s |
| First audio of a turn | 0.6 s after the text is ready |
| Gaps inside a turn | Up to about 1 s on 2 cores (adaptive jitter buffer); none expected on 4+ cores |
| Browser VAD | Loads in 2.8 s; 8 ms of compute per second of audio |
| Full phone call: barge-in, order, colour read-back, checkout transfer | Passes (`tests/gateway.test.mjs`) |
| AudioSocket call (Asterisk) and caller hang-up | Passes (`tests/audiosocket.test.mjs`) |

## Sizing

| Calls at once | CPU | RAM | Notes |
|---|---|---|---|
| 1–2 (testing) | 2 cores | 8 GB | Expect short pauses between phrases; run the LLM elsewhere |
| 5–10 | 8 cores | 16 GB | Whisper `small`; LLM hosted or on its own box |
| 20+, or a cloned voice live | GPU (T4/L4 or better) | 16–32 GB | Chatterbox at about real time; Whisper `large-v3-turbo` |

## Run

```bash
# speech engines
cd speech-service && docker compose -f docker-compose.yml -f docker-compose.cpu.yml up -d
# console
cd MMA-Build-In-Agent && cp .env.example .env && npm ci && npx drizzle-kit push && npm run build && npm start
# phone gateway
GATEWAY_TOKEN=... CONSOLE_URL=http://console:3000 SPEECH_SERVICE_URL=http://speech:8000 SPEECH_API_KEY=... npm run gateway
```
