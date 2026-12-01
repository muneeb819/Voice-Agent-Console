/* Voice delivery: write text the way it should be SAID before it reaches TTS.
 *
 * From the voice-agent-voice-delivery skill: the speech engine has no pronunciation
 * dictionary, so pronunciation, pacing and intonation are controlled by the text itself.
 *  - digit strings that are codes / member numbers are read digit by digit, in groups
 *  - phone numbers are grouped 3-3-4 with "oh" for zero
 *  - ISO dates become "March fourteenth, nineteen eighty-seven"
 *  - money becomes words
 *  - acronyms are spelled ("I D") or expanded ("one-time code")
 *  - every line ends with terminal punctuation, so statements do not rise like questions
 *  - visual-only characters (bullets, ·, →, *) are removed: they would be read aloud
 */

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const ORDINAL: Record<string, string> = {
  one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth",
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December"];

/** Pronunciations by spelling (skill Area 4). Keep this list short and tested. */
export const RESPELLINGS: Array<[RegExp, string]> = [
  [/\bphoto ID\b/gi, "photo I D"],
  [/\bIDs\b/g, "I Ds"],
  [/\bID\b/g, "I D"],
  [/\bOTP\b/g, "one-time code"],
  [/\bPIN\b/g, "pin"],
  [/\bSSN\b/g, "Social Security number"],
  [/\bATM\b/g, "A T M"],
  [/\bSOMA\b/g, "So-Ma"],
  [/\be-?mail\b/gi, "email"],
  [/\s*\bext\.?\s*(?=\d)/gi, ", extension "],
];

export function numberToWords(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (n < 0) return `minus ${numberToWords(-n)}`;
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberToWords(n % 100)}` : ""}`;
  if (n < 1_000_000) {
    return `${numberToWords(Math.floor(n / 1000))} thousand${n % 1000 ? ` ${numberToWords(n % 1000)}` : ""}`;
  }
  return `${numberToWords(Math.floor(n / 1_000_000))} million${n % 1_000_000 ? ` ${numberToWords(n % 1_000_000)}` : ""}`;
}

export function ordinal(n: number): string {
  const w = numberToWords(n);
  const parts = w.split("-");
  const last = parts.pop()!;
  const ord = ORDINAL[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return [...parts, ord].join("-");
}

/** 1987 -> "nineteen eighty-seven", 2005 -> "two thousand five", 2010 -> "twenty ten". */
export function yearWords(y: number): string {
  if (y >= 2000 && y < 2010) return `two thousand${y % 10 ? ` ${ONES[y % 10]}` : ""}`;
  const hi = Math.floor(y / 100);
  const lo = y % 100;
  if (lo === 0) return `${numberToWords(hi)} hundred`;
  return `${numberToWords(hi)} ${lo < 10 ? `oh ${ONES[lo]}` : numberToWords(lo)}`;
}

/** Digit-by-digit with zero as "zero" (codes) or "oh" (phone numbers). */
export function digitsSpoken(d: string, zero: "zero" | "oh" = "zero"): string {
  return d
    .split("")
    .map((c) => (c === "0" ? zero : ONES[Number(c)]))
    .join(" ");
}

export function dateSpoken(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  return `${MONTHS[Number(m[2]) - 1]} ${ordinal(Number(m[3]))}, ${yearWords(Number(m[1]))}`;
}

function money(amount: string): string {
  const [d, c] = amount.replace(/,/g, "").split(".");
  const dollars = Number(d);
  const cents = c ? Number(c.padEnd(2, "0").slice(0, 2)) : 0;
  const dw = `${numberToWords(dollars)} dollar${dollars === 1 ? "" : "s"}`;
  return cents ? `${dw} and ${numberToWords(cents)} cent${cents === 1 ? "" : "s"}` : dw;
}

/** Turn display text into text written for the ear. Idempotent. */
export function toSpokenText(input: string): string {
  let s = input;
  // visual-only symbols that TTS would read or stumble on
  s = s.replace(/[•·→←↔*_#|]/g, " ").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  for (const [re, rep] of RESPELLINGS) s = s.replace(re, rep);
  // ISO dates
  s = s.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (iso) => dateSpoken(iso));
  // money
  s = s.replace(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g, (_m, a) => money(a));
  // US phone numbers: (415) 555-0142 / 415-555-0142 / +1 415 555 0142
  s = s.replace(/(?:\+?1[\s.-]*)?\(?(\d{3})\)?[\s.-]*(\d{3})[\s.-]*(\d{4})\b/g, (_m, a, b, c) =>
    `${digitsSpoken(a, "oh")}, ${digitsSpoken(b, "oh")}, ${digitsSpoken(c, "oh")}`,
  );
  // "six digit" / "six-digit" stay as words; standalone codes / member numbers (4-8 digits, not years) digit by digit
  s = s.replace(/\b(\d{4,8})\b/g, (d) => {
    const n = Number(d);
    if (d.length === 4 && n >= 1900 && n <= 2099) return yearWords(n);
    return digitsSpoken(d, "zero");
  });
  // small standalone numbers
  s = s.replace(/\b(\d{1,3})\b/g, (d) => numberToWords(Number(d)));
  s = s.replace(/\s+/g, " ").replace(/\s+([,.?!])/g, "$1").trim();
  // a statement must end with terminal punctuation or the voice lifts the last word
  if (s && !/[.?!]$/.test(s)) s += ".";
  return s;
}

/** Lines with numbers, codes or required wording are read a little slower (skill Area 5). */
export function pacingFor(displayText: string, kind: "prompt" | "compliance" | "reassure" = "prompt"): number {
  const hasNumbers = /\d|code|digits|date of birth|member number/i.test(displayText);
  if (kind === "compliance") return 0.92;
  if (kind === "reassure") return 0.94;
  return hasNumbers ? 0.95 : 1.0;
}
