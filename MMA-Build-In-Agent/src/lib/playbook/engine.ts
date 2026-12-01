/* The playbook engine: runs ANY playbook (debt recovery, appointment booking, sales, surveys...)
 * on speech-to-text + text-to-speech + the playbook's own data. No language model.
 *
 * One caller turn, in order:
 *   1. Safety and call-control first, whatever the playbook says (not configurable):
 *      emergency/danger words -> stop business, point to help;  "stop calling" -> comply and end;
 *      "are you a robot?" -> honest answer;  "a person please" -> hand off (or take a callback);
 *      "say that again" / "hold on" / "call me later" -> do exactly that.
 *   2. A read-back waiting for yes/no ("So that's Tuesday at 3, right?") is settled.
 *   3. The answer to the current question: parsed by slot type (yes/no, date, time, money, digits,
 *      choice, name, free text). Structured answers are tried BEFORE side questions so "yes" is
 *      never mistaken for an FAQ.
 *   4. Otherwise a side question or objection from the playbook's data: answer it, then come back
 *      to the open question with a short bridge. Each objection is answered at most `max` times;
 *      after that the caller's "no" is respected and the call closes politely.
 *   5. Otherwise: ask again more simply; after `maxAttempts`, the step's onFail (default a person).
 * Every reply is composed of parts (empathy, ack, body) so the voice layer can pace and pitch each
 * one (see voice/delivery.ts), and the caller's mood is carried through the whole call.
 */
import type { Part } from "@/lib/conversation/compose";
import {
  currentMood,
  emptyMemory,
  empathyLine,
  passAck,
  readFeeling,
  remember,
  toneFor,
  type Feeling,
} from "@/lib/conversation/empathy";
import { keywordIntent, type IntentResult } from "@/lib/intent";
import { matchUtterance, type Match } from "./match";
import { availabilitySpoken, daySpoken, fillSlot, moneySpoken, parseYesNo, timeSpoken, type Parsed } from "./slots";
import type { Playbook, SessionState, Step } from "./types";

export type Customer = Record<string, string | number | null | undefined>;

export interface TurnResult {
  state: SessionState;
  parts: Part[];
  /** Speak more slowly and level (a legal disclosure is in this turn). */
  compliance: boolean;
  mood: Feeling;
  speed: number;
  done: boolean;
  outcome?: string;
  transferTo?: string;
  /** What the engine decided, for the console log and for tuning the playbook. */
  trace: {
    action:
      | "start"
      | "filled"
      | "confirm"
      | "faq"
      | "objection"
      | "reask"
      | "fail"
      | "safety"
      | "opt_out"
      | "human"
      | "bot_question"
      | "repeat"
      | "hold"
      | "callback"
      | "silence"
      | "closed";
    step: string;
    slot?: { step: string; value: string };
    match?: Match;
    intent?: string;
  };
}

/* Words that mean the caller may be in danger. The business stops; this is never a playbook choice. */
const EMERGENCY =
  /\b(kill (myself|me)|suicid|end (it all|my life)|hurt myself|want to die|chest pain|can'?t breathe|heart attack|overdos|someone is (hurting|attacking)|emergency|call (911|the police|an ambulance)|khudkushi|mar jaana|mar jaunga|mar jaungi)\b/i;

const DEFAULT_BRIDGES = ["Now,", "Coming back to it,", "So,", "Okay,"];
const ACKISH =
  /^(hmm|thanks|thank you|great|perfect|okay|ok|that'?s (okay|fine|completely fine)|no problem|sure|lovely|got it|i understand|understood|sorry|i'?m (so |really )?sorry|of course|all set|you'?re (booked|all set)|wonderful|excellent|alright|all right|gracias|perfecto|perfectamente|muy buen\w*|claro|vale|de acuerdo|lo siento|siento|muy bien|no hay (ning[uú]n )?problema|entendido|perd[oó]n|disculpe|le entiendo|shukriya|theek hai|ji)\b/i;

/* ---------------------------------------------------------------- placeholders */

export interface Ctx {
  customer: Customer;
  now?: Date;
}

function lookup(pb: Playbook, st: SessionState, ctx: Ctx, path: string): string | undefined {
  const [head, ...rest] = path.split(".");
  const key = rest.join(".");
  if (head === "agent") return pb.persona.agent;
  if (head === "company") return pb.persona.company;
  if (head === "role") return pb.persona.role;
  if (head === "value") return st.pendingConfirm ? sayOf(pb, st.pendingConfirm.step, st.pendingConfirm.value, ctx) : undefined;
  if (head === "customer") {
    const v = ctx.customer[key];
    if (v === null || v === undefined || v === "") return undefined;
    if (typeof v === "number" && /amount|balance|due|price|total|payment|fee|cost/i.test(key)) return moneySpoken(v, pb.currency);
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return daySpoken(v, ctx.now);
    return String(v);
  }
  if (head === "slots") return st.slots[key] !== undefined ? sayOf(pb, key, st.slots[key], ctx) : undefined;
  if (head === "facts") {
    const v = pb.facts?.[key];
    if (v === undefined) return undefined;
    if (typeof v === "number" && /amount|balance|price|total|fee|cost/i.test(key)) return moneySpoken(v, pb.currency);
    return String(v);
  }
  if (head === "availability") {
    const step = pb.steps.find((s) => s.id === key) ?? pb.steps.find((s) => s.id === st.step);
    return step?.availability ? availabilitySpoken(step.availability, ctx.now) : undefined;
  }
  return undefined;
}

/** How a stored slot value is said back (re-parse the canonical value for its spoken form). */
function sayOf(pb: Playbook, stepId: string, value: string, ctx: Ctx): string {
  const step = pb.steps.find((s) => s.id === stepId);
  if (!step?.slot) return value;
  if (step.slot === "choice") return step.options?.find((o) => o.value === value)?.say ?? value;
  if (step.slot === "money") return moneySpoken(Number(value), pb.currency);
  if (step.slot === "date" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return daySpoken(value, ctx.now);
  if (step.slot === "datetime") {
    const m = value.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}|morning|afternoon|evening))?$/);
    if (m) return m[2] ? `${daySpoken(m[1], ctx.now)}${/^\d/.test(m[2]) ? " at " : " "}${timeSpoken(m[2])}` : daySpoken(m[1], ctx.now);
  }
  if (step.slot === "yesno") return value;
  const p = fillSlot(step, value, { currency: pb.currency, now: ctx.now });
  return p?.say ?? value;
}

export function fill(pb: Playbook, st: SessionState, ctx: Ctx, text: string | undefined): string {
  if (!text) return "";
  return text
    .replace(/\{([a-z_]+(?:\.[a-z0-9_]+)*)\}/gi, (whole, path: string) => lookup(pb, st, ctx, path) ?? "")
    .replace(/\s+([,.?!])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/* ---------------------------------------------------------------- state */

export function newState(pb: Playbook): SessionState {
  return {
    step: pb.start,
    slots: {},
    attempts: {},
    objectionsUsed: {},
    done: false,
    mem: emptyMemory(),
    turns: 0,
    silences: 0,
  };
}

const stepOf = (pb: Playbook, id: string): Step => {
  const s = pb.steps.find((x) => x.id === id);
  if (!s) throw new Error(`playbook ${pb.id}: unknown step "${id}"`);
  return s;
};

/** Say/handoff/end steps run straight through until a question (ask) or the end of the call. */
function runFrom(pb: Playbook, st: SessionState, ctx: Ctx, id: string | undefined, parts: Part[]): { compliance: boolean } {
  let compliance = false;
  let guard = 0;
  let cur = id;
  while (cur && guard++ < 25) {
    const step = stepOf(pb, cur);
    st.step = step.id;
    compliance ||= !!step.compliance;
    if (step.type === "say") {
      parts.push({ role: step.compliance ? "boundary" : "body", text: fill(pb, st, ctx, step.say) });
      cur = step.next;
      continue;
    }
    if (step.type === "ask") {
      const q = fill(pb, st, ctx, step.ask);
      parts.push({ role: "body", text: q });
      st.lastAsk = q;
      return { compliance };
    }
    if (step.type === "handoff") {
      parts.push({ role: "body", text: fill(pb, st, ctx, step.say ?? pb.messages.handoff) });
      st.done = true;
      st.outcome = step.outcome ?? "XFER";
      st.transferTo = step.to ?? "agent";
      return { compliance };
    }
    parts.push({ role: "body", text: fill(pb, st, ctx, step.say ?? pb.messages.goodbye) });
    st.done = true;
    st.outcome = step.outcome ?? "DONE";
    return { compliance };
  }
  return { compliance };
}

function nextAfter(pb: Playbook, st: SessionState, ctx: Ctx, step: Step, value: string): string | undefined {
  const num = (v: number | string | undefined) => {
    if (v === undefined) return undefined;
    if (typeof v === "number") return v;
    const raw = v.replace(/\{([^}]+)\}/g, (_, p: string) => {
      const [head, ...rest] = p.split(".");
      const k = rest.join(".");
      const x = head === "customer" ? ctx.customer[k] : head === "facts" ? pb.facts?.[k] : head === "slots" ? st.slots[k] : undefined;
      return x === undefined || x === null ? "" : String(x);
    });
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  const str = (v: string) =>
    v.replace(/\{([^}]+)\}/g, (_, p: string) => {
      const [head, ...rest] = p.split(".");
      const k = rest.join(".");
      const x = head === "customer" ? ctx.customer[k] : head === "facts" ? pb.facts?.[k] : head === "slots" ? st.slots[k] : undefined;
      return x === undefined || x === null ? "\u0000" : String(x); // missing never matches
    });
  for (const b of step.branches ?? []) {
    if (b.in && !b.in.map((x) => x.toLowerCase()).includes(value.toLowerCase())) continue;
    if (b.eq !== undefined && str(b.eq).trim().toLowerCase() !== value.trim().toLowerCase()) continue;
    const v = Number(value);
    const gte = num(b.gte);
    const lt = num(b.lt);
    if (gte !== undefined && !(v >= gte)) continue;
    if (lt !== undefined && !(v < lt)) continue;
    return b.goto;
  }
  return step.next;
}

/* ---------------------------------------------------------------- start */

export function startCall(pb: Playbook, ctx: Ctx): TurnResult {
  const st = newState(pb);
  const parts: Part[] = [];
  if (pb.opening) parts.push({ role: "body", text: fill(pb, st, ctx, pb.opening) });
  const { compliance } = runFrom(pb, st, ctx, pb.start, parts);
  return finish(pb, st, parts, compliance, { action: "start", step: st.step });
}

function finish(pb: Playbook, st: SessionState, parts: Part[], compliance: boolean, trace: TurnResult["trace"]): TurnResult {
  parts = parts.filter((p) => p.text.trim());
  // One acknowledgement per turn: if the playbook's own line already acknowledges ("I'm really
  // sorry to hear that"), the built-in empathy line before it is dropped.
  if (parts[0]?.role === "empathy" && parts[1] && ACKISH.test(parts[1].text)) parts = parts.slice(1);
  const mood = currentMood(st.mem);
  const speed = (pb.persona.speed ?? 1) * (compliance ? Math.min(0.95, toneFor(mood).speed) : toneFor(mood).speed);
  return {
    state: st,
    parts: parts.filter((p) => p.text.trim()),
    compliance,
    mood,
    speed: Math.round(speed * 100) / 100,
    done: st.done,
    outcome: st.outcome,
    transferTo: st.transferTo,
    trace,
  };
}

/* ---------------------------------------------------------------- a caller turn */

export async function callerTurn(pb: Playbook, prev: SessionState, text: string, intent: IntentResult, ctx: Ctx): Promise<TurnResult> {
  const st: SessionState = structuredClone(prev);
  const parts: Part[] = [];
  const m = pb.messages;
  const said = text.trim();
  st.turns += 1;

  if (st.done) return finish(pb, st, [{ role: "body", text: m.goodbye }], false, { action: "closed", step: st.step });

  // ---- nothing usable heard
  if (!said) {
    st.silences += 1;
    if (st.silences >= 3) {
      st.done = true;
      st.outcome = "NO-RESPONSE";
      return finish(pb, st, [{ role: "body", text: m.goodbye }], false, { action: "silence", step: st.step });
    }
    return finish(pb, st, [{ role: "body", text: `${m.notHeard} ${st.lastAsk ?? ""}`.trim() }], false, { action: "silence", step: st.step });
  }
  st.silences = 0;

  const it = intent.intent;
  const kw = keywordIntent(said);
  // Safety-type intents (stop calling, a person please) are honoured on moderate confidence.
  const strong = intent.source === "keywords" ? intent.confidence >= 1 : intent.confidence >= 0.6 || (intent.topSimilarity ?? 0) >= 0.7;
  // Call-control intents (hold on, call me later, say again, are you a bot) change the flow, so a
  // model guess needs backing from the words themselves or very high confidence. Measured on real
  // calls: the model hears "yes please" / "go ahead" / "I'll take one" as "wait".
  const control = intent.source === "keywords" ? intent.confidence >= 1 : kw.intent === it || intent.confidence >= 0.85;
  // Feelings: the model is trusted for emotional intents (frustration, distress); for the rest the
  // same corroboration as call control applies, so a misread "callback" never makes the bot "rushed".
  const emotional = it === "frustrated" || it === "distress" || it === "report_fraud" || it === "complex_request";
  const feeling = readFeeling(said, (emotional && strong) || control ? it : kw.intent, false);
  const empathy = empathyFor(pb, feeling, st);
  st.mem = remember(st.mem, feeling, it, { failedAttempt: false, ack: empathy });
  const lead: Part[] = empathy ? [{ role: "empathy", text: empathy }] : [];
  const trace = (action: TurnResult["trace"]["action"], extra: Partial<TurnResult["trace"]> = {}) => ({ action, step: st.step, intent: it, ...extra });

  // ---- 1. safety and call control (always on)
  if (EMERGENCY.test(said)) {
    st.done = true;
    st.outcome = "SAFETY";
    return finish(pb, st, [{ role: "body", text: m.distress }], false, trace("safety"));
  }
  if (it === "opt_out" && strong) {
    st.done = true;
    st.outcome = "DNC";
    return finish(pb, st, [{ role: "body", text: m.optOut }], false, trace("opt_out"));
  }
  if (it === "request_human" && strong) {
    st.done = true;
    if (pb.humanAvailable === false) {
      st.outcome = "CALLBACK-REQ";
      return finish(pb, st, [...lead, { role: "body", text: m.noHandoff ?? m.callback }], false, trace("human"));
    }
    st.outcome = "HUMAN-REQ";
    st.transferTo = "agent";
    return finish(pb, st, [{ role: "body", text: m.handoff }], false, trace("human"));
  }
  // ---- 2. a read-back waiting for yes/no
  if (st.pendingConfirm) {
    const pc = st.pendingConfirm;
    const step = stepOf(pb, pc.step);
    const yn = parseYesNo(said) ?? (it === "affirm" && strong ? { value: "yes", say: "yes" } : it === "deny" && strong ? { value: "no", say: "no" } : null);
    if (yn?.value === "yes") {
      st.pendingConfirm = undefined;
      return commit(pb, st, ctx, step, pc.value, lead, trace);
    }
    // a corrected value in the same breath: "no, Wednesday"
    const corrected = fillSlot(step, said.replace(/^(no|nope|nah|ji nahi|nahi)\b[,.\s]*/i, ""), { currency: pb.currency, now: ctx.now });
    if (corrected && (yn?.value === "no" || !yn)) {
      st.pendingConfirm = { step: step.id, value: corrected.value };
      const q = fill(pb, st, ctx, step.confirm);
      st.lastAsk = q;
      return finish(pb, st, [...lead, { role: "body", text: q }], false, trace("confirm", { slot: { step: step.id, value: corrected.value } }));
    }
    if (yn?.value === "no") {
      st.pendingConfirm = undefined;
      const q = fill(pb, st, ctx, step.reask ?? step.ask);
      st.lastAsk = q;
      return finish(pb, st, [...lead, { role: "ack", text: pb.phrases?.mistake ?? "Okay, my mistake." }, { role: "body", text: q }], false, trace("reask"));
    }
    // neither: fall through (it might be a side question); the read-back stays open
  }

  const step = stepOf(pb, st.step);
  if (step.type !== "ask") {
    // Should not happen (runFrom always stops on ask or end); be safe.
    const out: Part[] = [];
    const { compliance } = runFrom(pb, st, ctx, step.next, out);
    return finish(pb, st, out, compliance, trace("reask"));
  }

  // ---- 3/4. answer vs side question
  const structured = step.slot && step.slot !== "free" && step.slot !== "name";
  let parsed: Parsed | null = null;
  if (!st.pendingConfirm && structured) {
    parsed = fillSlot(step, said, { currency: pb.currency, now: ctx.now });
    if (!parsed && step.slot === "yesno" && strong && (it === "affirm" || it === "deny")) parsed = { value: it === "affirm" ? "yes" : "no", say: it === "affirm" ? "yes" : "no" };
  }
  // ---- call control (only when the words were not an answer to the question)
  if (!parsed) {
    if (it === "ask_if_bot" && control) {
      return finish(pb, st, [{ role: "boundary", text: m.disclosure }, ...reaskParts(pb, st, ctx)], true, trace("bot_question"));
    }
    if (it === "repeat" && control) {
      return finish(pb, st, [{ role: "ack", text: m.repeatPrefix ?? "Sure." }, { role: "body", text: st.lastAsk ?? "" }], false, trace("repeat"));
    }
    if (it === "wait" && control) {
      return finish(pb, st, [{ role: "body", text: m.hold }], false, trace("hold"));
    }
    if (it === "callback" && control && !st.pendingConfirm) {
      if (step.slot !== "datetime" && step.slot !== "date") {
        if (pb.steps.some((s) => s.id === "callback")) {
          const out: Part[] = [];
          const { compliance } = runFrom(pb, st, ctx, "callback", out);
          return finish(pb, st, out, compliance, trace("callback"));
        }
        st.done = true;
        st.outcome = "CALLBACK";
        return finish(pb, st, [{ role: "body", text: m.callback }], false, trace("callback"));
      }
    }
  }

  let match: Match | null = null;
  if (!parsed) match = await matchUtterance(pb, said);
  if (!parsed && !match && !st.pendingConfirm && !structured) {
    // free/name: anything is an answer, unless it was clearly a control word
    if (!(it === "unsure" && strong)) parsed = fillSlot(step, said, { currency: pb.currency, now: ctx.now });
  }

  if (parsed) {
    if (step.confirm) {
      st.pendingConfirm = { step: step.id, value: parsed.value };
      const q = fill(pb, st, ctx, step.confirm);
      st.lastAsk = q;
      return finish(pb, st, [...lead, { role: "body", text: q }], false, trace("confirm", { slot: { step: step.id, value: parsed.value } }));
    }
    return commit(pb, st, ctx, step, parsed.value, lead, trace);
  }

  if (match?.kind === "faq") {
    const f = pb.faq!.find((x) => x.id === match!.id)!;
    const locked = (f.requires ?? []).some((id) => st.slots[id] === undefined);
    const answer: Part = { role: "body", text: locked ? (m.locked ?? "I can go through that once I've confirmed who I'm speaking with.") : fill(pb, st, ctx, f.a) };
    if (locked) return finish(pb, st, [...lead, answer, ...reaskParts(pb, st, ctx, true)], false, trace("faq", { match }));
    if (f.goto) {
      const out: Part[] = [...lead, answer];
      const { compliance } = runFrom(pb, st, ctx, f.goto, out);
      return finish(pb, st, out, compliance, trace("faq", { match }));
    }
    return finish(pb, st, [...lead, answer, ...reaskParts(pb, st, ctx, true)], false, trace("faq", { match }));
  }

  if (match?.kind === "objection" && match.score < (pb.matchThreshold ?? 0.6) + 0.07) {
    const o = pb.objections!.find((x) => x.id === match!.id)!;
    if (o.then === "end" || (o.then && typeof o.then === "object")) match = null; // too unsure to end or redirect the call
  }
  if (match?.kind === "objection") {
    const o = pb.objections!.find((x) => x.id === match!.id)!;
    const used = st.objectionsUsed[o.id] ?? 0;
    st.objectionsUsed[o.id] = used + 1;
    if (used >= (o.max ?? 1) || o.then === "end") {
      // Second time = they mean it. Respect it.
      st.done = true;
      st.outcome = o.outcome ?? "NOT-INTERESTED";
      const close = used >= (o.max ?? 1) ? `${pb.phrases?.respectNo ?? "No problem at all, I understand."} ${m.goodbye}` : `${fill(pb, st, ctx, o.say)} ${m.goodbye}`;
      return finish(pb, st, [{ role: "body", text: close }], false, trace("objection", { match }));
    }
    const say: Part = { role: "body", text: fill(pb, st, ctx, o.say) };
    if (o.then && typeof o.then === "object") {
      const out: Part[] = [...lead, say];
      const { compliance } = runFrom(pb, st, ctx, o.then.goto, out);
      return finish(pb, st, out, compliance, trace("objection", { match }));
    }
    return finish(pb, st, [...lead, say, ...reaskParts(pb, st, ctx, true)], false, trace("objection", { match }));
  }

  // ---- 5. not understood
  const n = (st.attempts[step.id] ?? 0) + 1;
  st.attempts[step.id] = n;
  st.mem = remember(st.mem, "confused", it, { failedAttempt: true });
  if (n >= (step.maxAttempts ?? 3)) {
    const out: Part[] = [];
    if (step.optional) {
      const { compliance } = runFrom(pb, st, ctx, step.next, out);
      return finish(pb, st, out, compliance, trace("fail"));
    }
    if (step.onFail) {
      const { compliance } = runFrom(pb, st, ctx, step.onFail, out);
      return finish(pb, st, out, compliance, trace("fail"));
    }
    st.done = true;
    if (pb.humanAvailable === false) {
      st.outcome = "CALLBACK-REQ";
      return finish(pb, st, [{ role: "body", text: m.noHandoff ?? m.callback }], false, trace("fail"));
    }
    st.outcome = "XFER-STRUGGLE";
    st.transferTo = "agent";
    return finish(pb, st, [{ role: "body", text: m.handoff }], false, trace("fail"));
  }
  const miss = pb.phrases?.notUnderstood ?? ["Sorry, I didn't quite get that.", "No problem, let's try it this way."];
  const soft: Part[] = lead.length ? lead : [{ role: "ack", text: miss[Math.min(n - 1, miss.length - 1)] }];
  let q = fill(pb, st, ctx, step.reask ?? step.ask);
  if (step.slot === "choice" && step.options?.length && n >= 2) {
    const or = ` ${pb.phrases?.orWord ?? "or"} `;
    q = `${q} ${pb.phrases?.youCanSay ?? "You can say"} ${step.options.map((o) => o.say ?? o.value).slice(0, 3).join(`,${or}`)}.`;
  }
  if (step.slot === "datetime" && step.availability?.length) {
    q = (pb.phrases?.offerSlots ?? "I have {list}. Which works best?").replace("{list}", availabilitySpoken(step.availability, ctx.now));
  }
  st.lastAsk = q;
  return finish(pb, st, [...soft, { role: "body", text: q }], false, trace("reask"));
}

function reaskParts(pb: Playbook, st: SessionState, ctx: Ctx, bridge = false): Part[] {
  if (st.pendingConfirm) {
    const step = stepOf(pb, st.pendingConfirm.step);
    return [{ role: "body", text: fill(pb, st, ctx, step.confirm) }];
  }
  const step = stepOf(pb, st.step);
  if (step.type !== "ask") return [];
  const q = fill(pb, st, ctx, step.reask ?? step.ask);
  const bridges = pb.messages.bridge?.length ? pb.messages.bridge : DEFAULT_BRIDGES;
  const b = bridge ? bridges[st.turns % bridges.length] : "";
  // "Now, would you..." / "Bien, ¿quiere...": lower-case the first letter, after any ¿ or ¡
  const lowered = q.replace(/^([¿¡]?)(\p{Lu})(?!\p{Lu})/u, (_m, mark: string, c: string) => `${mark}${c.toLowerCase()}`);
  const text = b ? `${b} ${/^I\b/.test(q) ? q : lowered}` : q;
  st.lastAsk = q;
  return [{ role: "body", text }];
}

function commit(
  pb: Playbook,
  st: SessionState,
  ctx: Ctx,
  step: Step,
  value: string,
  lead: Part[],
  trace: (a: TurnResult["trace"]["action"], e?: Partial<TurnResult["trace"]>) => TurnResult["trace"],
): TurnResult {
  st.slots[step.id] = value;
  const to = nextAfter(pb, st, ctx, step, value);
  const rest: Part[] = [];
  const { compliance } = runFrom(pb, st, ctx, to, rest);
  // A quick "Got it." only when it fits: not after a "no", not before a line that already
  // acknowledges ("Thanks. ...", "I'm sorry, ..."), and not when the call is ending on bad news.
  const opener = rest[0]?.text ?? "";
  const fits = value !== "no" && !ACKISH.test(opener) && !(pb.phrases?.acks?.length && pb.phrases.acks.some((a) => opener.toLowerCase().startsWith(a.toLowerCase().replace(/[.!]$/, ""))));
  const ack = lead.length || !fits ? null : pb.phrases?.acks?.length ? pickFresh(pb.phrases.acks, st.mem.acksUsed) : isEnglish(pb) ? passAck(st.mem) : null;
  if (ack) st.mem = { ...st.mem, acksUsed: [...st.mem.acksUsed, ack].slice(-20) };
  const out: Part[] = [...lead, ...(ack ? [{ role: "ack" as const, text: ack }] : []), ...rest];
  return finish(pb, st, out, compliance, trace("filled", { slot: { step: step.id, value } }));
}

const isEnglish = (pb: Playbook) => !pb.persona.language || pb.persona.language.toLowerCase().startsWith("en");

function pickFresh(options: string[], used: string[]): string {
  return options.find((o) => !used.includes(o)) ?? options[used.length % options.length];
}

/** Empathy line in the playbook's language (its own phrases), or the built-in English ones. */
function empathyFor(pb: Playbook, feeling: Feeling, st: SessionState): string | null {
  if (feeling === "calm") return null;
  const own = pb.phrases?.empathy?.[feeling];
  if (own?.length) return pickFresh(own, st.mem.acksUsed);
  return isEnglish(pb) ? empathyLine(feeling, st.mem) : null;
}
