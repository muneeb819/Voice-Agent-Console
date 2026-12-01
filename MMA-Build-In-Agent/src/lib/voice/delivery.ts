/* Delivery planner: how each sentence should SOUND.
 *
 * A person on the phone does not read every sentence the same way. They brighten a greeting, slow
 * down and drop a little for bad news, slow right down for numbers, keep a disclosure steady, and
 * are quick and light on "Got it". Monotone delivery (same pitch, same pace, same pause on every
 * line) is the main reason a bot sounds robotic, even with a good voice.
 *
 * This file turns each sentence of a turn into { rate, pitch, pauseAfter } using:
 *   1. what the sentence is doing (greeting, question, numbers, empathy, disclosure, ...);
 *   2. how the caller sounds right now (mirror one notch calmer: never brighter than an upset caller);
 *   3. a tiny, deterministic variation so repeated lines never sound stamped out.
 * The speech service applies rate per segment, pitch with PSOLA (keeps the voice's character),
 * and pauses as exact silences. Questions get their rise from the "?" which the voice already reads.
 */
import type { Feeling } from "@/lib/conversation/empathy";

export type SentenceKind =
  | "greeting"
  | "ack" // "Got it." "Perfect." "Thanks."
  | "question"
  | "numbers" // codes, dates, phone numbers, amounts: slow and level
  | "disclosure" // AI identity, recording, consent, compliance: steady, unhurried
  | "empathy"
  | "apology"
  | "handoff" // what happens next
  | "closing"
  | "statement";

export interface Delivery {
  kind: SentenceKind;
  rate: number; // multiplier on the turn speed
  pitch: number; // semitones
  pauseAfterMs: number;
}

/** Base delivery per kind (calm caller). Pitch values are small on purpose: 1 semitone is clearly audible. */
const BASE: Record<SentenceKind, Omit<Delivery, "kind">> = {
  greeting: { rate: 1.0, pitch: 1.0, pauseAfterMs: 180 },
  ack: { rate: 1.06, pitch: 0.7, pauseAfterMs: 120 },
  question: { rate: 0.98, pitch: 0.3, pauseAfterMs: 0 },
  numbers: { rate: 0.88, pitch: 0, pauseAfterMs: 260 },
  disclosure: { rate: 0.95, pitch: -0.3, pauseAfterMs: 220 },
  empathy: { rate: 0.92, pitch: -1.0, pauseAfterMs: 380 },
  apology: { rate: 0.95, pitch: -0.6, pauseAfterMs: 200 },
  handoff: { rate: 0.97, pitch: 0, pauseAfterMs: 200 },
  closing: { rate: 0.98, pitch: 0.5, pauseAfterMs: 150 },
  statement: { rate: 1.0, pitch: 0, pauseAfterMs: 170 },
};

/** How the caller's state shifts pitch and pauses. Rule: never brighter than an upset caller.
 *  (The turn's overall speed for the mood is set once by toneFor() in empathy.ts; `rate` here is only a
 *  small extra nudge, so the two never stack into a drag.) */
const MOOD: Record<Feeling, { rate: number; pitch: number; pause: number; maxPitch: number }> = {
  calm: { rate: 1, pitch: 0, pause: 1, maxPitch: 2 },
  worried: { rate: 1, pitch: -0.4, pause: 1.15, maxPitch: 0.3 },
  upset: { rate: 1, pitch: -0.5, pause: 1.15, maxPitch: 0 },
  frustrated: { rate: 1, pitch: -0.6, pause: 0.9, maxPitch: 0 }, // shorter pauses: don't drag it out
  grieving: { rate: 1, pitch: -1.0, pause: 1.35, maxPitch: -0.3 },
  confused: { rate: 1, pitch: 0, pause: 1.3, maxPitch: 1 },
  rushed: { rate: 1, pitch: 0, pause: 0.6, maxPitch: 1.5 },
};

const RX = {
  greeting: /^(hi|hello|hey|good (morning|afternoon|evening)|thanks for calling|thank you for calling|hola|buenos|buenas|assalam|salaam|namaste)\b/i,
  ack: /^(got it|perfect|great|thanks|thank you|okay|ok|sure|of course|lovely|wonderful|excellent|alright|all right|right|understood|no problem|claro|perfecto|gracias|ji|theek)\b[^.?!]{0,25}[.!]?$/i,
  empathy: /\b(sorry to hear|sounds (really )?(worrying|stressful|hard|difficult|frustrating)|that'?s (hard|tough|a lot)|i understand|i can hear|must be|take your time|no rush)\b/i,
  apology: /^(sorry|my apologies|apologies|i apologi[sz]e)\b/i,
  disclosure: /\b(automated assistant|virtual assistant|i'?m an ai|i am an ai|not a person|recorded|recording|consent|terms|disclos|licensed|for (quality|training) purposes)\b/i,
  handoff: /\b(connect(ing)? you|transfer(ring)?|put(ting)? you (straight )?through|a (specialist|person|colleague|team member) will|next,? i'?ll|what happens next|in a few seconds|call you back)\b/i,
  closing: /\b(goodbye|bye|have a (good|great|nice|lovely)|take care|thanks for your time)\b/i,
  numbers: /(\d[\d\s,.-]{2,}|\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b(\s*,?\s*\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b){2,}|\$\s?\d|\bdollars?\b.*\d|\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d)/i,
};

export function classifySentence(s: string): SentenceKind {
  const t = s.trim();
  if (RX.greeting.test(t)) return "greeting";
  if (RX.apology.test(t)) return "apology";
  if (RX.empathy.test(t)) return "empathy";
  if (RX.disclosure.test(t)) return "disclosure";
  if (RX.numbers.test(t)) return "numbers";
  if (t.endsWith("?")) return "question";
  if (RX.handoff.test(t)) return "handoff";
  if (RX.closing.test(t)) return "closing";
  if (RX.ack.test(t) && t.split(/\s+/).length <= 5) return "ack";
  return "statement";
}

/** Split into sentences, keeping the closing punctuation (the voice reads it as intonation). */
export function sentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Small stable variation per sentence (±0.25 st, ±2% rate) so the same kind never sounds stamped. */
function jitter(s: string): { pitch: number; rate: number } {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  const a = ((h >>> 0) % 1000) / 1000 - 0.5; // -0.5..0.5
  const b = (((h >>> 10) >>> 0) % 1000) / 1000 - 0.5;
  return { pitch: a * 0.5, rate: 1 + b * 0.04 };
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function planSentence(s: string, mood: Feeling = "calm", forced?: SentenceKind): Delivery {
  const kind = forced ?? classifySentence(s);
  const base = BASE[kind];
  const m = MOOD[mood] ?? MOOD.calm;
  const j = kind === "numbers" || kind === "disclosure" ? { pitch: 0, rate: 1 } : jitter(s); // keep these level
  let pitch = base.pitch + m.pitch + j.pitch;
  pitch = Math.max(-2, Math.min(m.maxPitch, pitch));
  const rate = Math.max(0.8, Math.min(1.15, base.rate * m.rate * j.rate));
  return { kind, rate: round(rate), pitch: round(pitch, 1), pauseAfterMs: Math.round(base.pauseAfterMs * m.pause) };
}

/** Plan a whole turn. The last sentence never gets a trailing pause (silence after it is the caller's turn). */
export function planTurn(text: string, mood: Feeling = "calm"): Array<Delivery & { text: string }> {
  const ss = sentences(text);
  return ss.map((t, i) => {
    const d = planSentence(t, mood);
    return { ...d, text: t, pauseAfterMs: i === ss.length - 1 ? 0 : d.pauseAfterMs };
  });
}
