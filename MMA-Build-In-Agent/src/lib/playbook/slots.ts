/* Turning what the caller SAID into a slot value, without a language model.
 *
 * Each parser returns { value, say } (say = how to read it back) or null when the answer does not
 * fit. Inputs come from speech-to-text, so they may be words ("two hundred and fifty"), figures
 * ("250"), code-mixed ("haan ji", "si"), or padded ("um, I think it's the 14th"). Parsers look for the
 * answer inside the sentence instead of demanding an exact form.
 */
import { digits as onlyDigits, normalize, parseDate } from "@/lib/verify";
import { dateSpoken, numberToWords, ordinal } from "@/lib/voice/spoken";
import type { ChoiceOption, Step } from "./types";

export interface Parsed {
  value: string;
  say: string;
}

/* ---------------------------------------------------------------- yes / no */

const YES = /^(yes|yeah|yep|yup|ya|sure|of course|correct|right|that'?s (right|correct|me|fine)|ok(ay)?|alright|absolutely|definitely|certainly|i do|i am|i can|i will|go ahead|sounds good|please do|haan|han|ha ji|haji|haan ji|han ji|ji haan|ji han|jee|ji|bilkul|theek hai|thik hai|sahi|s[ií]|claro|vale|de acuerdo|correcto|por supuesto|exacto)\b/;
const NO = /^(no|nope|nah|not really|not now|negative|i don'?t|i do not|i can'?t|i cannot|i won'?t|never|nahi|nahin|nai|ji nahi|ji nahin|bilkul nahi|na|no gracias|para nada|tampoco)\b/;

export function parseYesNo(text: string): Parsed | null {
  const low = normalize(text).replace(/^(um+|uh+|well|so|oh|hmm+|ah)\s+/, "");
  // "no, yes it is" style self-corrections: the last clear word wins
  const n = NO.test(low);
  const y = YES.test(low);
  if (y && !n) return { value: "yes", say: "yes" };
  if (n && !y) return { value: "no", say: "no" };
  return null;
}

/* ---------------------------------------------------------------- numbers */

const UNITS: Record<string, number> = {
  zero: 0, oh: 0, o: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, a: 1, an: 1,
  // Spanish
  cero: 0, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20,
  // Urdu / Hindi (romanized, common)
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
};
const SCALES: Record<string, number> = {
  hundred: 100, thousand: 1000, million: 1_000_000, cien: 100, ciento: 100, cientos: 100, mil: 1000,
  sau: 100, hazar: 1000, hazaar: 1000, lakh: 100_000, lac: 100_000,
};
const SPANISH_HUNDREDS: Record<string, number> = {
  doscientos: 200, trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600,
  setecientos: 700, ochocientos: 800, novecientos: 900,
};

/** "two hundred and fifty" -> 250; "1,250.50" -> 1250.5; "two fifty" -> 250; "3k" -> 3000. Null if none. */
export function parseNumber(text: string): number | null {
  const s = normalize(text.replace(/(\d),(\d{3})/g, "$1$2"));
  const fig = text.replace(/(\d),(\d{3})/g, "$1$2").match(/(\d+(?:\.\d+)?)\s*(k|thousand|hazar|hazaar|lakh|hundred|sau)?\b/i);
  if (fig) {
    let n = parseFloat(fig[1]);
    const unit = (fig[2] || "").toLowerCase();
    if (unit === "k" || unit === "thousand" || unit === "hazar" || unit === "hazaar") n *= 1000;
    else if (unit === "lakh") n *= 100_000;
    else if (unit === "hundred" || unit === "sau") n *= 100;
    return n;
  }
  const words = s.split(/[\s-]+/).filter((w) => w && w !== "and" && w !== "y");
  let total = 0;
  let cur = 0;
  let seen = false;
  const groups: number[] = []; // for "two fifty" (= 250) style
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w in UNITS && !(w === "a" || w === "an" || w === "o" || w === "do" || w === "na")) {
      cur += UNITS[w];
      seen = true;
      groups.push(UNITS[w]);
    } else if ((w === "a" || w === "an") && !seen && words[i + 1] in SCALES) {
      cur = 1; // "a hundred", "a thousand" (and only then: "a bit ... three hundred" is 300)
      seen = true;
    } else if (w in TENS) {
      cur += TENS[w];
      seen = true;
      groups.push(TENS[w]);
    } else if (w in SPANISH_HUNDREDS) {
      cur += SPANISH_HUNDREDS[w];
      seen = true;
    } else if (w in SCALES) {
      const sc = SCALES[w];
      if (sc === 100) cur = (cur || 1) * 100;
      else {
        total += (cur || 1) * sc;
        cur = 0;
      }
      seen = true;
      groups.length = 0;
    } else if (seen && w === "point") {
      break;
    } else if (seen) {
      break; // stop at the first non-number word after the number
    }
  }
  if (!seen) return null;
  // "two fifty" = 250, "nineteen ninety nine" = 1999: two small groups said as a pair
  if (total === 0 && groups.length === 2 && groups[0] < 20 && groups[1] >= 20 && groups[1] < 100) {
    return groups[0] * 100 + groups[1];
  }
  if (total === 0 && groups.length === 3 && groups[0] < 20 && groups[1] >= 20 && groups[2] < 10) {
    return groups[0] * 100 + groups[1] + groups[2];
  }
  return total + cur;
}

export function parseMoney(text: string, currency = "USD"): Parsed | null {
  const t = text.toLowerCase();
  // "two dollars and fifty cents" / "$2.50"
  const n = parseNumber(t);
  if (n === null || n < 0) return null;
  let amount = n;
  const cents = t.match(/\band\s+([a-z\s-]+|\d+)\s+cents?\b/);
  if (cents && !/\./.test(t)) {
    const c = parseNumber(cents[1]);
    if (c !== null && c < 100) amount = Math.floor(n) + c / 100;
  }
  return { value: amount.toFixed(2), say: moneySpoken(amount, currency) };
}

export function moneySpoken(amount: number, currency = "USD"): string {
  const unit: Record<string, [string, string, string]> = {
    USD: ["dollar", "dollars", "cents"],
    GBP: ["pound", "pounds", "pence"],
    EUR: ["euro", "euros", "cents"],
    PKR: ["rupee", "rupees", "paisa"],
    INR: ["rupee", "rupees", "paise"],
  };
  const [one, many, minor] = unit[currency] ?? unit.USD;
  const whole = Math.floor(amount + 1e-9);
  const c = Math.round((amount - whole) * 100);
  const main = `${numberToWords(whole)} ${whole === 1 ? one : many}`;
  return c ? `${main} and ${numberToWords(c)} ${minor}` : main;
}

/* ---------------------------------------------------------------- digits */

const DIGIT_WORDS: Record<string, string> = {
  zero: "0", oh: "0", o: "0", one: "1", two: "2", to: "2", too: "2", three: "3", four: "4", for: "4",
  five: "5", six: "6", seven: "7", eight: "8", nine: "9", double: "D", triple: "T",
  cero: "0", uno: "1", dos: "2", tres: "3", cuatro: "4", cinco: "5", seis: "6", siete: "7", ocho: "8", nueve: "9",
};

/** Digits spoken one by one ("four oh seven", "double five") or as figures. */
export function spokenDigits(text: string): string {
  const fig = onlyDigits(text);
  const words = normalize(text).split(/\s+/);
  let out = "";
  let mult = 1;
  for (const w of words) {
    if (/^\d+$/.test(w)) {
      out += w.repeat(1);
      mult = 1;
      continue;
    }
    const d = DIGIT_WORDS[w];
    if (d === "D") mult = 2;
    else if (d === "T") mult = 3;
    else if (d !== undefined) {
      out += d.repeat(mult);
      mult = 1;
    }
  }
  return out.length >= fig.length ? out : fig;
}

export function parseDigits(text: string, step: Pick<Step, "length" | "minLength" | "maxLength">): Parsed | null {
  const d = spokenDigits(text);
  const min = step.length ?? step.minLength ?? 1;
  const max = step.length ?? step.maxLength ?? 32;
  if (d.length < min || d.length > max) return null;
  return { value: d, say: d.split("").map((c) => (c === "0" ? "zero" : numberToWords(+c))).join(" ") };
}

/* ---------------------------------------------------------------- dates and times */

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY_ALIASES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6,
  domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6,
  itwar: 0, pir: 1, somwar: 1, mangal: 2, budh: 3, jumerat: 4, jumma: 5, juma: 5, hafta: 6, shanivar: 6,
};
const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Relative or absolute date. `now` is injectable for tests. */
export function parseDay(text: string, now = new Date()): string | null {
  const s = normalize(text);
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (/\b(today|hoy|aaj)\b/.test(s)) return isoDay(base);
  if (/\b(day after tomorrow|pasado manana|parson)\b/.test(s)) return isoDay(new Date(base.getTime() + 2 * 864e5));
  if (/\b(tomorrow|manana|kal)\b/.test(s)) return isoDay(new Date(base.getTime() + 864e5));
  const inN = s.match(/\bin (\w+) (day|days|week|weeks)\b/);
  if (inN) {
    const n = parseNumber(inN[1]) ?? (inN[1] === "a" ? 1 : null);
    if (n !== null) return isoDay(new Date(base.getTime() + n * (inN[2].startsWith("week") ? 7 : 1) * 864e5));
  }
  if (/\bnext week\b/.test(s)) return isoDay(new Date(base.getTime() + 7 * 864e5));
  for (const w of s.split(/\s+/)) {
    let idx = WEEKDAYS.indexOf(w);
    if (idx < 0 && w in WEEKDAY_ALIASES) idx = WEEKDAY_ALIASES[w];
    if (idx >= 0) {
      let delta = (idx - base.getDay() + 7) % 7;
      if (delta === 0) delta = 7; // "Monday" said on a Monday = next Monday
      if (/\bnext\b/.test(s) && delta < 7 && /\bnext (week )?\w*day\b/.test(s) && delta <= 2) delta += 7;
      return isoDay(new Date(base.getTime() + delta * 864e5));
    }
  }
  // "the 20th" (this month, or next month if already past)
  const dom = s.match(/^(?:the |on the |on )?(\d{1,2})(?:st|nd|rd|th)?$/) ?? text.toLowerCase().match(/\bthe (\d{1,2})(?:st|nd|rd|th)\b/);
  const full = parseDate(text);
  if (full) {
    // a date without a year comes back as null from parseDate; with a year it is absolute
    return full;
  }
  if (dom) {
    const d = +dom[1];
    if (d >= 1 && d <= 31) {
      let cand = new Date(base.getFullYear(), base.getMonth(), d);
      if (cand < base) cand = new Date(base.getFullYear(), base.getMonth() + 1, d);
      return isoDay(cand);
    }
  }
  // "March 20" / "20 March" without a year: the next such date
  const md = s.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})\b|\b(\d{1,2})\s+(january|february|march|april|may|june|july|august|september|october|november|december)\b/);
  if (md) {
    const month = [
      "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
    ].indexOf(md[1] ?? md[4]);
    const day = +(md[2] ?? md[3]);
    let cand = new Date(base.getFullYear(), month, day);
    if (cand < base) cand = new Date(base.getFullYear() + 1, month, day);
    return isoDay(cand);
  }
  return null;
}

export function parseDateSlot(text: string, now = new Date()): Parsed | null {
  const v = parseDay(text, now);
  return v ? { value: v, say: daySpoken(v, now) } : null;
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "today" / "tomorrow" / "this Friday" / "Friday, December eleventh" (+ year when not this year). */
export function daySpoken(iso: string, now = new Date()): string {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((date.getTime() - base.getTime()) / 864e5);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  const wd = WEEKDAYS[date.getDay()];
  const label = wd[0].toUpperCase() + wd.slice(1);
  if (diff > 1 && diff < 7) return `this ${label}`;
  const md = `${MONTH_NAMES[m - 1]} ${ordinal(d)}`;
  if (diff > 0 && diff < 300) return `${label}, ${md}`;
  return y === now.getFullYear() ? md : dateSpoken(iso);
}

/** "3", "3 pm", "half past two", "10:30", "noon", "in the morning" -> "HH:MM" or a part of day. */
export function parseTime(text: string): string | null {
  text = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ").replace(/\b(19|20)\d{2}\b/g, " "); // dates and years are not times
  const s = normalize(text.replace(/(\d)\s*:\s*(\d)/g, "$1:$2"));
  if (/\bnoon|midday|dopahar\b/.test(s)) return "12:00";
  const m = text.toLowerCase().match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?|o'?clock)?(?!\d|st|nd|rd|th)/);
  let h: number | null = null;
  let min = 0;
  let ampm = "";
  if (m) {
    h = +m[1];
    min = m[2] ? +m[2] : 0;
    ampm = (m[3] || "").replace(/\./g, "");
  } else {
    const wm = s.match(/\b(half past|quarter past|quarter to)?\s*([a-z]+)\s*(thirty|fifteen|forty five|o'?clock)?\s*(am|pm|in the morning|in the afternoon|in the evening)?\b/);
    const hours: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
    const words = s.split(/\s+/);
    const hw = words.findIndex((w) => w in hours);
    if (hw >= 0) {
      h = hours[words[hw]];
      const rest = words.slice(hw + 1, hw + 3).join(" ");
      if (/^thirty/.test(rest)) min = 30;
      else if (/^fifteen/.test(rest)) min = 15;
      else if (/^forty five/.test(rest)) min = 45;
      if (/\bhalf past\b/.test(s)) min = 30;
      if (/\bquarter past\b/.test(s)) min = 15;
      if (/\bquarter to\b/.test(s)) {
        h = h === 1 ? 12 : h - 1;
        min = 45;
      }
    }
    void wm;
  }
  if (/\b(pm|afternoon|evening|tonight|shaam)\b/.test(s)) ampm = "pm";
  if (/\b(am|morning|subah)\b/.test(s)) ampm = ampm || "am";
  if (h === null) {
    if (/\bmorning|subah|manana temprano\b/.test(s)) return "morning";
    if (/\bafternoon|tarde\b/.test(s)) return "afternoon";
    if (/\bevening|shaam\b/.test(s)) return "evening";
    return null;
  }
  if (h > 23 || min > 59) return null;
  if (ampm === "pm" && h < 12) h += 12;
  if (ampm === "am" && h === 12) h = 0;
  if (!ampm && h >= 1 && h <= 7) h += 12; // "at 3" for an appointment means 3 pm
  return `${pad(h)}:${pad(min)}`;
}

export function timeSpoken(hhmm: string): string {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return `in the ${hhmm}`;
  const [h, m] = hhmm.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = m === 0 ? "" : m < 10 ? ` oh ${numberToWords(m)}` : ` ${numberToWords(m)}`;
  return `${numberToWords(h12)}${mm} ${h < 12 ? "a.m." : "p.m."}`.replace("a.m.", "in the morning").replace(/p\.m\.$/, h >= 17 ? "in the evening" : "in the afternoon");
}

/** Day + time. With `availability`, snaps to the nearest open slot on that day (or says none). */
export function parseDateTime(text: string, step: Pick<Step, "availability">, now = new Date()): Parsed | null {
  const day = parseDay(text, now);
  const time = parseTime(text);
  if (!day && !time) return null;
  if (step.availability?.length) {
    const open = openSlots(step.availability, now);
    const sameDay = day ? open.filter((o) => o.day === day) : open;
    if (!sameDay.length) return null;
    const want = time && /^\d/.test(time) ? toMin(time) : time === "morning" ? 600 : time === "afternoon" ? 870 : time === "evening" ? 1080 : null;
    const best = want === null ? sameDay[0] : sameDay.reduce((a, b) => (Math.abs(toMin(b.time) - want) < Math.abs(toMin(a.time) - want) ? b : a));
    if (want !== null && Math.abs(toMin(best.time) - want) > 90 && day) return null;
    return { value: `${best.day}T${best.time}`, say: `${daySpoken(best.day, now)} at ${timeSpoken(best.time)}` };
  }
  if (!day) return null;
  const t = time ?? "";
  return { value: t && /^\d/.test(t) ? `${day}T${t}` : `${day}${t ? " " + t : ""}`, say: `${daySpoken(day, now)}${t ? (/^\d/.test(t) ? " at " : " ") + timeSpoken(t) : ""}` };
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** "Tuesday 10:00" / "2026-12-08 14:30" -> concrete day + time. */
export function resolveAvailability(a: string, now = new Date()): { day: string; time: string } | null {
  const iso = a.match(/(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (iso) return { day: iso[1], time: iso[2] };
  const day = parseDay(a, now);
  const time = parseTime(a);
  return day && time && /^\d/.test(time) ? { day, time } : null;
}

/** Open slots in time order, past ones (and ones in the next hour) dropped. */
export function openSlots(list: string[], now = new Date()): Array<{ day: string; time: string }> {
  const soon = now.getTime() + 60 * 60 * 1000;
  return (list.map((a) => resolveAvailability(a, now)).filter(Boolean) as Array<{ day: string; time: string }>)
    .filter((o) => new Date(`${o.day}T${o.time}:00`).getTime() > soon)
    .sort((a, b) => `${a.day}T${a.time}`.localeCompare(`${b.day}T${b.time}`));
}

export function availabilitySpoken(list: string[], now = new Date(), max = 3): string {
  const open = openSlots(list, now).slice(0, max);
  const items = open.map((o) => `${daySpoken(o.day, now)} at ${timeSpoken(o.time)}`);
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")}, or ${items[items.length - 1]}`;
}

/* ---------------------------------------------------------------- choice, name, free */

export function parseChoice(text: string, options: ChoiceOption[]): Parsed | null {
  const s = ` ${normalize(text)} `;
  let best: { o: ChoiceOption; len: number } | null = null;
  for (const o of options) {
    for (const cand of [o.value, o.say ?? "", ...(o.synonyms ?? [])]) {
      const c = normalize(cand);
      if (c && s.includes(` ${c} `) && (!best || c.length > best.len)) best = { o, len: c.length };
    }
  }
  // ordinal picks: "the first one", "the second", "option two", "number 3", "the last one".
  // A bare "one" never counts ("I'll take one", "the black one" are not "option one").
  if (!best) {
    const ORD: Record<string, number> = { first: 0, "1st": 0, second: 1, "2nd": 1, third: 2, "3rd": 2, fourth: 3, "4th": 3 };
    const NUM: Record<string, number> = { one: 0, "1": 0, two: 1, "2": 1, three: 2, "3": 2, four: 3, "4": 3 };
    const ord = s.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|last)\b/);
    const num = s.match(/\b(?:option|number|choice)\s+(one|two|three|four|[1-4])\b/);
    const i = ord ? (ord[1] === "last" ? options.length - 1 : ORD[ord[1]]) : num ? NUM[num[1]] : -1;
    if (i >= 0 && options[i]) best = { o: options[i], len: 1 };
  }
  return best ? { value: best.o.value, say: best.o.say ?? best.o.value } : null;
}

export function parseName(text: string): Parsed | null {
  const t = text
    .replace(/^(it'?s|this is|my name is|i'?m|i am|name'?s|me llamo|soy|mera naam|mera nam)\s+/i, "")
    .replace(/[.!?,]+$/g, "")
    .trim();
  if (!t || t.split(/\s+/).length > 5 || /\d/.test(t)) return null;
  const v = t.replace(/\b\w/g, (c) => c.toUpperCase());
  return { value: v, say: v };
}

export function parseFree(text: string): Parsed | null {
  const t = text.trim();
  return t.length >= 2 ? { value: t, say: t } : null;
}

/** Fill the step's slot from the utterance, or null. */
export function fillSlot(step: Step, text: string, opts: { currency?: string; now?: Date } = {}): Parsed | null {
  switch (step.slot) {
    case "yesno":
      return parseYesNo(text);
    case "date":
      return parseDateSlot(text, opts.now);
    case "datetime":
      return parseDateTime(text, step, opts.now);
    case "digits":
      return parseDigits(text, step);
    case "number": {
      const n = parseNumber(text);
      return n === null ? null : { value: String(n), say: numberToWords(Math.round(n)) };
    }
    case "money":
      return parseMoney(text, opts.currency);
    case "choice":
      return parseChoice(text, step.options ?? []);
    case "name":
      return parseName(text);
    case "free":
    default:
      return parseFree(text);
  }
}
