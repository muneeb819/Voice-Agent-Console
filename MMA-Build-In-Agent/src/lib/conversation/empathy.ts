/* Empathy: notice the feeling -> respond to it in one sentence -> then the task.
 *
 * (voice-agent-conversation-craft: emotional intelligence, tone adaptation, reassurance,
 *  de-escalation; voice-agent-voice-delivery: tone recipes and pace.)
 *
 * The agent keeps a small emotional memory per call (call.meta.conv) so it can
 *  - answer the feeling before the question, in words that fit THAT feeling,
 *  - never repeat the same acknowledgement in one call ("I understand" x5 sounds scripted),
 *  - stay one notch calmer than the caller, and never sound bright after bad news,
 *  - slow down for worried, grieving or confused callers and tighten up for rushed ones,
 *  - notice a trend (two hard turns) and offer a person before the caller has to ask.
 */
import type { Intent } from "@/lib/intent";

export type Feeling = "calm" | "worried" | "frustrated" | "confused" | "grieving" | "rushed" | "upset";

export interface ConvMemory {
  feelings: Feeling[]; // one per caller turn, oldest first
  acksUsed: string[];
  struggle: number; // rises with frustration, confusion, distress and failed attempts
  frustration: number;
  repeats: number;
  wants: string[]; // what the caller said they need (for the human)
  language?: string; // language they asked for or spoke
  offeredPerson?: boolean;
  bargeIns?: number;
}

export function emptyMemory(): ConvMemory {
  return { feelings: [], acksUsed: [], struggle: 0, frustration: 0, repeats: 0, wants: [] };
}

const GRIEF = /\b(passed (away|on)|died|death|funeral|late (husband|wife|mother|father|mom|dad|son|daughter|partner)|widow|bereave|lost my (husband|wife|mother|father|mom|dad|son|daughter|partner))\b/i;
const WORRY = /\b(worried|worry|scared|afraid|terrified|anxious|panick|nervous|stressed|frightened|shaking)\b/i;
const UPSET = /\b(crying|upset|awful|terrible week|overwhelmed|wits' end|can't cope|hard time|lost my job|laid off|no money|can'?t afford (anything|it)|broke|naukri chali gayi|paise nahi)\b/i;
const RUSH = /\b(quick(ly)?|hurry|in a rush|busy|short on time|make it fast|on my break)\b/i;

/** Read how the caller feels on this turn, from their words and what they are doing. */
export function readFeeling(text: string, intent: Intent, failedAttempt: boolean): Feeling {
  if (GRIEF.test(text)) return "grieving";
  if (intent === "frustrated") return "frustrated";
  if (intent === "report_fraud" || WORRY.test(text)) return "worried";
  if (intent === "distress" || UPSET.test(text)) return "upset";
  if (intent === "repeat" || intent === "unsure") return "confused";
  if (intent === "callback" || RUSH.test(text)) return "rushed";
  if (failedAttempt) return "confused";
  return "calm";
}

/** Several phrasings per feeling; the call never hears the same one twice. */
const ACK: Record<Exclude<Feeling, "calm">, string[]> = {
  grieving: [
    "I'm so sorry for your loss.",
    "I'm really sorry. That's a lot to be dealing with right now.",
    "I'm sorry. Please take all the time you need.",
  ],
  worried: [
    "That sounds really worrying.",
    "I can hear this has you worried, and I'm glad you called.",
    "That's a stressful thing to find out. You did the right thing calling.",
  ],
  upset: [
    "I'm sorry you're going through this.",
    "That sounds like a really hard day.",
    "I'm sorry. We'll take this one step at a time.",
  ],
  frustrated: [
    "That's fair, and I'm sorry this is taking longer than you'd like.",
    "I hear you. Sorry for the hassle.",
    "You're right to be fed up. Let's get this sorted.",
  ],
  confused: [
    "No worries, let me put it more simply.",
    "That's okay, let's take it slowly.",
    "No problem at all.",
  ],
  rushed: ["I'll keep this quick.", "Understood, I'll be brief.", "Sure, let's be quick."],
};

/** Short acknowledgements after a correct answer, chosen by mood (never "Perfect!" after a hard moment). */
const PASS_ACK = {
  calm: ["Thanks.", "Got it.", "Perfect.", "Great, thank you.", "Thanks for that."],
  soft: ["Thank you.", "Okay.", "Thanks for that.", "That's it, thank you."],
  brisk: ["Got it.", "Thanks.", "Done."],
};

export function pick(options: string[], used: string[]): string {
  const fresh = options.find((o) => !used.includes(o));
  return fresh ?? options[used.length % options.length];
}

export function empathyLine(feeling: Feeling, mem: ConvMemory): string | null {
  if (feeling === "calm") return null;
  return pick(ACK[feeling], mem.acksUsed);
}

/** The mood the agent should stay in: the hardest feeling of the last two turns. */
export function currentMood(mem: ConvMemory): Feeling {
  const recent = mem.feelings.slice(-2);
  const order: Feeling[] = ["grieving", "upset", "worried", "frustrated", "confused", "rushed", "calm"];
  return order.find((f) => recent.includes(f)) ?? "calm";
}

export function passAck(mem: ConvMemory): string {
  const mood = currentMood(mem);
  const set = mood === "calm" ? PASS_ACK.calm : mood === "rushed" ? PASS_ACK.brisk : PASS_ACK.soft;
  return pick(set, mem.acksUsed);
}

/** Pace (multiplier on the base TTS speed) and style for the agent's reply. */
export function toneFor(mood: Feeling): { speed: number; note: string } {
  switch (mood) {
    case "grieving":
      return { speed: 0.9, note: "gentle, slow, no cheer" };
    case "worried":
    case "upset":
      return { speed: 0.92, note: "calm, steady, reassuring" };
    case "frustrated":
      return { speed: 0.94, note: "low, plain, no excuses" };
    case "confused":
      return { speed: 0.9, note: "slower, simpler words" };
    case "rushed":
      return { speed: 1.04, note: "brisk, to the point" };
    default:
      return { speed: 1.0, note: "warm, natural" };
  }
}

/** Update the memory after a caller turn. Returns the new memory (immutable style). */
export function remember(
  mem: ConvMemory,
  feeling: Feeling,
  intent: Intent,
  opts: { failedAttempt: boolean; ack?: string | null; want?: string | null },
): ConvMemory {
  const next: ConvMemory = {
    ...mem,
    feelings: [...mem.feelings, feeling].slice(-12),
    acksUsed: opts.ack ? [...mem.acksUsed, opts.ack].slice(-20) : mem.acksUsed,
    wants: opts.want ? [...mem.wants, opts.want].slice(-5) : mem.wants,
  };
  if (intent === "frustrated") next.frustration += 1;
  if (intent === "repeat") next.repeats += 1;
  next.struggle =
    mem.struggle +
    (intent === "frustrated" ? 2 : 0) +
    (intent === "distress" ? 1 : 0) +
    (intent === "repeat" && next.repeats >= 2 ? 1 : 0) +
    (opts.failedAttempt ? 1 : 0);
  return next;
}

/** Proactive handoff: offer (once) or hand over a person before the caller has to fight for one. */
export function shouldHandOff(mem: ConvMemory): "transfer" | "offer" | null {
  if (mem.frustration >= 2 || mem.struggle >= 5) return "transfer";
  if (mem.struggle >= 3 && !mem.offeredPerson) return "offer";
  return null;
}

/** Every built-in line this file can say (for pre-rendering them in a cloned voice). */
export function builtinLines(): string[] {
  return [...Object.values(ACK).flat(), ...PASS_ACK.calm, ...PASS_ACK.soft, ...PASS_ACK.brisk];
}
