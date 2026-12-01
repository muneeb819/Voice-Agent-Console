/* Active listening helpers.
 *
 * looksIncomplete: semantic end-of-turn. Silence alone cuts callers off mid-thought ("March
 * fourteenth... nineteen..."), so live mode sends what it has; if the answer is clearly
 * unfinished for this question, the agent keeps listening instead of scoring a half answer.
 *
 * heardBack: on a retry, say back what we heard, so an STT slip can be caught by the caller
 * ("I heard four four one seven"). It repeats only the caller's own words, never the record.
 */
import { digits, parseDate } from "@/lib/verify";
import { dateSpoken, digitsSpoken } from "@/lib/voice/spoken";

const TRAILING_CONNECTOR = /\b(and|um+|uh+|er+|so|but|my|the|is|it's|its|of|uh huh|like|then|because)\s*[.,…-]*$/i;
const SPELLED = /\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/gi;

function digitCount(text: string): number {
  return digits(text).length + (text.match(SPELLED) ?? []).length;
}

export function looksIncomplete(kind: string, text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (TRAILING_CONNECTOR.test(t)) return true;
  switch (kind) {
    case "last4": {
      const n = digitCount(t);
      return n > 0 && n < 4;
    }
    case "otp": {
      const n = digitCount(t);
      return n > 0 && n < 6;
    }
    case "dob": {
      if (parseDate(t)) return false;
      const hasMonth = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(t);
      const hasYear = /\b(19|20)\d{2}\b|\bnineteen\b|\btwo thousand\b/i.test(t);
      return hasMonth && !hasYear;
    }
    default:
      return false;
  }
}

/** "I heard …" for a retry, or null when there is nothing clear to say back. */
export function heardBack(kind: string, text: string): string | null {
  switch (kind) {
    case "dob": {
      const d = parseDate(text);
      return d ? `I heard ${dateSpoken(d)}.` : null;
    }
    case "last4":
    case "otp": {
      const d = digits(text);
      const want = kind === "last4" ? 4 : 6;
      if (d.length >= 3 && d.length <= want + 2) return `I heard ${digitsSpoken(d)}.`;
      return null;
    }
    default:
      return null;
  }
}
