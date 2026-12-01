import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  callEvents,
  calls,
  destinations,
  dispositions,
  flows,
  members,
  questions,
} from "@/db/schema";
import { evaluate, type QuestionKind } from "@/lib/verify";
import { synthesizeTurn, transcribe, type TtsResult } from "@/lib/speech";
import { actionable, classifyIntent, type Intent, type IntentResult } from "@/lib/intent";
import { LINES, reaskForm } from "@/lib/persona";
import { type Part } from "@/lib/conversation/compose";
import {
  currentMood,
  emptyMemory,
  empathyLine,
  passAck,
  readFeeling,
  remember,
  shouldHandOff,
  toneFor,
  type ConvMemory,
  type Feeling,
} from "@/lib/conversation/empathy";
import { buildHandoff, handoffSummary, postHandoff, type Handoff } from "@/lib/conversation/handoff";
import { heardBack, looksIncomplete } from "@/lib/conversation/listen";
import { BOUNDARY_LINE, redactSensitive } from "@/lib/conversation/redact";
import { languageLine, languageOf, paraphraseNeed } from "@/lib/conversation/language";

export const dynamic = "force-dynamic";

type Ev = typeof callEvents.$inferInsert;
type Stt = { provider: string; latencyMs: number; detail: string; language?: string; languageProbability?: number } | null;

/**
 * One caller turn in -> one short spoken turn out.
 *
 *   audio -> transcript -> redact sensitive data -> (live mode) wait if the answer is unfinished
 *   -> intent + feeling -> boundary / language / fraud / complex / person / close / re-ask
 *   -> otherwise score the answer -> remember the feeling -> proactive handoff if struggling
 *   -> compose: [empathy] [ack] [heard back] [question] -> speak at the pace the mood needs
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  const body = (await req.json().catch(() => ({}))) as {
    utterance?: string;
    channel?: "typed" | "mic";
    audioBase64?: string;
    mime?: string;
    /** Live mode: the client will keep listening if we say the answer looks unfinished. */
    allowContinue?: boolean;
    /** Live mode: the caller cut the agent off after this many ms of agent speech. */
    bargeInMs?: number;
  };

  const [call] = await db.select().from(calls).where(eq(calls.id, id)).limit(1);
  if (!call) return Response.json({ error: "not found" }, { status: 404 });
  if (call.state !== "verifying") {
    return Response.json({ error: `call is ${call.state}, nothing to verify` }, { status: 409 });
  }
  const [flow] = await db.select().from(flows).where(eq(flows.id, call.flowId)).limit(1);
  const ladder = await db.select().from(questions).where(eq(questions.flowId, call.flowId)).orderBy(asc(questions.sortOrder));
  const [member] = call.memberId ? await db.select().from(members).where(eq(members.id, call.memberId)).limit(1) : [];
  const allDests = await db.select().from(destinations).orderBy(destinations.priority);
  const allDisps = await db.select().from(dispositions);
  const question = ladder[call.step];
  if (!question) return Response.json({ error: "ladder exhausted with no verdict" }, { status: 500 });

  const meta = (call.meta ?? {}) as Record<string, unknown>;
  let mem: ConvMemory = { ...emptyMemory(), ...((meta.conv as Partial<ConvMemory>) ?? {}) };
  const events: Ev[] = [];

  if (typeof body.bargeInMs === "number" && body.bargeInMs >= 0) {
    mem = { ...mem, bargeIns: (mem.bargeIns ?? 0) + 1 };
    events.push({ callId: id, role: "system", kind: "note", text: `caller barged in after ${Math.round(body.bargeInMs)} ms of agent speech — agent stopped`, meta: { bargeInMs: body.bargeInMs } });
  }

  // ---- 1. hear --------------------------------------------------------------------------
  let stt: Stt = null;
  let utterance = body.utterance ?? "";
  if (body.audioBase64 && !utterance.trim()) {
    const heard = await transcribe(body.audioBase64, body.mime ?? "audio/webm", question.kind);
    stt = { provider: heard.provider, latencyMs: heard.latencyMs, detail: heard.detail, language: heard.language, languageProbability: heard.languageProbability };
    if (heard.provider === "mock") return Response.json({ error: heard.detail, stt, retry: true }, { status: 502 });
    if (!heard.text) {
      const parts: Part[] = [{ role: "ack", text: LINES.no_speech }, { role: "body", text: reaskForm(question.prompt) }];
      const again = await synthesizeTurn(parts, { speed: toneFor(currentMood(mem)).speed, mood: currentMood(mem) });
      return Response.json({ error: "no speech heard — please answer again", stt, retry: true, prompt: again }, { status: 422 });
    }
    utterance = heard.text;
  }

  // ---- 2. boundaries: never keep a PIN / card / SSN, not even in the ledger ---------------
  const red = redactSensitive(utterance);
  utterance = red.text;

  // ---- 3. smart wait: an unfinished answer is not scored -------------------------------
  if (body.allowContinue && looksIncomplete(question.kind, utterance)) {
    return Response.json({ incomplete: true, transcript: utterance, waitMs: 2500, stt }, { status: 202 });
  }

  const customerEvent: Ev = {
    callId: id,
    role: "customer",
    kind: "stt",
    text: utterance.trim() || "—",
    meta: {
      channel: body.channel ?? (stt ? "mic" : "typed"),
      provider: stt ? stt.provider : body.channel === "mic" ? "browser" : "typed",
      ...(stt ? { latencyMs: stt.latencyMs, stt: stt.detail, language: stt.language } : {}),
      ...(red.removed.length ? { redacted: red.removed } : {}),
    },
  };

  // ---- 4. intent + feeling ---------------------------------------------------------------
  const intent = await classifyIntent(utterance.replace(/\[(card number|SSN|PIN|password) removed\]/g, " ").replace(/\s+/g, " ").trim() || utterance);
  const acts = actionable(intent);
  const it: Intent = acts ? intent.intent : "answer";
  const intentNote: Ev = {
    callId: id,
    role: "system",
    kind: "note",
    text: `intent ${intent.intent}${acts ? "" : " (below threshold → answer)"} · ${intent.source}${intent.topSimilarity != null ? ` · sim ${intent.topSimilarity.toFixed(2)}` : ""}`,
    meta: { intent: intent.intent, acted: acts, source: intent.source, topSimilarity: intent.topSimilarity },
  };

  const base: Base = { id, call, flow, ladder, question, member, allDests, allDisps, events, customerEvent, intentNote, stt, intent, prefix: [] };

  // ---- 5. route ------------------------------------------------------------------------------
  // A volunteered PIN / card / SSN: say the boundary once, but still use the rest of what they said.
  if (red.removed.length) {
    base.prefix.push({ role: "boundary", text: BOUNDARY_LINE });
    events.push({ callId: id, role: "system", kind: "note", text: `redacted ${red.removed.join(", ")} from the caller's words`, meta: { redacted: red.removed } });
  }

  const wantedLang = languageOf(utterance, it === "language_switch", stt?.language, stt?.languageProbability);
  if (wantedLang) {
    mem = remember({ ...mem, language: wantedLang.name }, "calm", "language_switch", { failedAttempt: false });
    const line = languageLine(wantedLang);
    return handOff(base, mem, "language", `caller prefers ${wantedLang.name}`, "XFER-LANG", line.parts, { voice: line.voice });
  }

  // Code-mixing is fine: a detected non-English answer is just noted for the human, not a switch.
  if (stt?.language && stt.language !== "en" && (stt.languageProbability ?? 0) >= 0.6) {
    mem = { ...mem, language: mem.language ?? `${stt.language} (detected, code-mixing)` };
  }
  const feeling = readFeeling(utterance, it, false);

  switch (it) {
    case "report_fraud": {
      mem = remember(mem, feeling, it, { failedAttempt: false, want: paraphraseNeed(utterance) || "a possible fraud on the account" });
      const ack = empathyLine("worried", mem);
      mem = { ...mem, acksUsed: ack ? [...mem.acksUsed, ack] : mem.acksUsed };
      return handOff(base, mem, "fraud", "caller reports possible fraud", "XFER-FRAUD", [
        ...(ack ? [{ role: "empathy", text: ack } as Part] : []),
        { role: "body", text: LINES.fraud_handoff },
      ]);
    }
    case "complex_request": {
      const f: Feeling = feeling === "calm" ? "upset" : feeling;
      const need =
        paraphraseNeed(utterance) ||
        (f === "grieving" ? "help with a late family member's account" : /attorney|guardian|on behalf/i.test(utterance) ? "acting for someone else on the account" : /complain/i.test(utterance) ? "making a complaint" : "a sensitive request");
      mem = remember(mem, f, it, { failedAttempt: false, want: need });
      const ack = empathyLine(f, mem);
      mem = { ...mem, acksUsed: ack ? [...mem.acksUsed, ack] : mem.acksUsed };
      return handOff(base, mem, "complex", "needs a person: sensitive or complex request", "XFER-CPX", [
        ...(ack ? [{ role: "empathy", text: ack } as Part] : []),
        { role: "body", text: LINES.complex_handoff },
      ]);
    }
    case "request_human": {
      mem = remember(mem, feeling, it, { failedAttempt: false });
      return handOff(base, mem, "requested", "caller asked for a person", "XFER-REQ", [{ role: "body", text: LINES.request_human }]);
    }
    case "callback":
    case "opt_out": {
      mem = remember(mem, feeling, it, { failedAttempt: false });
      return close(base, mem, it === "opt_out" ? "HUP-DNC" : "HUP-CB", it === "opt_out" ? LINES.opt_out : LINES.callback);
    }
    case "frustrated": {
      mem = remember(mem, "frustrated", it, { failedAttempt: false });
      if (shouldHandOff(mem) === "transfer") {
        return handOff(base, mem, "frustration", "caller frustrated twice", "XFER-REQ", [{ role: "body", text: LINES.frustrated_again }]);
      }
      const ack = empathyLine("frustrated", mem);
      mem = { ...mem, acksUsed: ack ? [...mem.acksUsed, ack] : mem.acksUsed, offeredPerson: true };
      return reply(base, mem, [
        ...(ack ? [{ role: "empathy", text: ack } as Part] : []),
        { role: "ack", text: LINES.reassure_safe },
        { role: "body", text: reaskForm(question.prompt) },
      ], { kind: "reask" });
    }
    case "distress": {
      mem = remember(mem, feeling === "calm" ? "upset" : feeling, it, { failedAttempt: false });
      const ack = empathyLine(currentMood(mem), mem);
      mem = { ...mem, acksUsed: ack ? [...mem.acksUsed, ack] : mem.acksUsed };
      return reply(base, mem, [
        ...(ack ? [{ role: "empathy", text: ack } as Part] : []),
        { role: "ack", text: LINES.together },
        { role: "body", text: reaskForm(question.prompt) },
      ], { kind: "reask" });
    }
    case "account_request": {
      const need = paraphraseNeed(utterance);
      mem = remember(mem, feeling, it, { failedAttempt: false, want: need || "help with the account" });
      const noted = need && need.split(" ").length <= 8 ? `Got it, ${need}.` : "Got it.";
      return reply(base, mem, [
        { role: "ack", text: `${noted} ${LINES.account_noted}` },
        { role: "body", text: reaskForm(question.prompt) },
      ], { kind: "reask" });
    }
    case "ask_if_bot": {
      mem = remember(mem, feeling, it, { failedAttempt: false });
      return reply(base, mem, [
        { role: "ack", text: LINES.bot_disclosure },
        { role: "body", text: reaskForm(question.prompt) },
      ], { kind: "reask" });
    }
    case "repeat": {
      mem = remember(mem, "confused", it, { failedAttempt: false });
      // second "what?" in a row: slower and simpler, not just louder
      const simpler = mem.repeats >= 2 ? `${empathyLine("confused", mem) ?? ""} ${reaskForm(question.prompt)}` : `Sure. ${reaskForm(question.prompt)}`;
      return reply(base, mem, [{ role: "body", text: simpler.trim(), rate: mem.repeats >= 2 ? 0.9 : 0.95 }], { kind: "reask" });
    }
    case "wait": {
      mem = remember(mem, feeling, it, { failedAttempt: false });
      return reply(base, mem, [{ role: "body", text: LINES.wait }], { kind: "hold" });
    }
  }

  // ---- 6. score the answer ----------------------------------------------------------------
  let scored = utterance;
  if (question.kind === "confirm" && acts) {
    // the model rescues phrasings the keyword scorer misses, but never overrules a plain "yes"
    const plainYes = evaluate("confirm", utterance, "yes").pass;
    if (intent.intent === "affirm") scored = "yes";
    if (intent.intent === "deny" && !plainYes) scored = "no";
  }
  const result = evaluate(question.kind as QuestionKind, scored, expectedFor(question.kind, member, call.otp));
  customerEvent.meta = { ...(customerEvent.meta as object), score: Number(result.score.toFixed(3)) };
  events.push(customerEvent);
  if (intent.intent !== "answer") events.push(intentNote);
  events.push({
    callId: id,
    role: "system",
    kind: "eval",
    text: `${question.label} · ${result.pass ? "PASS" : "FAIL"} — ${result.detail}`,
    meta: { pass: result.pass, score: Number(result.score.toFixed(3)), attempt: call.attempts + 1, max: question.maxAttempts },
  });

  // Edge case: a clear "no, I'm not the primary member" is an answer, not a mishearing.
  if (question.kind === "confirm" && !result.pass && (scored === "no" || /^(no|nope|nah|nahi|nahin|ji nahi)\b/i.test(utterance.trim()))) {
    mem = remember(mem, feeling, it, { failedAttempt: false, want: "an account you're not the main holder of" });
    return handOff(base, mem, "complex", "caller is not the primary member", "XFER-REQ", [{ role: "body", text: LINES.not_primary }]);
  }

  const unsure = intent.intent === "unsure" && acts;
  const turnFeeling = unsure ? "confused" : readFeeling(utterance, it, !result.pass);
  mem = remember(mem, turnFeeling, it, { failedAttempt: !result.pass });

  const attempt = call.attempts + 1;
  const exhausted = attempt >= question.maxAttempts;
  let nextStep = call.step;
  let nextAttempts = attempt;
  let outcome: "next" | "retry" | "verified" | "failed" = "retry";
  if (result.pass) {
    nextAttempts = 0;
    nextStep = call.step + 1;
    outcome = nextStep >= ladder.length ? "verified" : "next";
  } else if (exhausted) {
    if (question.required) outcome = "failed";
    else {
      events.push({ callId: id, role: "system", kind: "note", text: `${question.label} not required — skipped after ${attempt} attempts` });
      nextStep = call.step + 1;
      nextAttempts = 0;
      outcome = nextStep >= ladder.length ? "verified" : "next";
    }
  }

  // ---- 7. proactive handoff (struggling caller), before it turns into a hang-up ------------
  const ho = outcome === "retry" ? shouldHandOff(mem) : null;
  if (ho === "transfer") {
    return handOff(base, mem, "struggle", "caller struggling with the questions", "XFER-REQ", [
      { role: "empathy", text: empathyLine(currentMood(mem) === "calm" ? "confused" : currentMood(mem), mem) ?? "Sorry about this." },
      { role: "body", text: LINES.struggle_handoff },
    ], { step: nextStep, attempts: nextAttempts });
  }

  // ---- 8. compose the reply ----------------------------------------------------------------
  const parts: Part[] = [];
  const mood = currentMood(mem);
  const emp = turnFeeling !== "calm" && turnFeeling !== "confused" ? empathyLine(turnFeeling, mem) : null;
  if (emp) parts.push({ role: "empathy", text: emp });

  if (outcome === "next") {
    const ack = passAck(mem);
    parts.push({ role: "ack", text: ack }, { role: "body", text: reaskForm(ladder[nextStep].prompt) });
    mem = { ...mem, acksUsed: [...mem.acksUsed, ack, ...(emp ? [emp] : [])] };
  } else if (outcome === "retry") {
    if (unsure) {
      parts.push({ role: "ack", text: LINES.unsure }, { role: "body", text: reaskForm(question.prompt) });
    } else {
      const back = heardBack(question.kind, utterance);
      if (back) parts.push({ role: "heard", text: back });
      parts.push({ role: "body", text: question.retryPrompt });
      if (ho === "offer") {
        parts.push({ role: "body", text: LINES.offer_person });
        mem = { ...mem, offeredPerson: true };
      }
    }
    if (emp) mem = { ...mem, acksUsed: [...mem.acksUsed, emp] };
  } else if (outcome === "verified") {
    const dispositionCode = member?.riskFlag ? "XFER-FRD" : "XFER-VER";
    return handOff(base, mem, "verified", member?.riskFlag ? "verified — account carries a risk flag" : "verified", dispositionCode, [
      ...(emp ? [{ role: "empathy", text: emp } as Part] : []),
      { role: "body", text: flow.transferIntro },
    ], { verified: true, step: nextStep, attempts: 0 });
  } else {
    return close(base, mem, question.kind === "otp" ? "HUP-NV02" : "HUP-NV01", flow.hangupPrompt, { step: nextStep, attempts: nextAttempts, compliance: true });
  }
  return reply(base, mem, parts, { kind: outcome === "next" ? "next" : "retry", step: nextStep, attempts: nextAttempts, speedFor: mood, eval: result, attempt });
}

/* ================================================================== helpers */

type Base = {
  id: number;
  call: typeof calls.$inferSelect;
  flow: typeof flows.$inferSelect;
  ladder: (typeof questions.$inferSelect)[];
  question: typeof questions.$inferSelect;
  member: typeof members.$inferSelect | undefined;
  allDests: (typeof destinations.$inferSelect)[];
  allDisps: (typeof dispositions.$inferSelect)[];
  events: Ev[];
  customerEvent: Ev;
  intentNote: Ev;
  stt: Stt;
  intent: IntentResult;
  /** Parts said before anything else this turn (e.g. the "don't share your PIN" boundary). */
  prefix: Part[];
};

async function speak(parts: Part[], mood: Feeling, opts: { compliance?: boolean; voice?: string; prefix?: Part[] } = {}): Promise<TtsResult> {
  if (opts.prefix?.length && !opts.voice) parts = [...opts.prefix, ...parts];
  const speed = opts.compliance ? Math.min(0.92, toneFor(mood).speed) : toneFor(mood).speed;
  return synthesizeTurn(parts, { speed, voice: opts.voice, mood });
}

/** Non-terminal reply: re-ask / hold / next question / retry. No attempt is used for re-ask & hold. */
async function reply(
  b: Base,
  mem: ConvMemory,
  parts: Part[],
  o: {
    kind: "reask" | "hold" | "next" | "retry";
    step?: number;
    attempts?: number;
    speedFor?: Feeling;
    eval?: { pass: boolean; score: number; detail: string };
    attempt?: number;
  },
) {
  if (o.kind === "reask" || o.kind === "hold") {
    if (!b.events.includes(b.customerEvent)) b.events.push(b.customerEvent);
    if (!b.events.includes(b.intentNote)) b.events.push(b.intentNote);
  }
  const prompt = await speak(parts, o.speedFor ?? currentMood(mem), { prefix: b.prefix });
  b.events.push({ callId: b.id, role: "agent", kind: "tts", text: prompt.text, meta: { provider: prompt.provider, latencyMs: prompt.latencyMs, mood: currentMood(mem), parts: parts.map((p) => p.role) } });
  const patch: Partial<typeof calls.$inferInsert> = { meta: { ...((b.call.meta ?? {}) as object), conv: mem } };
  if (o.step !== undefined) patch.step = o.step;
  if (o.attempts !== undefined) patch.attempts = o.attempts;
  const updated = await persist(b, patch);
  const nextQ = b.ladder[updated.step] ?? null;
  return Response.json({
    call: updated,
    events: await allEvents(b.id),
    member: b.member ?? null,
    eval: o.eval ? { ...o.eval, attempt: o.attempt, max: b.question.maxAttempts } : undefined,
    question: nextQ ? { ...nextQ, attempt: updated.attempts + 1 } : null,
    prompt,
    transcript: b.stt ? b.customerEvent.text : undefined,
    stt: b.stt,
    intent: b.intent,
    mood: currentMood(mem),
    disposition: null,
    destination: null,
    verdict: updated.verdict,
  });
}

/** Transfer to a person with the full handoff context. */
async function handOff(
  b: Base,
  mem: ConvMemory,
  reasonCode: Handoff["reasonCode"],
  reason: string,
  code: string,
  parts: Part[],
  o: { verified?: boolean; step?: number; attempts?: number; voice?: string } = {},
) {
  if (!b.events.includes(b.customerEvent)) b.events.push(b.customerEvent);
  if (!o.verified && !b.events.includes(b.intentNote)) b.events.push(b.intentNote);
  const disp = b.allDisps.find((d) => d.code === code) ?? null;
  const destinationId = disp?.destinationId ?? b.allDests.find((d) => d.enabled)?.id ?? null;
  const dest = b.allDests.find((d) => d.id === destinationId) ?? null;

  const prior = await db.select().from(callEvents).where(eq(callEvents.callId, b.id)).orderBy(asc(callEvents.at), asc(callEvents.id));
  const customerTurns = [...prior, ...b.events].filter((e) => e.role === "customer").map((e) => e.text).filter((t) => t && t !== "—");
  const failedLabels = [...prior, ...b.events]
    .filter((e) => e.kind === "eval" && (e.meta as { pass?: boolean } | null)?.pass === false)
    .map((e) => String(e.text).split(" · ")[0]);
  const handoff = buildHandoff({
    reasonCode,
    reason,
    verified: !!o.verified,
    ladder: b.ladder,
    step: o.step ?? b.call.step,
    failedLabels,
    customerTurns,
    mem,
    riskFlag: b.member?.riskFlag ?? null,
  });

  const prompt = await speak(parts, currentMood(mem), { voice: o.voice, prefix: b.prefix });
  b.events.push(
    {
      callId: b.id,
      role: "transfer",
      kind: "transfer",
      text: `PATCHED${o.verified ? "" : " (UNVERIFIED)"} → ${dest?.name ?? "no destination"}${dest ? ` · ext ${dest.extension} · jack ${dest.jack}` : ""}`,
      meta: { code, destinationId },
    },
    { callId: b.id, role: "system", kind: "note", text: handoffSummary(handoff), meta: { handoff } },
    { callId: b.id, role: "agent", kind: "tts", text: prompt.text, meta: { provider: prompt.provider, latencyMs: prompt.latencyMs, mood: currentMood(mem) } },
  );
  const now = new Date();
  const updated = await persist(b, {
    state: "transferred",
    verdict: o.verified ? "verified" : "unverified",
    dispositionCode: code,
    destinationId,
    endedAt: now,
    durationMs: now.getTime() - b.call.startedAt.getTime(),
    step: o.step ?? b.call.step,
    attempts: o.attempts ?? b.call.attempts,
    meta: { ...((b.call.meta ?? {}) as object), conv: mem, handoff },
  });
  void postHandoff(b.id, handoff);
  return Response.json({
    call: updated,
    events: await allEvents(b.id),
    member: b.member ?? null,
    question: null,
    prompt,
    transcript: b.stt ? b.customerEvent.text : undefined,
    stt: b.stt,
    intent: b.intent,
    mood: currentMood(mem),
    handoff,
    disposition: disp,
    destination: dest,
    verdict: updated.verdict,
  });
}

async function close(
  b: Base,
  mem: ConvMemory,
  code: string,
  line: string,
  o: { step?: number; attempts?: number; compliance?: boolean } = {},
) {
  if (!b.events.includes(b.customerEvent)) b.events.push(b.customerEvent);
  if (!b.events.includes(b.intentNote) && b.intent.intent !== "answer") b.events.push(b.intentNote);
  const disp = b.allDisps.find((d) => d.code === code) ?? null;
  const prompt = await speak([{ role: "body", text: line }], currentMood(mem), { compliance: o.compliance, prefix: b.prefix });
  b.events.push(
    { callId: b.id, role: "system", kind: "hangup", text: `DISPOSITION ${code} · ${disp?.label ?? code} · call released`, meta: { code } },
    { callId: b.id, role: "agent", kind: "tts", text: prompt.text, meta: { provider: prompt.provider, latencyMs: prompt.latencyMs } },
  );
  const now = new Date();
  const updated = await persist(b, {
    state: "disposed",
    verdict: "unverified",
    dispositionCode: code,
    destinationId: null,
    endedAt: now,
    durationMs: now.getTime() - b.call.startedAt.getTime(),
    step: o.step ?? b.call.step,
    attempts: o.attempts ?? b.call.attempts,
    meta: { ...((b.call.meta ?? {}) as object), conv: mem },
  });
  return Response.json({
    call: updated,
    events: await allEvents(b.id),
    member: b.member ?? null,
    question: null,
    prompt,
    transcript: b.stt ? b.customerEvent.text : undefined,
    stt: b.stt,
    intent: b.intent,
    disposition: disp,
    destination: null,
    verdict: updated.verdict,
  });
}

async function persist(b: Base, patch: Partial<typeof calls.$inferInsert>) {
  if (b.events.length) await db.insert(callEvents).values(b.events);
  const [updated] = await db.update(calls).set(patch).where(eq(calls.id, b.id)).returning();
  return updated;
}

async function allEvents(id: number) {
  return db.select().from(callEvents).where(eq(callEvents.callId, id)).orderBy(asc(callEvents.at), asc(callEvents.id));
}

function expectedFor(kind: string, member: typeof members.$inferSelect | undefined, otp: string | null): string {
  switch (kind) {
    case "confirm":
      return "yes";
    case "name":
      return member?.name ?? "";
    case "dob":
      return member?.dob ?? "";
    case "last4":
      return member?.last4 ?? "";
    case "otp":
      return otp ?? "";
    default:
      return member?.branch ?? "";
  }
}
