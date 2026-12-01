# Conversation engine: timing, delivery, reliability and empathy

What each ability is, where it lives, and what was measured. "Live mode" is the **live** button
next to the mic: hands-free with automatic turn-taking.

## Empathy (emotional intelligence)

`src/lib/conversation/empathy.ts`. Every caller turn goes **notice → name quietly → answer the feeling → then the task**.

- **Reads the feeling** from the caller's words and actions: grieving ("passed away"), worried (fraud, "scared", "stressed"), upset, frustrated, confused (repeats, wrong answers, "I don't know"), rushed.
- **Answers it in words that fit the feeling**, before the question. "I'm so sorry for your loss." "That sounds really worrying, and you did the right thing calling." "That's fair, and I'm sorry this is taking longer than you'd like."
- **Never repeats itself.** There are several phrasings per feeling, and the call's memory prevents any acknowledgement from being said twice.
- **Matches tone and pace** to the mood, staying one notch calmer than the caller:

  | Mood | Speed | After a correct answer |
  |---|---|---|
  | grieving | 0.90× | "Thank you." (never "Perfect!") |
  | worried / upset | 0.92× | "Okay." / "Thanks for that." |
  | frustrated | 0.94× | plain, no cheer |
  | confused | 0.90× | simpler wording |
  | rushed | 1.04× | "Got it." / "Done." |
  | calm | 1.00× | rotates "Thanks." / "Got it." / "Perfect." |

- **Notices a trend.** A struggle score rises with frustration, distress, repeats and failed answers. At 3 the agent offers a person once. At 5, or on a second frustration, it hands over without waiting to be asked.
- **Never uses feelings to push.** A grieving or frightened caller goes to a person. The agent never leans on emotion to get them through the questions.

## Timing and turn-taking (live mode)

`src/lib/live/turn-taking.ts` is the pure logic (unit-tested). `src/lib/live/browser.ts` is the mic, AudioWorklet and WAV encoding.

| Ability | How | Measured |
|---|---|---|
| Interruption handling | Caller speech over the agent for 180 ms stops playback at once. Queued agent lines are dropped. The caller's words are captured from 400 ms before they started | Real Chrome with a fake mic: agent stopped **~257 ms** after the caller began. Unit test: 180 ms. Loud echo with no echo cancellation: **no false barge-ins** |
| Echo safety | The engine learns the agent's own echo level in the first 250 ms and only counts clearly louder audio. Mic echo cancellation is on | Unit tests 1 and 1b |
| Smart response delays | End-of-turn silence per question: yes/no 650 ms, name 900 ms, date 1.1 s, last four 1.3 s, code 1.5 s. The room's noise floor is learned | Digits survived a 900 ms pause between groups |
| Semantic wait | If an answer is clearly unfinished ("four four…", a date with no year, or ending in "and", "um"), the server answers `202 incomplete` and the agent keeps listening for 1.8 s more instead of scoring half an answer | E2E scenario G |
| No dead air | If the server takes more than 900 ms, a short "Okay, one moment." plays (once per turn). After 9 s of silence: "Are you still there?" plus the question, then live listening pauses after 2 tries | |
| Backchanneling | "Mm-hmm." / "I see." at a natural pause (≥ 320 ms) after ≥ 3.5 s of talking, at most 2 per turn and 5 s apart. **Never** while the caller reads digits, dates or codes. The mic ignores the cue's own echo | Unit test 4 |
| Seamless handoff | See below | |

## Seamless human handoffs

`src/lib/conversation/handoff.ts`. Every transfer carries a handoff: the reason, priority (urgent, high or normal), whether the caller is verified, each check's result, the caller's last words, what they need, how they're feeling, their language, any risk flag, and a **suggested opening line** for the specialist. It appears on the console (the **Handoff to specialist** card), in the API response and in `call.meta.handoff`. It's also POSTed to `HANDOFF_WEBHOOK_URL` if you set one (your ACD or CRM).

| Trigger | Goes to | Code |
|---|---|---|
| Fraud or scam reported (early, unverified) | Fraud & Disputes, **urgent** | XFER-FRAUD |
| Bereavement, power of attorney, complaint, accessibility | Supervisor desk, high | XFER-CPX |
| Not the primary member (edge case) | Tier 1, high | XFER-REQ |
| Asked for a person | Tier 1 | XFER-REQ |
| Frustrated twice, or struggle ≥ 5 | Tier 1 | XFER-REQ |
| Asked for another language | Tier 1 (language noted) | XFER-LANG |
| Verified | Tier 1 (Fraud if the account carries a risk flag) | XFER-VER / XFER-FRD |

## Speech delivery and phrasing

- **Spoken formatting** (`spoken.ts`): phone numbers become "four one five, five five five, oh one four two, extension…", codes are read digit by digit, dates become "March fourteenth, nineteen eighty-seven", "$12.50" becomes "twelve dollars and fifty cents", and acronyms are spelled ("I D").
- **Short, spoken turns**: each turn is built from parts (`compose.ts`) with at most one question: [empathy] [ack] [heard-back] [question]. The QA lint enforces a word budget per turn. The greeting was cut to about 40 words.
- **Natural pacing and pauses**: with speech service v1.4 the turn is sent as SSML. The empathy part is spoken at 94% speed followed by a real 350 ms pause, heard-back numbers at 92% followed by 250 ms, and acknowledgements get 150 ms. Pauses are exact because the speech service synthesizes segments and inserts real silence (Kokoro has no SSML of its own). It falls back to plain text and punctuation on older services. Set `SPEECH_SSML=off` to disable it.
- **Controlled fillers and tone**: at most one connector per turn, rotated so consecutive turns don't start the same. Scripted fillers ("um", "hmm") are blocked by the lint. Required wording is spoken at 0.92× with no fillers.

## Conversational reliability

- **Active listening.** On a retry the agent says back what it heard ("I heard March fourteenth, nineteen eighty."), so an STT slip can be caught. Requests are paraphrased and confirmed ("Got it, a new debit card.") and passed to the specialist. It answers the caller's question first, then goes back to the script.
- **Clarity.** The lint flags jargon (authenticate, disposition, queue, ticket…) and phrases from the persona's never-say list.
- **Language and cultural fit.** Code-mixing works and is *not* treated as a language switch: "haan ji main hi hoon", "ji nahi", "sí, soy yo", "14 de marzo de 1987", "ek minute". An explicit request ("Urdu mein baat kar sakte hain?", "¿Habla español?") is answered **in that language** (a Hindi voice reading Hindustani, which Urdu speakers understand, or a Spanish voice) and handed to a person with the language noted. The agent never guesses gender or uses titles.
- **Clear identity and boundaries.** The greeting says it's an automated assistant. "Is this a robot?" always gets an honest yes. The agent never asks for a PIN, password, full card number or SSN (a critical lint check). If a caller volunteers one, it's **removed before it is stored, scored or shown**, and the agent says once: "please don't share your PIN, password or full card number with me". The rest of what they said still counts.

## Tests

- `npm run test:turns` runs 7 turn-taking scenarios: barge-in latency, echo safety, digit pauses, continuation, backchannel, silence, room noise.
- `npm run test:live-browser` runs real Chrome with a fake microphone, measuring barge-in, capture and scoring.
- `/api/voice/eval` is the script QA gate (leaks, disclosure, sensitive asks, turn budget, jargon, pronunciation).

## Limits (honest)

- Live mode in the browser relies on its echo cancellation and on headphones or a handset for best results. On a phone line, run the same `TurnTaker` logic on the telephony audio stream.
- Kokoro has no whisper, laugh or sigh, and no Indian, Pakistani or Arabic English voices. Arabic has no Kokoro voice, so that handoff line is in English.
- Backchannels are cue clips mixed in by the browser. On telephony they would be injected into the outbound audio stream.
