# Playbooks: one bot, any job, LLM optional

A **playbook** is a JSON file that tells the bot everything about one job:

- who it is;
- what it says and asks;
- what it knows (FAQ answers, product facts);
- how it answers objections;
- when it hands over to a person.

Debt recovery, appointment booking, cold-call sales, surveys and verification are each just a different playbook. The engine that runs them stays the same.

There is **no language model** in the call. Each caller turn is handled by:

| Step | What does it |
|---|---|
| hear | Whisper speech-to-text (self-hosted) |
| what do they want | caller-intent model (fine-tuned MiniLM, 30 ms) plus keyword rules |
| which answer | the playbook's own FAQ/objection data, matched by multilingual sentence embeddings and word/spelling similarity |
| fill the answer | parsers for yes/no, dates, times, money, digits, choices, names, free text |
| speak | Kokoro (stock voices) or Chatterbox (your cloned voice), with per-sentence pitch, pace and pauses |

The bot is only as good as its data. More phrasings per FAQ entry, in every language your callers use (including romanized Urdu/Hindi), means more questions are understood.

## The four example playbooks (in `playbooks/`)

| File | Job | Shows |
|---|---|---|
| `credit-recovery.json` | Payment arrangement | Identity check before any account detail, compliance disclosure, amount and date read back, dispute and hardship routes |
| `medical-appointment.json` | Book a follow-up | Real open slots, nearest-time matching ("Thursday afternoon" becomes 2 pm), no medical advice, emergency stop |
| `cold-call-bag-sales.json` | Sell a product | Permission first, one objection answer and then the "no" is respected, secure checkout handoff |
| `cold-call-bag-sales-es.json` | The same in Spanish | Language selection: Spanish lines, voice, STT and acknowledgements, no English slipping in |

They load automatically the first time the console lists playbooks. Edits are saved in the database and are never overwritten by the files.

## Writing a playbook

```jsonc
{
  "id": "my-job", "name": "What it does",
  "persona": { "agent": "Sam", "company": "Acme", "voice": "am_michael", "language": "en", "speed": 1.0 },
  "opening": "Hi, this is Sam, an automated assistant from Acme.",
  "start": "first_question",
  "steps": [
    { "id": "first_question", "type": "ask", "ask": "Am I speaking with {customer.first_name}?",
      "slot": "yesno", "branches": [{ "in": ["yes"], "goto": "next_step" }, { "in": ["no"], "goto": "wrong_person" }] },
    { "id": "amount", "type": "ask", "ask": "What amount could you manage?", "slot": "money",
      "confirm": "So that's {value}, is that right?", "next": "date" },
    { "id": "wrong_person", "type": "end", "say": "Sorry to bother you. Goodbye.", "outcome": "WRONG-PARTY" }
  ],
  "faq": [{ "id": "price", "q": ["how much is it", "what's the price", "kitne ka hai", "cuánto cuesta"], "a": "It's {facts.price}." }],
  "objections": [{ "id": "expensive", "when": ["too expensive", "bohat mehenga"], "say": "I hear you...", "then": "continue", "max": 1 }],
  "facts": { "price": "forty nine dollars" },
  "messages": { "disclosure": "...automated assistant...", "optOut": "...", "handoff": "...", "notHeard": "...",
                "hold": "...", "callback": "...", "distress": "...call 911...", "goodbye": "..." }
}
```

**Step types:**
- `say` speaks, then continues.
- `ask` waits for an answer.
- `handoff` transfers the call to a team.
- `end` closes the call with an `outcome`.

**Slot types:** `yesno`, `date`, `datetime` (with `availability`), `digits`, `number`, `money`, `choice` (with `options` and `synonyms`), `name`, `free`.

**Branches:** `in` (a value), `eq` (equals a placeholder, e.g. the customer's date of birth), `gte` / `lt` (numbers).

**Placeholders:**
- `{agent}` and `{company}`;
- `{customer.<field>}`: anything you pass when the call starts; amounts and ISO dates are spoken naturally;
- `{slots.<step>}`: answers already given;
- `{facts.<key>}`;
- `{value}`: in a read-back.

**Other options:**
- `requires` on an FAQ entry withholds the answer until those steps are done. Use it for account details before identity is confirmed.
- `phrases` holds the engine's own short lines (acknowledgements, "didn't catch that") in the playbook's language.

`POST /api/playbooks` validates everything: missing steps, dead ends, more than one question per turn, turns that are too long, a disclosure that doesn't admit being automated. Errors block saving, and warnings explain the issue.

## Optional LLM (any provider, per playbook)

```jsonc
"llm": { "mode": "fallback" | "drive" | "off", "profile": "default", "model": "optional override",
         "instructions": "You are a calm credit recovery agent. Never threaten...", "temperature": 0.3 }
```

- **fallback**: the model answers only questions the playbook's data doesn't cover, from the facts you give it, then the flow continues.
- **drive**: the model also understands free-form answers, handles off-topic talk, and may hand off or end the call. The engine still owns the flow: answers go through the same parsers and read-backs, and compliance lines are spoken verbatim.
- **Never sent to the model:** emergencies, opt-outs, requests for a person, "are you a robot", and anything redacted.
- **Every reply is checked before it is spoken:**
  - no figures that aren't in the playbook, the customer record or the caller's words;
  - never claims to be human;
  - never asks for card numbers;
  - plain speech, two sentences at most.
- **When the model is slow, down or blocked**, the turn falls back to the deterministic engine. The caller never hears silence.
- **Configuration:** providers live in `.env` (`LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_PROFILES`). Check with `GET /api/llm` and `POST /api/llm {"prompt": "..."}`.

Without any LLM, the engine still understands an answer to the next question: "I could do three hundred" to "can you pay in full?" means **no**, and $300 is read back. A time that matches an open slot to "is now a good time?" means **yes**, and that slot is offered for confirmation.

## Rules no playbook can turn off

- An emergency or danger in the caller's words stops the business and points to help (`messages.distress`).
- "Stop calling" ends the call at once, with outcome `DNC`.
- "Are you a robot?" always gets the honest `disclosure`, then the bot goes back to the question.
- "A real person, please" means a handoff, or a callback when no person is available.
- Card numbers, PINs, passwords and SSNs are removed before anything is stored, and the caller is told not to share them.
- An objection is answered at most `max` times (default 1). After that, the caller's "no" ends the call politely.
- A structured answer ("yes please", "Thursday afternoon") is parsed before hold/callback intents. Real calls showed the intent model hearing "yes please" as "hold on".

## How it sounds

Every reply is split into sentences, and each sentence gets its own delivery (see `src/lib/voice/delivery.ts`):

| Sentence | Pace | Pitch |
|---|---|---|
| Greeting | Normal | About 1 semitone brighter |
| Quick acknowledgement ("Got it.") | A little quicker | Brighter |
| Empathy | Slower, longer pause after | About 1 semitone lower |
| Numbers, dates, codes | Slowest | Level |
| Disclosure or compliance | Steady | Level, no variation |
| Question | Natural (the "?" gives the rise) | Slight lift |

The caller's mood shifts the whole turn, one notch calmer than the caller. The bot is never brighter than an upset caller. It is slower with pauses for someone confused, and brisk for someone in a hurry. A small fixed variation keeps repeated lines from sounding stamped out.

The speech service applies pitch with PSOLA, which keeps the voice's character. Transcribing the shaped audio with Whisper gives the same words as the unshaped audio.

## Voice and language

- **Stock voice**: `persona.voice` is a Kokoro voice. English: `af_heart`, `am_michael`, `bf_emma`... Spanish: `ef_dora`, `em_alex`. Hindi: `hf_alpha`, `hm_omega`. Also French, Italian, Portuguese, Japanese and Chinese.
- **Your own cloned voice**:
  1. Register a 1–2 minute clean recording with `POST /v1/voices` on the speech service. The consent record is required.
  2. Set `persona.voice` to `clone:<id>`, or pass `"voice": "clone:<id>"` when starting a call.
  3. With the clone worker on `CLONE_MODEL=multilingual`, the same cloned voice speaks the playbook's `persona.language`: en, es, hi, ar, fr, de, it, pt, ru, tr, zh and others (23 in total). Urdu is not in the model; Hindi is the closest.
- **Pre-render the cloned voice**: `POST /api/playbooks/:id/prerender {"voice":"clone:<id>"}`.
  - Every fixed sentence of the playbook is generated once, in the background. During calls those sentences play instantly, and only sentences with names, amounts or dates are generated live.
  - On 2 CPU cores, a fixed line plays in 0.1 s after pre-rendering instead of about 40 s.

Measured on the test box with a synthetic reference voice:

| | English | Spanish | Hindi |
|---|---|---|---|
| Speaker similarity to the reference (same speaker 0.95, other speakers 0.52–0.67) | 0.92 | 0.90 | 0.92 |
| Whisper transcript of the clone | word-perfect | correct (brand name approximated) | understandable |
| Generation on 2 CPU cores | 12× slower than real time | 8× | 8× |

## API

| Method | Path | |
|---|---|---|
| GET | `/api/playbooks` | List |
| POST | `/api/playbooks` | Create or update (validated, version bumped) |
| GET / DELETE | `/api/playbooks/:id` | |
| POST | `/api/playbooks/:id/sessions` | Start a call. Body: `{ customer: {...}, voice? }`. Returns the opening line |
| POST | `/api/playbook-sessions/:sid/turn` | One caller turn. Body: `{ audioBase64, mime }` or `{ utterance }` |
| GET | `/api/playbook-sessions/:sid` | Transcript, slots, outcome, transfer target |
| GET | `/api/tts/stream/:token` | The reply's audio as it is generated: WAV, or `?format=ulaw` for 8 kHz phone audio |
| POST / GET | `/api/playbooks/:id/prerender` | Pre-render fixed lines in a cloned voice; progress |

Each turn returns the reply text right away, with a `streamUrl`. Playback starts in about 0.5–1.7 s on 2 CPU cores instead of waiting for the whole reply.

## Tests

- `npm run test:playbooks`: 13 scripted conversations, the Spanish one included, plus checks against intent-model misreads that happened on real calls. Runs offline.
- Real-engine run (Whisper `small` + intent model + embeddings + Kokoro, real 8 kHz caller audio, 2 CPU cores): **7/7 calls passed**. They covered a debt promise-to-pay, a dispute, a clinic booking with a side question, a romanized-Urdu price question with two objections, a sale, a full Spanish sale, and an opt-out.

  Per turn, the reply text was ready in 2.5–3.5 s (most of that is STT) and the first audio followed 0.5–1.7 s later. More CPU cores, or `base.en` for English-only lines, bring this down.
