# Voice tuning and evaluation

## What actually controls the voice (self-hosted Kokoro)

| You want | Real lever | Where |
|---|---|---|
| Gender, accent, pitch, warmth | **Choice of voice**. There's no pitch slider | `SPEECH_VOICE_ID` |
| Base speed | 0.25–4, 1.0 normal. Use 0.9–0.95 for older callers. Don't go below 0.85 | `SPEECH_TTS_SPEED` |
| Slower numbers and required wording | Per-line pacing: 0.95× for lines with numbers or codes, 0.92× for closing or compliance lines, 0.94× for reassurance | `pacingFor()` in `src/lib/voice/spoken.ts` |
| Pronunciation of numbers, dates, money, acronyms | **Spelling**: the text is rewritten for the ear before TTS | `toSpokenText()` and `RESPELLINGS` |
| Pauses and intonation | Punctuation: comma = half beat, full stop = full beat, `?` rises | The script text |
| Whisper, laugh, sigh | **Not available.** Never write "haha" or "*sighs*", because it gets read aloud | — |
| "Studio quality" | Limited by the 8 kHz phone line, not by the bot | — |

### Audition (do this before go-live)

Play the same two lines in each candidate voice **on a phone handset**, not headphones:
"Hi, thanks for calling Meridian Credit Union. I'm Riley." and "The last four digits of your member number, please."

Candidates: `af_heart` (default), `af_bella`, `af_sarah` (US female); `am_michael`, `am_adam` (US male); `bf_emma` (UK female); `bm_george` (UK male). Keep **one voice per bot**, and never switch voices mid-call.

To add a pronunciation fix, add a respelling to `RESPELLINGS` (for example `[/\bSzymanski\b/g, "Shi-MAN-skee"]`), listen, and keep it only if it sounds right.

## Automated QA: `/api/voice/eval`

Open it from **speech → voice & script QA report**, or use the API:

- `GET /api/voice/eval?format=md` gives a Markdown report (sample in `VOICE_EVAL_REPORT.md`).
- `GET /api/voice/eval` gives JSON, including base64 audio for the 7 pronunciation clips.
- `GET /api/voice/eval?audio=0` runs the lint checks only.

It checks:
- **Member-data leak (critical).** No spoken line may contain a member's name, date of birth (in any spoken form), last four digits, member number or phone number. It caught the original date-of-birth retry line, which read out Adaeze Okonkwo's real birthday as "an example".
- **AI disclosure (critical).** The greeting must say the caller is talking to an automated assistant.
- **Craft checks.** Terminal punctuation, one question per turn, sentence length, scripted fillers, symbols that would be read aloud, retry lines identical to the first ask, repetitive openings, persona never-say words, no contractions.
- **Pronunciation list** (name, company, product, phone, money, date, acronym). Shows what is written next to what is sent to TTS, rendered through the real voice, with latency.

**Gate:** 0 critical, 0 to fix, TTS working. Re-run it after any change to the script, voice, speed or provider.

## By ear (can't be automated)

Score each area 1 to 5. A 3 is acceptable, and anything below 3 must be fixed. Use 10 real test calls covering a calm, hesitant, angry and chatty caller and a noisy line.

| Area | Listen for |
|---|---|
| Human-likeness | Would a stranger take it for a person in the first five seconds? |
| Clarity | Every word understandable on a phone |
| Pronunciation | The 7 clips, plus the members' names |
| Tone fit | Calm after "I can't remember", steady with an angry caller, never bright after frustration |
| Rhythm and pitch | Varied sentence rhythm, no wobble between lines |
| Persona consistency | Same name, words and energy from start to end and across days |
| Latency | Feels immediate after the caller stops |

Detection checks (yes/no, with timestamps): robotic, monotone, repetitive intonation, pauses over 2 seconds, clicks or clipped words, too fast for numbers.

End every review with the three worst lines and three concrete fixes. For each fix, say whether it's a problem with the **voice**, the **text** or the **line**, because each is fixed in a different place.

## Voice cloning

Not used. If you add a cloned voice later, get the speaker's written consent for AI calls to the public first, version it (for example `riley-2026-12-v1`), keep the previous version for rollback, and score it blind against the original before switching.
