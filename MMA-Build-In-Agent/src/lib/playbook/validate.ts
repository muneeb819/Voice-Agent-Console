/* Check a playbook before it can take calls. Errors block saving; warnings are advice. */
import type { Playbook, SlotType } from "./types";

const SLOT_TYPES: SlotType[] = ["yesno", "date", "datetime", "digits", "number", "money", "choice", "name", "free"];
const REQUIRED_MESSAGES = ["disclosure", "optOut", "handoff", "notHeard", "hold", "callback", "distress", "goodbye"] as const;

export interface Check {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export function validatePlaybook(input: unknown): Check {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pb = input as Playbook;
  if (!pb || typeof pb !== "object") return { ok: false, errors: ["playbook must be a JSON object"], warnings };
  if (!pb.id || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(pb.id)) errors.push("id: 2-63 chars, lowercase letters, digits and dashes");
  if (!pb.name) errors.push("name is required");
  if (!pb.persona?.agent || !pb.persona?.company) errors.push("persona.agent and persona.company are required");
  if (pb.persona?.speed !== undefined && (pb.persona.speed < 0.8 || pb.persona.speed > 1.2)) warnings.push("persona.speed outside 0.8-1.2 sounds unnatural on a phone");
  if (!Array.isArray(pb.steps) || !pb.steps.length) errors.push("steps: at least one step");
  for (const k of REQUIRED_MESSAGES) if (!pb.messages?.[k]) errors.push(`messages.${k} is required`);
  if (pb.messages?.disclosure && !/\b(automated|automatic|virtual|ai|artificial|not a (real )?person|assistant|bot|robot|automatizad\w*|autom[aá]tic\w*|asistente|no (soy )?una persona|insaan nahi|machine)\b/i.test(pb.messages.disclosure)) {
    errors.push("messages.disclosure must say plainly that the caller is talking to an automated assistant");
  }
  if (pb.messages?.distress && !/\b(911|999|112|1122|15|emergency|emergencia|helpline|988)\b/i.test(pb.messages.distress)) {
    warnings.push("messages.distress should name an emergency number or helpline for the callers' country");
  }

  const ids = new Set<string>();
  for (const s of pb.steps ?? []) {
    if (!s.id) errors.push("every step needs an id");
    else if (ids.has(s.id)) errors.push(`duplicate step id "${s.id}"`);
    ids.add(s.id);
  }
  if (pb.start && !ids.has(pb.start)) errors.push(`start "${pb.start}" is not a step`);
  const ref = (where: string, id: string | undefined) => {
    if (id && !ids.has(id)) errors.push(`${where}: unknown step "${id}"`);
  };
  for (const s of pb.steps ?? []) {
    if (!["say", "ask", "handoff", "end"].includes(s.type)) errors.push(`step ${s.id}: type must be say, ask, handoff or end`);
    if (s.type === "say" && !s.say) errors.push(`step ${s.id}: "say" text is required`);
    if (s.type === "say" && !s.next) errors.push(`step ${s.id}: a say step needs "next"`);
    if (s.type === "ask") {
      if (!s.ask) errors.push(`step ${s.id}: "ask" text is required`);
      if (!s.slot || !SLOT_TYPES.includes(s.slot)) errors.push(`step ${s.id}: slot must be one of ${SLOT_TYPES.join(", ")}`);
      if (s.slot === "choice" && !s.options?.length) errors.push(`step ${s.id}: a choice needs options`);
      if (!s.next && !s.branches?.length) errors.push(`step ${s.id}: needs "next" or branches`);
      if (s.ask && (s.ask.match(/\?/g)?.length ?? 0) > 1) warnings.push(`step ${s.id}: one question per turn (found several "?")`);
      if (s.confirm && !s.confirm.includes("{value}")) warnings.push(`step ${s.id}: confirm text should read the value back with {value}`);
      if (s.slot === "yesno" && s.branches?.some((b) => b.in?.some((v) => !["yes", "no"].includes(v)))) errors.push(`step ${s.id}: yes/no branches use "yes" or "no"`);
    }
    for (const b of s.branches ?? []) ref(`step ${s.id} branch`, b.goto);
    ref(`step ${s.id} next`, s.next);
    ref(`step ${s.id} onFail`, s.onFail);
    for (const t of [s.say, s.ask, s.reask]) {
      if (t && t.split(/\s+/).length > 45) warnings.push(`step ${s.id}: ${t.split(/\s+/).length} words in one turn; callers lose track after ~35`);
    }
  }
  const qs = new Set<string>();
  for (const f of pb.faq ?? []) {
    if (!f.id || !f.q?.length || !f.a) errors.push(`faq ${f.id ?? "?"}: needs id, q (list) and a`);
    if (f.q && f.q.length < 3) warnings.push(`faq ${f.id}: add more phrasings (aim for 5+, in each language callers use)`);
    for (const q of f.q ?? []) {
      const k = q.toLowerCase().trim();
      if (qs.has(k)) warnings.push(`faq phrasing used twice: "${q}"`);
      qs.add(k);
    }
    ref(`faq ${f.id} goto`, f.goto);
  }
  for (const o of pb.objections ?? []) {
    if (!o.id || !o.when?.length || !o.say) errors.push(`objection ${o.id ?? "?"}: needs id, when (list) and say`);
    if (o.then && typeof o.then === "object") ref(`objection ${o.id}`, o.then.goto);
    if ((o.max ?? 1) > 2) warnings.push(`objection ${o.id}: answering the same objection more than twice is pressure; respect the no`);
  }
  if (pb.llm !== undefined) {
    if (!pb.llm || !["off", "fallback", "drive"].includes(pb.llm.mode)) errors.push('llm.mode must be "off", "fallback" or "drive"');
    else if (pb.llm.mode === "drive" && !pb.llm.instructions?.trim()) warnings.push("llm.mode is drive but llm.instructions is empty: tell the model its role and rules");
    if (pb.llm?.instructions && pb.llm.instructions.length > 6000) warnings.push("llm.instructions is very long; long prompts make every turn slower");
    if (pb.llm?.temperature !== undefined && (pb.llm.temperature < 0 || pb.llm.temperature > 1.2)) warnings.push("llm.temperature outside 0-1.2");
  }
  if (pb.matchThreshold !== undefined && (pb.matchThreshold < 0.4 || pb.matchThreshold > 0.9)) warnings.push("matchThreshold outside 0.4-0.9 is likely too loose or too strict");

  // every step reachable from start
  if (pb.start && ids.has(pb.start)) {
    const seen = new Set<string>();
    const stack = [pb.start, ...(pb.steps ?? []).filter((s) => s.id === "callback").map((s) => s.id)];
    for (const f of pb.faq ?? []) if (f.goto) stack.push(f.goto);
    for (const o of pb.objections ?? []) if (o.then && typeof o.then === "object") stack.push(o.then.goto);
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id) || !ids.has(id)) continue;
      seen.add(id);
      const s = pb.steps.find((x) => x.id === id)!;
      for (const n of [s.next, s.onFail, ...(s.branches ?? []).map((b) => b.goto)]) if (n) stack.push(n);
    }
    for (const s of pb.steps ?? []) if (!seen.has(s.id)) warnings.push(`step ${s.id} is never reached`);
  }
  return { ok: errors.length === 0, errors, warnings };
}
