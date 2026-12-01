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

export function toSSML(parts: Part[]): string {
  const body = parts
    .filter((p) => p.text.trim())
    .map((p, i, all) => {
      const rate = p.rate ?? DEFAULT_RATE[p.role];
      const spoken = esc(toSpokenText(p.text));
      const seg = Math.abs(rate - 1) > 0.001 ? `<prosody rate="${Math.round(rate * 100)}%">${spoken}</prosody>` : spoken;
      const pause = i < all.length - 1 ? (p.pauseAfterMs ?? DEFAULT_PAUSE[p.role]) : 0;
      return pause ? `${seg}<break time="${pause}ms"/>` : seg;
    })
    .join(" ");
  return `<speak>${body}</speak>`;
}

/** Words in the turn: used to keep turns short (the QA lint flags long ones). */
export function turnWords(parts: Part[]): number {
  return displayText(parts).split(/\s+/).filter(Boolean).length;
}
