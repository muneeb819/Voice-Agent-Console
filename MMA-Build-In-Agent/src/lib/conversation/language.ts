/* Language and cultural fit.
 *
 * - Code-mixing ("haan ji main hi hoon", "sí, soy yo", "ek minute") is understood and scored
 *   normally (verify.ts + the intent model): no forced switch.
 * - An explicit request for another language hands the caller to a person, with the handoff
 *   line spoken IN that language when the speech service has a voice for it.
 */
import type { Part } from "@/lib/conversation/compose";

export interface Lang {
  code: string;
  name: string;
}

const NAMED: Array<[RegExp, Lang]> = [
  [/\b(spanish|espa[nñ]ol|castellano|no hablo)\b/i, { code: "es", name: "Spanish" }],
  [/\burdu\b/i, { code: "ur", name: "Urdu" }],
  [/\b(hindi|hindustani)\b/i, { code: "hi", name: "Hindi" }],
  [/\bpunjabi\b/i, { code: "pa", name: "Punjabi" }],
  [/\b(arabic|arabi)\b/i, { code: "ar", name: "Arabic" }],
  [/\b(french|fran[cç]ais)\b/i, { code: "fr", name: "French" }],
  [/\b(portuguese|portugu[eê]s)\b/i, { code: "pt", name: "Portuguese" }],
];

/**
 * The language the caller ASKED for, or null. Only explicit requests count; an answer that
 * merely contains another language (code-mixing) is not a request to switch.
 */
export function languageOf(text: string, flagged: boolean, _sttLang?: string, _prob?: number): Lang | null {
  const named = NAMED.find(([rx]) => rx.test(text));
  if (named) return named[1];
  if (/\b(mein baat|me baat|bol sakte|baat kar sakte)\b/i.test(text)) return { code: "ur", name: "Urdu" };
  if (flagged) return { code: "other", name: "another language" };
  return null;
}

/** The handoff line, in the caller's language where a Kokoro voice exists. */
export function languageLine(l: Lang): { parts: Part[]; voice?: string } {
  switch (l.code) {
    case "es":
      return {
        voice: "ef_dora",
        parts: [{ role: "body", text: "Claro. Le comunico ahora mismo con una persona de nuestro equipo. Un momento, por favor." }],
      };
    case "ur":
    case "hi":
    case "pa":
      // Hindustani in Devanagari for the Hindi voice: understood by Urdu, Hindi and most Punjabi speakers.
      return {
        voice: "hf_alpha",
        parts: [{ role: "body", text: "ज़रूर। मैं आपको अभी हमारी टीम के एक सदस्य से जोड़ रही हूँ। बस एक पल।" }],
      };
    case "fr":
      return {
        voice: "ff_siwis",
        parts: [{ role: "body", text: "Bien sûr. Je vous mets en relation avec un membre de notre équipe. Un instant, s'il vous plaît." }],
      };
    case "pt":
      return {
        voice: "pf_dora",
        parts: [{ role: "body", text: "Claro. Vou transferir você para alguém da nossa equipe. Um momento, por favor." }],
      };
    default:
      return {
        parts: [{ role: "body", text: `Of course. I'll connect you to a team member now, and I've let them know you'd prefer ${l.name}.` }],
      };
  }
}

/** "I need a new debit card" -> "a new debit card"; "what's my balance" -> "your balance". */
export function paraphraseNeed(text: string): string {
  let t = text.trim().replace(/[.?!]+$/, "");
  t = t.replace(/^(um+|uh+|so|well|okay|ok|yeah|hi|hello|and)[, ]+/i, "");
  t = t.replace(
    /^(i (really )?(need|want|would like|'d like|was hoping)( to)?|can you|could you|can i|could i|please|help me( with)?|i'm calling (about|to)|i am calling (about|to)|what's|what is|when is|has|have|is)\s+/i,
    "",
  );
  t = t.replace(/\bmy\b/gi, "your").replace(/\bI'm\b/g, "you're").replace(/\bI\b/g, "you").replace(/\bme\b/gi, "you");
  const words = t.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 10) return "";
  return words.join(" ");
}
