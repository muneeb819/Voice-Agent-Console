/* Voice & script evaluation (voice-agent-persona-clone-eval, Area 3).
 *
 * There is no automatic "naturalness score", so this automates what CAN be checked from text
 * and timing, and leaves listening to people:
 *   - script lint: robotic / monotone / repetitive-intonation risks, one question per turn,
 *     terminal punctuation, sentence length, fillers, visual symbols read aloud,
 *     retry lines that just repeat the first ask, AI disclosure in the opening
 *   - LEAK CHECK: no member data (name, DOB in any spoken form, last-4, member number, phone)
 *     may appear in any line the agent speaks — that would hand callers the answer
 *   - pronunciation test list (7 items) rendered through the real TTS, with latency
 *   - go-live gate summary
 */
import { LINES, PERSONA } from "@/lib/persona";
import { synthesize } from "@/lib/speech";
import { dateSpoken, digitsSpoken, toSpokenText } from "@/lib/voice/spoken";

export type Severity = "critical" | "fix" | "note";
export interface Finding {
  line: string;
  severity: Severity;
  check: string;
  detail: string;
}

export interface ScriptLine {
  id: string;
  text: string;
  kind: "opening" | "question" | "retry" | "transfer" | "hangup" | "intent";
}

interface MemberLike {
  name: string;
  dob: string;
  last4: string;
  memberNo: string;
  phone: string;
}

const FILLERS = /\b(um+|uh+|erm|hmm+|like,)\b/gi;
/** Words callers shouldn't have to decode on a phone. */
const JARGON = /\b(authenticate|authentication|disposition|ANI|DNIS|KBA|ACD|escalat(e|ion)|queue|ticket|per our records|account holder of record|initiate|utili[sz]e)\b/gi;
/** The agent must never ASK for these. */
const SENSITIVE_ASK = /\b(pin|password|passcode|full card number|card number|social security|ssn|cvv|security code on the back)\b/i;
const TURN_BUDGET: Record<string, number> = { opening: 45, question: 30, retry: 32, transfer: 30, hangup: 45, intent: 40 };
const HEDGES = /\b(maybe|sort of|kind of|i think|probably|hopefully)\b/gi;
const VISUAL = /[·→←*#|•_]/;

const sentences = (t: string) => t.split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean);
const words = (t: string) => t.split(/\s+/).filter(Boolean);

export function lintScript(lines: ScriptLine[], members: MemberLike[]): Finding[] {
  const out: Finding[] = [];
  const add = (line: string, severity: Severity, check: string, detail: string) => out.push({ line, severity, check, detail });

  // ---- leak check (critical) ----
  const secrets: Array<{ label: string; needle: string }> = [];
  for (const m of members) {
    const [first, ...rest] = m.name.split(/\s+/);
    secrets.push({ label: `${m.name}: name`, needle: m.name.toLowerCase() });
    if (rest.length) secrets.push({ label: `${m.name}: surname`, needle: rest[rest.length - 1].toLowerCase() });
    if (first.length > 3) secrets.push({ label: `${m.name}: first name`, needle: first.toLowerCase() });
    secrets.push({ label: `${m.name}: DOB`, needle: m.dob });
    secrets.push({ label: `${m.name}: DOB spoken`, needle: dateSpoken(m.dob).toLowerCase() });
    const [y, mo, d] = m.dob.split("-").map(Number);
    const month = dateSpoken(m.dob).split(" ")[0].toLowerCase();
    secrets.push({ label: `${m.name}: DOB day+month`, needle: `${month} ${d}` });
    secrets.push({ label: `${m.name}: DOB spoken day-first`, needle: `${dateSpoken(m.dob).split(" ")[1].replace(",", "")} of ${month}` });
    void y; void mo;
    secrets.push({ label: `${m.name}: last-4`, needle: m.last4 });
    secrets.push({ label: `${m.name}: last-4 spoken`, needle: digitsSpoken(m.last4) });
    secrets.push({ label: `${m.name}: member number`, needle: m.memberNo });
    secrets.push({ label: `${m.name}: phone`, needle: (m.phone.match(/\d/g) ?? []).join("").slice(-7) });
  }
  for (const l of lines) {
    const hay = `${l.text} ${toSpokenText(l.text)}`.toLowerCase();
    const digitsOnly = (l.text.match(/\d/g) ?? []).join("");
    for (const s of secrets) {
      const hit = /^\d+$/.test(s.needle) ? s.needle.length >= 4 && digitsOnly.includes(s.needle) : hay.includes(s.needle);
      if (hit) add(l.id, "critical", "member-data leak", `speaks ${s.label} — a caller would hear the answer`);
    }
  }

  // ---- per-line craft checks ----
  for (const l of lines) {
    const t = l.text.trim();
    const n = words(t).length;
    const budget = TURN_BUDGET[l.kind] ?? 35;
    if (n > budget) add(l.id, "fix", "turn length", `${n} words in one turn (budget ${budget}): split it or cut it`);
    const jargon = t.match(JARGON) ?? [];
    if (jargon.length) add(l.id, "fix", "jargon", `"${[...new Set(jargon)].join(", ")}" — say it in plain words`);
    if (SENSITIVE_ASK.test(t) && /\?|\b(say|tell|read|give|enter|share)\b/i.test(t) && !/\b(don't|never|do not)\b/i.test(t)) {
      add(l.id, "critical", "sensitive ask", "the agent must never ask for a PIN, password, full card number or SSN");
    }
    if (!/[.?!]$/.test(t)) add(l.id, "fix", "terminal punctuation", "no full stop / question mark at the end: the last word will rise");
    const q = (t.match(/\?/g) ?? []).length;
    if (q > 1) add(l.id, "fix", "one question per turn", `${q} questions in one turn`);
    for (const s of sentences(t)) {
      const n = words(s).length;
      if (n > 26) add(l.id, "fix", "sentence length", `${n}-word sentence: hard to follow on a phone ("${s.slice(0, 50)}…")`);
    }
    const ex = (t.match(/!/g) ?? []).length;
    if (ex > 1) add(l.id, "fix", "excitement", `${ex} exclamation marks`);
    const fillers = t.match(FILLERS) ?? [];
    if (fillers.length) add(l.id, "fix", "fillers", `"${fillers.join(", ")}" in scripted wording`);
    if (VISUAL.test(t)) add(l.id, "fix", "visual symbols", "contains symbols that are read aloud or skipped unpredictably");
    const hedges = t.match(HEDGES) ?? [];
    if (hedges.length && (l.kind === "hangup" || l.kind === "transfer")) add(l.id, "note", "hedging", `"${hedges.join(", ")}" weakens a confident line`);
    if (/\b(?:I|We) (?:am|are) unable\b|\bplease be advised\b|\bvalued member\b/i.test(t)) add(l.id, "note", "persona vocabulary", "phrase on the persona's never-say list");
    if (!/\b(I'm|I'll|you're|it's|that's|don't|can't|we'll|I've|isn't|didn't|let's|it'll|they'll)\b/i.test(t) && words(t).length > 8) {
      add(l.id, "note", "contractions", "no contractions: tends to sound stiff");
    }
  }

  // ---- cross-line checks: robotic / repetitive ----
  const openers = new Map<string, string[]>();
  for (const l of lines.filter((x) => x.kind === "question" || x.kind === "retry")) {
    const w = words(l.text)[0]?.toLowerCase().replace(/[^a-z']/g, "") ?? "";
    openers.set(w, [...(openers.get(w) ?? []), l.id]);
  }
  for (const [w, ids] of openers) {
    if (ids.length >= 3) add(ids.join(", "), "fix", "repetitive openings", `${ids.length} turns start with "${w}" — sounds scripted`);
  }
  const byQ = new Map<string, { prompt?: string; retry?: string }>();
  for (const l of lines) {
    const key = l.id.replace(/\.(prompt|retry)$/, "");
    if (l.kind === "question") byQ.set(key, { ...byQ.get(key), prompt: l.text });
    if (l.kind === "retry") byQ.set(key, { ...byQ.get(key), retry: l.text });
  }
  for (const [key, v] of byQ) {
    if (v.prompt && v.retry && v.prompt.trim().toLowerCase() === v.retry.trim().toLowerCase()) {
      add(`${key}.retry`, "fix", "repeat line", "retry is identical to the first ask; re-ask in different words");
    }
  }
  const opening = lines.find((l) => l.kind === "opening");
  if (opening && !/\b(automated|assistant|virtual|ai)\b/i.test(opening.text)) {
    add(opening.id, "critical", "AI disclosure", "the opening does not say the caller is talking to an automated assistant");
  }
  if (opening && !/\b(person|someone|human|representative)\b/i.test(opening.text)) {
    add(opening.id, "note", "caller control", "the opening does not say how to reach a person");
  }
  return out;
}

export function scriptLines(
  flow: { openingPrompt: string; transferIntro: string; hangupPrompt: string },
  questions: Array<{ kind: string; label: string; prompt: string; retryPrompt: string; sortOrder: number }>,
): ScriptLine[] {
  const out: ScriptLine[] = [
    { id: "opening", text: flow.openingPrompt, kind: "opening" },
    ...questions.flatMap((q) => [
      { id: `q${q.sortOrder}-${q.kind}.prompt`, text: q.prompt, kind: "question" as const },
      { id: `q${q.sortOrder}-${q.kind}.retry`, text: q.retryPrompt, kind: "retry" as const },
    ]),
    { id: "transfer", text: flow.transferIntro, kind: "transfer" },
    { id: "hangup", text: flow.hangupPrompt, kind: "hangup" },
  ];
  for (const [k, v] of Object.entries(LINES)) out.push({ id: `intent.${k}`, text: v, kind: "intent" });
  return out;
}

/** The 7-item pronunciation list from the skill: name, company, product, phone, money, date, acronym. */
export function pronunciationItems(lineNumber: string, product: string) {
  return [
    { item: "agent name", text: `I'm ${PERSONA.name}.` },
    { item: "company name", text: "Thanks for calling Meridian Credit Union." },
    { item: "product name", text: `Your ${product.toLowerCase()} account.` },
    { item: "phone number", text: `You can call us on ${lineNumber.split("·")[0].trim()}.` },
    { item: "dollar amount", text: "The fee is $12.50." },
    { item: "date", text: "Your appointment is on 2026-12-03." },
    { item: "acronym", text: "Please bring a photo ID to the branch." },
  ];
}

export async function renderPronunciation(items: Array<{ item: string; text: string }>) {
  const out = [];
  for (const it of items) {
    const r = await synthesize(it.text);
    out.push({
      item: it.item,
      display: it.text,
      spoken: toSpokenText(it.text),
      provider: r.provider,
      latencyMs: r.latencyMs,
      bytes: r.audio ? Math.round((r.audio.length * 3) / 4) : 0,
      mime: r.mime ?? null,
      audio: r.audio ?? null,
      detail: r.detail,
    });
  }
  return out;
}

export function gate(findings: Finding[], pron: Array<{ provider: string; latencyMs: number }>) {
  const critical = findings.filter((f) => f.severity === "critical").length;
  const fixes = findings.filter((f) => f.severity === "fix").length;
  const ttsOk = pron.every((p) => p.provider === "custom");
  const latencies = pron.map((p) => p.latencyMs).sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length / 2)] ?? 0;
  const max = latencies[latencies.length - 1] ?? 0;
  return {
    pass: critical === 0 && fixes === 0 && ttsOk,
    critical,
    fixes,
    ttsOk,
    ttsLatencyMs: { p50, max },
    stillManual: [
      "Listen to the 7 pronunciation clips on a phone handset, not headphones",
      "10 real test calls: calm, hesitant, angry, chatty caller and a noisy line; score each area 1-5 (3 = acceptable)",
      "Robotic / monotone / artifact checks by ear, with timestamps",
      "Latency feels immediate in all 10 calls",
    ],
  };
}
