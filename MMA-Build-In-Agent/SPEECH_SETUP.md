# Connecting MMA-Build-In-Agent to the Self-hosted Speech Service

The verification agent now uses your Speech Service for both directions:

- **Agent voice (TTS):** every prompt (greeting, each check, retries, transfer and hang-up lines)
  is synthesised by Kokoro on your service and played to the caller.
- **Caller answers (STT):** the console mic records the answer, stops by itself when the caller
  goes quiet, and the server transcribes it with Whisper before scoring it. Telephony legs can
  post audio to the same endpoint.

The key stays on the server; the browser only talks to this app.

## 1. Give the agent a key on the speech service

v1.2.0 (managed keys, per-key limits and usage):

```bash
export SPEECH_URL=https://speech.example.com SPEECH_ADMIN_KEY=<admin secret>
python scripts/speechctl.py create verification-agent --scopes stt,tts --rpm 600 --streams 20
```

v1.1.0: add `verification-agent:<long-random-secret>` to the service's `SPEECH_API_KEYS` and restart it.

## 2. Configure this app

```bash
cp .env.example .env
# set SPEECH_SERVICE_URL, SPEECH_API_KEY, SPEECH_VOICE_ID, SPEECH_LANGUAGE
npm run build && npm start
```

Open **speech → test connection** in the top bar. It checks that the service is reachable, the
models are loaded, the key is accepted with the `stt` and `tts` scopes, the voice exists and (on
v1.2.0) how much monthly quota is left. The top-bar lamps read **STT whisper / TTS kokoro**.

## 3. How a spoken answer flows

```
mic (webm/opus) ──► POST /api/calls/{id}/turn {audioBase64, mime}
                     └─► speech service POST /v1/audio/transcriptions  (language + format hint)
                     └─► verify.ts scores the transcript against the member dossier
                     └─► speech service POST /v1/audio/speech  (next prompt)
                ◄── verdict, next question, prompt audio, transcript
```

Telephony / other clients can do the same: post the caller's recorded answer as
`{"audioBase64": "...", "mime": "audio/wav"}` (wav, webm, ogg, mp3, m4a, flac all work) to
`/api/calls/{id}/turn`.

### Rules that protect the caller and the check

- **Outage never costs an attempt.** If the speech service is down or rejects the key, the turn
  returns `502` with the reason and the attempt counter does not move. Type the answer or retry.
- **Silence never costs an attempt.** No speech heard → `422`, the retry prompt is spoken again.
- **No answer leakage.** Whisper only gets a generic format hint per question type (dates, digits,
  yes/no) with fictional example values. The member's real name, DOB, last-4 or OTP are never sent
  to the STT, so it cannot be primed toward the right answer.
- **Graceful TTS fallback.** If synthesis fails, the browser's local voice reads the prompt and the
  ledger shows why.

## Environment reference

| Variable | Default | Purpose |
|---|---|---|
| `SPEECH_SERVICE_URL` | — | Base URL of the speech service (turns this mode on) |
| `SPEECH_API_KEY` | — | Key for the speech service |
| `SPEECH_VOICE_ID` | `af_heart` | Kokoro voice or OpenAI alias |
| `SPEECH_LANGUAGE` | `en-US` | Caller language; `auto` to detect |
| `SPEECH_TTS_FORMAT` | `mp3` | `mp3`, `wav`, `opus`, `flac` |
| `SPEECH_TTS_SPEED` | `1.0` | 0.25–4 |
| `SPEECH_STT_PROMPT` | — | Extra vocabulary (never member data) |
| `SPEECH_TTS_TIMEOUT_MS` / `SPEECH_STT_TIMEOUT_MS` | 12000 / 20000 | Request timeouts |

`SPEECH_TTS_URL` / `SPEECH_STT_URL` (the old generic JSON contract) still work when
`SPEECH_SERVICE_URL` is not set.

## Conversation, voice and caller-intent (v2)

- **Script** rewritten to the conversation-craft rules. The greeting discloses the automated assistant and how to reach a person, there's one question per turn, and retries use different wording from the first ask. The date-of-birth retry no longer reads out a real member's birthday. Databases still holding the original default lines are upgraded automatically on first load. Lines you edited are kept.
- **Caller intents.** Every answer is first checked with the speech service's fine-tuned caller-intent model (`/v1/intents/classify`, falling back to keyword rules). "Is this a robot", "repeat that", "hold on", frustration, "get me a person", "call me later" and "stop calling" are each handled properly, without costing the caller a verification attempt. See `docs/PERSONA.md`.
- **Voice delivery.** Text is rewritten for the ear before TTS (phone numbers, codes, dates, money, "I D"), and lines with numbers or required wording are spoken a little slower. See `docs/VOICE_EVAL.md`.
- **QA.** Open **speech → voice & script QA report** (`/api/voice/eval?format=md`). The gate requires no member-data leaks, AI disclosure present, and clean craft checks.

New env (optional): `SPEECH_TTS_SPEED` (base speed), `SPEECH_INTENTS=off` (keyword rules only), `SPEECH_INTENT_TIMEOUT_MS` (default 2500).

## v3: timing, empathy, handoffs, language (see docs/CONVERSATION.md)

- **live** button: hands-free mode with barge-in (~0.25 s to stop the agent in Chrome), per-question end-of-turn timing, "unfinished answer" waiting, listening cues and no dead air.
- **Empathy engine**: every turn reads how the caller feels and responds to it first, with fresh wording, at a matching pace.
- **Handoffs with full context**: fraud, bereavement, not-the-primary-member, language, frustration or struggle go to the right desk early. The specialist gets a summary card and a suggested opening line. Optional `HANDOFF_WEBHOOK_URL` and `HANDOFF_WEBHOOK_SECRET`.
- **SSML pacing** with speech service v1.4 (exact pauses, slower empathy and numbers). `SPEECH_SSML=off` disables it.
- **Code-mixing** (Urdu/Hindi-English, Spanish) understood. Explicit language requests are answered in that language.
- **Boundaries**: PINs, cards and SSNs are redacted before storage, and the agent never asks for them.
- Optional: `SPEECH_LANGUAGE=auto` lets Whisper detect the caller's language per turn.
