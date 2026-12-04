/* Verification engine — scoring a spoken answer against the member dossier. */

export type QuestionKind = "confirm" | "name" | "dob" | "last4" | "otp" | "text";

export interface VerificationResult {
  pass: boolean;
  score: number; // 0..1 confidence
  detail: string;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9,
  sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
  // Spanish (code-mixing callers)
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
  septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // "sí" -> "si", "José" -> "Jose"
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function digits(s: string): string {
  return (s.match(/\d/g) || []).join("");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

export function similarity(a: string, b: string): number {
  const na = normalize(a);
  const nb = normalize(b);
  const max = Math.max(na.length, nb.length);
  if (max === 0) return 1;
  return 1 - levenshtein(na, nb) / max;
}

/** Token-order-insensitive similarity, so "Okonkwo Adaeze" ≈ "Adaeze Okonkwo". */
export function tokenSimilarity(a: string, b: string): number {
  const ta = normalize(a).split(" ").filter(Boolean).sort();
  const tb = normalize(b).split(" ").filter(Boolean).sort();
  if (!ta.length || !tb.length) return 0;
  const setB = new Set(tb);
  const overlap = ta.filter((t) => setB.has(t)).length;
  const union = new Set([...ta, ...tb]).size;
  return overlap / union;
}

/** Parse a spoken or typed date into YYYY-MM-DD. Returns null when unparseable. */

/* Dates said fully in words: "the second of July, nineteen eighty-four", "twenty-first of March two thousand". */
const ORD_UNITS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9 };
const ORDINALS: Record<string, number> = {
  ...ORD_UNITS,
  tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16,
  seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30,
  ...Object.fromEntries(Object.entries(ORD_UNITS).map(([w, n]) => [`twenty ${w}`, 20 + n])),
  "thirty first": 31,
};
const SPOKEN_ORDINAL = /\b(twenty[\s-](?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|thirty[\s-]first|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\b/g;
const SMALL: Record<string, number> = {
  oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const W = "(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|oh[\\s-](?:one|two|three|four|five|six|seven|eight|nine)";
// "nineteen eighty-four" | "two thousand (and) five" | "two thousand nineteen"
const SPOKEN_YEAR = new RegExp(`\\b(nineteen|twenty)[\\s-]+(${W})\\b|\\b(two thousand(?:[\\s-]+(?:and[\\s-]+)?(?:${W}|one|two|three|four|five|six|seven|eight|nine))?)\\b`, "g");
function wordsToNumber(w: string): number {
  return w.split(/[\s-]+/).reduce((n, part) => n + (SMALL[part] ?? 0), 0);
}
function yearFromWords(century?: string, rest?: string, thousand?: string): number {
  if (thousand) return 2000 + wordsToNumber(thousand.replace(/^two thousand/, "").replace(/\band\b/, ""));
  return (century === "nineteen" ? 1900 : 2000) + wordsToNumber(rest ?? "");
}

export function parseDate(input: string): string | null {
  const s = input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(de|del)\b/g, " ") // "14 de marzo de 1987"
    .replace(/(\d)(st|nd|rd|th)\b/g, "$1") // "14th" -> "14"
    .replace(SPOKEN_YEAR, (_m, a: string, b: string, c?: string) => String(yearFromWords(a, b, c))) // "nineteen eighty-four" -> "1984"
    .replace(SPOKEN_ORDINAL, (w: string) => String(ORDINALS[w.replace(/[\s-]+/g, " ")])) // "second" -> "2"
    .replace(/\b(the|of|on)\b/g, " ") // "the 14th of March" -> "14 March"
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return null;

  // ISO-ish: 1987-03-14 / 1987/03/14
  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);

  // 14 March 1987 / 14-mar-1987
  m = s.match(/(\d{1,2})\s*[-/. ]\s*([a-z]{3,})\s*[-/. ,]+\s*(\d{4})/);
  if (m && MONTHS[m[2]]) return iso(+m[3], MONTHS[m[2]], +m[1]);

  // March 14, 1987 / march 14 1987
  m = s.match(/([a-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS[m[1]]) return iso(+m[3], MONTHS[m[1]], +m[2]);

  // 14/03/1987 (day first) or 03/14/1987 (month first)
  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    let a = +m[1];
    let b = +m[2];
    let y = +m[3];
    if (y < 100) y += y > 50 ? 1900 : 2000;
    if (a > 12) return iso(y, b, a);
    return iso(y, a, b);
  }

  // spoken words: "the fourteenth of march, nineteen eighty-seven" is out of scope,
  // but "march fourteenth 1987" style with ordinal words:
  const words = s.replace(/(\d)(st|nd|rd|th)/g, "$1").split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    if (MONTHS[words[i]]) {
      const month = MONTHS[words[i]];
      const day = parseInt(words[i + 1] ?? "", 10);
      const year = parseInt(words[i + 2] ?? "", 10);
      if (day >= 1 && day <= 31 && year > 1899 && year < 2100) return iso(year, month, day);
      const y2 = parseInt(words[i - 1] ?? "", 10);
      if (day >= 1 && day <= 31 && y2 > 1899 && y2 < 2100) return iso(y2, month, day);
    }
  }
  return null;
}

function iso(y: number, mo: number, d: number): string | null {
  if (!y || !mo || !d || mo > 12 || d > 31) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${y}-${p(mo)}-${p(d)}`;
}

const AFFIRMATIVE = ["yes", "yeah", "yep", "correct", "that's right", "right", "affirmative", "aye", "yup", "true", "i am", "that is correct"];
const NEGATIVE = ["no", "nope", "nah", "negative", "not", "wrong", "neither", "never"];
// Code-mixed yes/no (Urdu/Hindi-English, Spanish), matched as whole words.
// "ha ji" / "haji": how English-pinned Whisper often spells "haan ji" (measured on real audio).
const AFFIRMATIVE_WORDS = ["haan", "han", "haanji", "haan ji", "han ji", "ha ji", "haji", "ji", "jee", "ji haan", "bilkul", "theek hai", "si", "claro", "asi es", "correcto"];
const NEGATIVE_WORDS = ["nahi", "nahin", "nai", "ji nahi", "ji nahin", "bilkul nahi", "no senor", "para nada"];
const startsWithWord = (low: string, w: string) => low === w || low.startsWith(`${w} `);

export function evaluate(
  kind: QuestionKind,
  utterance: string,
  expected: string,
): VerificationResult {
  const raw = utterance.trim();
  const low = normalize(raw);

  if (!raw) return { pass: false, score: 0, detail: "no audio captured" };

  switch (kind) {
    case "confirm": {
      const no =
        NEGATIVE.some((a) => low === a || low.startsWith(a)) || NEGATIVE_WORDS.some((w) => startsWithWord(low, w));
      const yes =
        AFFIRMATIVE.some((a) => low === a || low.startsWith(a)) || AFFIRMATIVE_WORDS.some((w) => startsWithWord(low, w));
      const wantYes = normalize(expected) !== "no";
      const pass = wantYes ? yes && !no : no;
      return {
        pass,
        score: pass ? 1 : 0.5,
        detail: pass ? "affirmation matched" : `expected ${wantYes ? "yes" : "no"}, heard “${raw}”`,
      };
    }

    case "name": {
      const score = Math.max(similarity(raw, expected), tokenSimilarity(raw, expected));
      return {
        pass: score >= 0.82,
        score,
        detail: `name similarity ${(score * 100).toFixed(0)}% (threshold 82%)`,
      };
    }

    case "dob": {
      const parsed = parseDate(raw);
      if (!parsed) {
        return { pass: false, score: 0.2, detail: `could not resolve a date from “${raw}”` };
      }
      const pass = parsed === expected;
      const score = pass ? 1 : 0.4;
      return {
        pass,
        score,
        detail: pass ? `matched ${parsed}` : `resolved ${parsed}, dossier holds ${expected}`,
      };
    }

    case "last4": {
      const d = digits(raw);
      if (d.length < 4) {
        // allow fully spelled out digits: "four four seven one"
        const spelled = raw.match(/four|one|two|three|five|six|seven|eight|nine|zero/gi);
        if (spelled && spelled.length >= 4) {
          const map: Record<string, string> = {
            zero: "0", one: "1", two: "2", three: "3", four: "4",
            five: "5", six: "6", seven: "7", eight: "8", nine: "9",
          };
          const spelledDigits = spelled.slice(0, 4).map((w) => map[w.toLowerCase()]).join("");
          return compareLast4(spelledDigits, expected, "spelled digits");
        }
        return { pass: false, score: 0.2, detail: `heard “${raw}” — fewer than 4 digits` };
      }
      const tail = d.slice(-4);
      return compareLast4(tail, expected, "dtmf/digits");
    }

    case "otp": {
      const d = digits(raw);
      if (d.length !== 6) {
        return { pass: false, score: 0.3, detail: `expected 6 digits, heard ${d.length || "none"}` };
      }
      const pass = d === expected;
      return {
        pass,
        score: pass ? 1 : 0.3,
        detail: pass ? "one-time code accepted" : "one-time code rejected",
      };
    }

    default: {
      const score = similarity(raw, expected);
      const pass = score >= 0.7;
      return { pass, score, detail: `response similarity ${(score * 100).toFixed(0)}%` };
    }
  }
}

function compareLast4(heard: string, expected: string, channel: string): VerificationResult {
  const pass = heard === expected;
  return {
    pass,
    score: pass ? 1 : 0.35,
    detail: pass ? `last four matched via ${channel}` : `heard ${heard}, dossier holds ${expected}`,
  };
}
