/* The LLM as an optional brain for a playbook, behind guardrails.
 *
 *  fallback  The caller asked something the playbook's data doesn't cover. The model may answer in
 *            one or two spoken sentences from the facts and knowledge it is given, or say it doesn't
 *            know (then the deterministic engine re-asks / hands off as usual).
 *  drive     The model leads: it reads your instructions, what has been collected, what is still
 *            needed and the conversation so far, and returns {say, slots, action}. The engine still
 *            handles emergencies, "stop calling", "a person please", "are you a robot", read-backs,
 *            redaction and the transcript; the model never sees card numbers.
 *
 * Every reply passes the same checks before it is spoken (spoken(), guard()):
 *  - plain speech only (no markdown, lists, emoji), at most ~2 sentences / 45 words
 *  - never claims to be a person
 *  - no figures that are not in the playbook, the customer record or what the caller said
 *    (a model inventing a price, a balance or a date is the worst failure on a phone call)
 *  - never asks for card numbers, PINs, passwords or SSNs
 * A reply that fails a check, a timeout, or invalid JSON falls back to the deterministic engine, so a
 * provider outage degrades the call to "no LLM", never to silence.
 */
import type { Match } from "@/lib/playbook/match";
import type { Customer } from "@/lib/playbook/engine";
import type { Playbook, SessionState } from "@/lib/playbook/types";
import { numberToWords } from "@/lib/voice/spoken";
import { chat, getProfile, LlmError, parseJsonObject, type ChatMessage } from "./provider";

export interface BrainReply {
  say: string;
  action: "continue" | "handoff" | "end";
  slots: Record<string, string>;
  outcome?: string;
  to?: string;
  meta: { provider: string; model: string; latencyMs: number };
}

export interface BrainFailure {
  error: string;
}

/* ---------------------------------------------------------------- context */

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function factsBlock(pb: Playbook, customer: Customer): string {
  const facts = Object.entries(pb.facts ?? {}).map(([k, v]) => `- ${k}: ${v}`);
  const cust = Object.entries(customer)
    .filter(([k, v]) => !k.startsWith("__") && v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `- ${k}: ${v}`);
  return [facts.length ? `Facts:\n${facts.join("\n")}` : "", cust.length ? `Customer record:\n${cust.join("\n")}` : ""].filter(Boolean).join("\n\n");
}

function knowledgeBlock(pb: Playbook, ranked: Match[], k: number, minScore: number): string {
  // Only entries related to what was said: unrelated answers mislead small models into reciting them.
  const chosen = ranked
    .filter((m) => m.kind === "faq" && m.score >= minScore)
    .slice(0, k)
    .map((m) => pb.faq!.find((f) => f.id === m.id))
    .filter((f): f is NonNullable<typeof f> => !!f);
  if (!chosen.length) return "";
  return `Approved answers that may be related:\n${chosen.map((f) => `- Q: ${f.q[0]} A: ${f.a}`).join("\n")}`;
}

function rulesBlock(pb: Playbook): string {
  const lang = pb.persona.language && !pb.persona.language.startsWith("en") ? `Speak only in the language with code "${pb.persona.language}".` : "Speak English.";
  return [
    "Rules (always):",
    "- This is a live phone call. Reply with what you would SAY: one or two short sentences, under 40 words. No lists, markdown, emoji or stage directions.",
    "- You are an automated assistant. Never claim or imply you are a human.",
    "- Use only the facts, customer record and approved answers given. Never invent prices, amounts, dates, policies or promises. If you don't know, say a team member can help.",
    "- Never ask for card numbers, PINs, passwords or social security numbers.",
    "- One question at a time. If the caller says no or isn't interested, accept it politely.",
    `- ${lang}`,
  ].join("\n");
}

function historyBlock(st: SessionState): ChatMessage[] {
  return (st.history ?? []).slice(-10).map((h) => ({ role: h.role === "agent" ? "assistant" : "user", content: h.text }));
}

/* ---------------------------------------------------------------- guardrails */

/** Speakable text: strip markdown, lists, emoji, quotes; cap length at a sentence boundary. */
export function spoken(text: string): string {
  let t = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_#>`~]+/g, "")
    .replace(/^\s*[-•\d]+[.)]?\s+/gm, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")
    .replace(/^["'\s]+|["'\s]+$/g, "")
    .trim();
  const words = t.split(" ");
  if (words.length > 45) {
    t = words.slice(0, 45).join(" ");
    const cut = Math.max(t.lastIndexOf(". "), t.lastIndexOf("? "), t.lastIndexOf("! "));
    t = cut > 20 ? t.slice(0, cut + 1) : `${t}.`;
  }
  return t;
}

const HUMAN_CLAIM = /\b(i'?m|i am)\s+(a\s+)?(real\s+)?(human|person|not (a |an )?(bot|robot|ai|machine|automated))\b|\bsoy (una )?persona real\b/i;
const SENSITIVE_ASK = /\b(card number|credit card|debit card|cvv|security code|pin\b|password|social security|ssn)\b/i;

/** Every number in the reply must appear in the playbook, the customer record, the collected answers
 *  or the caller's own words. Small counting words in prose ("one moment") are fine. */
function unknownNumbers(say: string, pb: Playbook, customer: Customer, st: SessionState, said: string): string[] {
  const haystack = [JSON.stringify(pb.facts ?? {}), JSON.stringify(customer), JSON.stringify(st.slots), JSON.stringify(pb.faq ?? []), said, (st.history ?? []).map((h) => h.text).join(" ")]
    .join(" ")
    .replace(/,(\d{3})/g, "$1");
  const words = haystack.toLowerCase().replace(/-/g, " ");
  const nums = say.replace(/,(\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? [];
  return nums.filter((n) => {
    if (new RegExp(`(^|[^\\d])${n.replace(".", "\\.")}([^\\d]|$)`).test(haystack)) return false;
    // said in words by the caller or written in words in the data: "three hundred" = 300
    const whole = Number(n);
    return !(Number.isInteger(whole) && whole < 1e7 && words.includes(numberToWords(whole).replace(/-/g, " ")));
  });
}

export function guard(say: string, pb: Playbook, customer: Customer, st: SessionState, said: string): string | null {
  if (!say || say.length < 2) return "empty reply";
  if (HUMAN_CLAIM.test(say)) return "claimed to be human";
  if (SENSITIVE_ASK.test(say) && !/\b(never|don'?t|do not|won'?t|no need)\b/i.test(say)) return "asked for sensitive data";
  const bad = unknownNumbers(say, pb, customer, st, said);
  if (bad.length) return `figures not in the playbook: ${bad.join(", ")}`;
  return null;
}

/* ---------------------------------------------------------------- fallback mode */

export async function answerSideQuestion(pb: Playbook, st: SessionState, said: string, customer: Customer, ranked: Match[], currentQuestion: string | undefined): Promise<BrainReply | BrainFailure> {
  const cfg = pb.llm;
  const profile = getProfile(cfg?.profile);
  if (!cfg || cfg.mode === "off" || !profile) return { error: "llm off" };
  const system = [
    `You are ${pb.persona.agent}, ${pb.persona.role ?? "an automated assistant"} for ${pb.persona.company}, on a phone call.`,
    cfg.instructions ?? "",
    rulesBlock(pb),
    factsBlock(pb, customer),
    knowledgeBlock(pb, ranked, 3, 0.4),
    currentQuestion ? `After your answer the call will continue with: "${currentQuestion}" (do not ask it yourself).` : "",
    [
      "Task: the caller asked something. If the facts or approved answers above answer it, answer in one short spoken sentence.",
      "If they do not, you do not know: do not guess and do not answer with something unrelated.",
      'Return JSON only: {"say": "<answer>"} or {"say": null}',
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
  try {
    const r = await chat(profile, [{ role: "system", content: system }, ...historyBlock(st), { role: "user", content: said }], {
      json: true,
      maxTokens: 120,
      temperature: cfg.temperature ?? 0.2,
      model: cfg.model,
    });
    const j = parseJsonObject(r.text);
    if (!j) return { error: "reply was not JSON" };
    if (j.say === null || j.say === undefined || j.say === "") return { error: "model does not know" };
    const say = spoken(String(j.say));
    const why = guard(say, pb, customer, st, said);
    if (why) return { error: `blocked: ${why}` };
    return { say, action: "continue", slots: {}, meta: { provider: r.provider, model: r.model, latencyMs: r.latencyMs } };
  } catch (e) {
    return { error: e instanceof LlmError ? e.message : String(e) };
  }
}

/* ---------------------------------------------------------------- drive mode */

export async function driveTurn(pb: Playbook, st: SessionState, said: string, customer: Customer, ranked: Match[]): Promise<BrainReply | BrainFailure> {
  const cfg = pb.llm;
  const profile = getProfile(cfg?.profile);
  if (!cfg || cfg.mode !== "drive" || !profile) return { error: "llm not driving" };
  const asks = pb.steps.filter((s) => s.type === "ask");
  const current = pb.steps.find((s) => s.id === st.step && s.type === "ask");
  const later = asks.filter((s) => s.id !== current?.id && st.slots[s.id] === undefined).slice(0, 4);
  const got = asks.filter((s) => st.slots[s.id] !== undefined).map((s) => `- ${s.id}: ${st.slots[s.id]}`);
  const handoffs = pb.steps.filter((s) => s.type === "handoff").map((s) => `${s.to ?? "agent"} (${s.outcome ?? "XFER"})`);
  const ends = pb.steps.filter((s) => s.type === "end").map((s) => s.outcome ?? "DONE");
  const describe = (s: (typeof asks)[number]) => `${s.id} (${s.slot}${s.options ? `: ${s.options.map((o) => o.value).join(" | ")}` : ""})`;
  const system = [
    `You are ${pb.persona.agent}, ${pb.persona.role ?? "an automated assistant"} for ${pb.persona.company}, on a live phone call.`,
    cfg.instructions ? `Your instructions:\n${cfg.instructions}` : "",
    rulesBlock(pb),
    factsBlock(pb, customer),
    knowledgeBlock(pb, ranked, 4, 0.3),
    got.length ? `Already collected:\n${got.join("\n")}` : "",
    current ? `Right now you need: ${describe(current)}. The question you asked: "${clip(st.lastAsk ?? current.ask ?? "", 160)}"` : "",
    later.length ? `Later you will need: ${later.map(describe).join(", ")}` : "",
    handoffs.length ? `Teams you can hand the call to: ${handoffs.join(", ")}` : "",
    `Outcomes when ending: ${[...new Set(ends)].join(", ") || "DONE"}`,
    [
      "Task: reply to the caller's last message. If it answers what you need, even indirectly, put the answer in slots (the system will confirm it).",
      'Indirect answers count: offering a smaller amount means "no" to paying in full; "that\'s me" means "yes".',
      "Otherwise answer briefly and steer back to what you need. Hand off if they need a person or something you can't do; end only if they clearly want to stop.",
      'Return JSON only: {"say": "...", "slots": {"<id>": "<value>"}, "action": "continue" | "handoff" | "end", "to": "<team>", "outcome": "<OUTCOME>"}',
      'Slot values: "yes"/"no", ISO dates YYYY-MM-DD, digits for numbers and amounts.',
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
  try {
    const r = await chat(profile, [{ role: "system", content: system }, ...historyBlock(st), { role: "user", content: said }], {
      json: true,
      maxTokens: 220,
      temperature: cfg.temperature ?? 0.3,
      model: cfg.model,
    });
    const j = parseJsonObject(r.text);
    if (!j || typeof j.say !== "string") return { error: "reply was not the expected JSON" };
    const say = spoken(j.say);
    const why = guard(say, pb, customer, st, said);
    if (why) return { error: `blocked: ${why}` };
    const action = j.action === "handoff" || j.action === "end" ? j.action : "continue";
    const slots: Record<string, string> = {};
    if (j.slots && typeof j.slots === "object") {
      for (const [k, v] of Object.entries(j.slots as Record<string, unknown>)) {
        if (asks.some((s) => s.id === k) && v !== null && v !== undefined && String(v).trim()) slots[k] = String(v).trim().slice(0, 200);
      }
    }
    const teams = new Set(pb.steps.filter((s) => s.type === "handoff").map((s) => s.to ?? "agent").concat("agent"));
    const to = action === "handoff" ? (typeof j.to === "string" && teams.has(j.to) ? j.to : "agent") : undefined;
    const outcome = typeof j.outcome === "string" && /^[A-Z0-9-]{2,30}$/.test(j.outcome) ? j.outcome : action === "end" ? "LLM-END" : action === "handoff" ? "XFER" : undefined;
    return { say, action, slots, to, outcome, meta: { provider: r.provider, model: r.model, latencyMs: r.latencyMs } };
  } catch (e) {
    return { error: e instanceof LlmError ? e.message : String(e) };
  }
}

export const isFailure = (r: BrainReply | BrainFailure): r is BrainFailure => "error" in r;
