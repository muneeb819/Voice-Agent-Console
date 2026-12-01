/* A spoken turn is built from short parts, not written as one paragraph.
 *
 *   [empathy]  "That sounds really worrying."        slower, then a real pause so it lands
 *   [ack]      "Thanks."                             one connector at most
 *   [heard]    "I heard March fourth, nineteen..."   active listening on a retry
 *   [body]     "What's your date of birth?"          the one question of the turn
 *
 * With a speech service that supports SSML (v1.4+ advertises "ssml" on GET /), parts become
 * <prosody>/<break> markup with exact pauses. Otherwise they are joined as plain text and the
 * punctuation carries the rhythm. The display text never contains markup.
 */
import { toSpokenText } from "@/lib/voice/spoken";
import { planSentence, sentences, type SentenceKind } from "@/lib/voice/delivery";
import type { Feeling } from "@/lib/conversation/empathy";

export interface Part {
  text: string;
  role: "empathy" | "ack" | "heard" | "boundary" | "body";
  rate?: number; // relative to the turn speed
  pauseAfterMs?: number;
}

const DEFAULT_PAUSE: Record<Part["role"], number> = {
  empathy: 350,
  boundary: 300,
  heard: 250,
  ack: 150,
  body: 0,
};

const DEFAULT_RATE: Record<Part["role"], number> = {
  empathy: 0.94,
  boundary: 0.95,
  heard: 0.92, // numbers said back slowly
  ack: 1.0,
  body: 1.0,
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function displayText(parts: Part[]): string {
  return parts
    .map((p) => p.text.trim())
    .filter(Boolean)
    .join(" ");
}

const ROLE_KIND: Partial<Record<Part["role"], SentenceKind>> = {
  empathy: "empathy",
  boundary: "disclosure",
  ack: "ack",
};

export interface SsmlOptions {
  /** How the caller sounds now; shapes pitch, pace and pauses (see voice/delivery.ts). */
  mood?: Feeling;
  /** Emit pitch="..st" (only when the speech service advertises the "pitch" feature). */
  pitch?: boolean;
  /** Language of the text. English text gets spoken formatting (numbers, dates, respellings);
   *  other languages are passed as written (the playbook writes them the way they are said). */
  language?: string;
}

export function toSSML(parts: Part[], opts: SsmlOptions = {}): string {
  const mood = opts.mood ?? "calm";
  const out: string[] = [];
  const live = parts.filter((p) => p.text.trim());
  live.forEach((p, pi) => {
    const ss = sentences(p.text);
    ss.forEach((sentence, si) => {
      const forced = ROLE_KIND[p.role] ?? (p.role === "heard" && /\d/.test(sentence) ? "numbers" : undefined);
      const d = planSentence(sentence, mood, forced);
      const rate = p.rate ?? d.rate; // the planner already knows empathy is slower, numbers slowest, ...
      const attrs = [`rate="${Math.round(rate * 100)}%"`];
      if (opts.pitch && Math.abs(d.pitch) >= 0.1) attrs.push(`pitch="${d.pitch > 0 ? "+" : ""}${d.pitch}st"`);
      const english = !opts.language || opts.language.toLowerCase().startsWith("en");
      out.push(`<prosody ${attrs.join(" ")}>${esc(english ? toSpokenText(sentence) : sentence)}</prosody>`);
      const lastOfPart = si === ss.length - 1;
      const lastOfTurn = lastOfPart && pi === live.length - 1;
      if (!lastOfTurn) {
        const pause = lastOfPart ? Math.max(p.pauseAfterMs ?? DEFAULT_PAUSE[p.role], d.pauseAfterMs) : d.pauseAfterMs;
        if (pause > 0) out.push(`<break time="${pause}ms"/>`);
      }
    });
  });
  return `<speak>${out.join(" ")}</speak>`;
}

/** Words in the turn: used to keep turns short (the QA lint flags long ones). */
export function turnWords(parts: Part[]): number {
  return displayText(parts).split(/\s+/).filter(Boolean).length;
}
