/* Glue between HTTP, speech and the playbook engine: start a session, take a caller turn, speak. */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { playbookSessions } from "@/db/schema";
import { displayText } from "@/lib/conversation/compose";
import { redactSensitive, BOUNDARY_LINE } from "@/lib/conversation/redact";
import { classifyIntent, keywordIntent, type IntentResult } from "@/lib/intent";
import { synthesizeTurn, transcribe, type TtsResult } from "@/lib/speech";
import { answerSideQuestion, driveTurn } from "@/lib/llm/brain";
import { getProfile } from "@/lib/llm/provider";
import { activeCount, event, limits, recordBargeIn, sweep } from "@/lib/calls/lifecycle";
import { callerTurn, startCall, type Brain, type Customer, type TurnResult } from "./engine";
import { getPlaybook } from "./store";
import type { Playbook, SessionState, Turn } from "./types";

export interface Spoken {
  text: string;
  parts: TurnResult["parts"];
  tts: TtsResult;
  mood: string;
  speed: number;
}

async function speak(pb: Playbook, r: TurnResult, voice?: string): Promise<Spoken> {
  const tts = await synthesizeTurn(r.parts, {
    speed: r.speed,
    mood: r.mood,
    voice: voice ?? pb.persona.voice,
    language: pb.persona.language,
    // Stream by default: the caller hears the first sentence in about a second instead of waiting
    // for the whole turn to be synthesized. PLAYBOOK_TTS=full returns base64 audio instead.
    stream: process.env.PLAYBOOK_TTS !== "full",
  });
  return { text: displayText(r.parts), parts: r.parts, tts, mood: r.mood, speed: r.speed };
}

const now = () => new Date().toISOString();

export class Busy extends Error {}

export async function startSession(playbookId: string, customer: Customer, opts: { voice?: string; channel?: string; connectionId?: string } = {}) {
  const pb = await getPlaybook(playbookId);
  if (!pb) return null;
  await sweep();
  if ((await activeCount()) >= limits().maxActive) throw new Busy(`all ${limits().maxActive} lines are busy`);
  const r = startCall(pb, { customer });
  const spoken = await speak(pb, r, opts.voice);
  const transcript: Turn[] = [{ role: "agent", text: spoken.text, at: now(), meta: { action: "start", step: r.state.step, latencyMs: spoken.tts.latencyMs } }];
  const [row] = await db
    .insert(playbookSessions)
    .values({
      playbookId: pb.id,
      playbookVersion: pb.version ?? 1,
      customer: { ...customer, ...(opts.voice ? { __voice: opts.voice } : {}) },
      state: r.state as unknown as Record<string, unknown>,
      transcript: transcript as unknown as Array<Record<string, unknown>>,
      outcome: r.done ? r.outcome : null,
      transferTo: r.transferTo ?? null,
      endedAt: r.done ? new Date() : null,
      status: r.done ? (r.transferTo ? "transferring" : "ended") : "active",
      channel: opts.channel ?? "api",
      connectionId: opts.connectionId ?? null,
      endedReason: r.done ? "completed" : null,
      events: [event("started", { channel: opts.channel ?? "api", playbook: pb.id, version: pb.version })],
    })
    .returning();
  return { session: row.id, playbook: { id: pb.id, name: pb.name, version: pb.version, agent: pb.persona.agent, language: pb.persona.language ?? "en" }, prompt: spoken, state: r.state, done: r.done };
}

export interface TurnInput {
  utterance?: string;
  audioBase64?: string;
  mime?: string;
  /** The caller cut the agent's last turn off (barge-in): how much of it played. */
  interrupted?: { playedMs?: number; totalMs?: number };
}

export async function sessionTurn(sessionId: number, input: TurnInput) {
  const [row] = await db.select().from(playbookSessions).where(eq(playbookSessions.id, sessionId)).limit(1);
  if (!row) return { status: 404 as const, body: { error: "session not found" } };
  if (row.endedAt || row.status === "ended") return { status: 409 as const, body: { error: `session ended (${row.outcome})` } };
  if (row.status === "on_hold") return { status: 409 as const, body: { error: "call is on hold" } };
  if (row.status === "transferring") return { status: 409 as const, body: { error: `call is being transferred to ${row.transferTo}` } };
  const pb = await getPlaybook(row.playbookId);
  if (!pb) return { status: 410 as const, body: { error: "playbook was deleted" } };
  const customer = row.customer as Customer;
  const voice = typeof customer.__voice === "string" ? (customer.__voice as string) : undefined;
  const state = row.state as unknown as SessionState;
  if (input.interrupted) {
    state.interrupted = true;
    await recordBargeIn(sessionId, { ...input.interrupted, source: row.channel });
  }

  // 1. hear (in the playbook's language)
  let said = input.utterance ?? "";
  let stt: Record<string, unknown> | null = null;
  if (input.audioBase64 && !said.trim()) {
    const step = pb.steps.find((s) => s.id === state.step);
    const lang = (pb.persona.language ?? "en").slice(0, 2);
    const YESNO: Record<string, string> = { en: "Yes. No. Yeah. Sure.", es: "Sí. No. Claro.", hi: "Haan. Nahi. Ji.", ur: "Haan. Nahi. Ji." };
    // A short answer gives Whisper little to go on; telling it what answers are likely stops it
    // from hallucinating a sentence out of a one-word "Sí".
    const hint =
      step?.slot === "choice" ? (step.options ?? []).map((o) => o.say ?? o.value).join(", ")
      : step?.slot === "yesno" || state.pendingConfirm ? YESNO[lang] ?? YESNO.en
      : undefined;
    const heard = await transcribe(input.audioBase64, input.mime ?? "audio/webm", undefined, { language: pb.persona.language, hint });
    stt = { provider: heard.provider, latencyMs: heard.latencyMs, language: heard.language };
    if (heard.provider === "mock") return { status: 502 as const, body: { error: heard.detail, retry: true } };
    said = heard.text ?? "";
  }

  // 2. never keep card numbers / PINs / SSNs, not even in the transcript
  const red = redactSensitive(said);
  said = red.text;

  // 3. what do they want + what does the playbook say
  const intent: IntentResult = said.trim() ? await classifyIntent(said.replace(/\[[^\]]+ removed\]/g, "").trim() || said) : keywordIntent("");
  const r = await callerTurn(pb, state, said, intent, { customer, brain: brainFor(pb, customer) });
  if (red.removed.length) r.parts.unshift({ role: "boundary", text: BOUNDARY_LINE });

  // 4. speak
  const spoken = await speak(pb, r, voice);
  const transcript = [...((row.transcript as unknown as Turn[]) ?? [])];
  transcript.push({ role: "caller", text: said || "—", at: now(), meta: { ...(stt ?? {}), intent: intent.intent, intentConfidence: intent.confidence, ...(red.removed.length ? { redacted: red.removed } : {}) } });
  transcript.push({ role: "agent", text: spoken.text, at: now(), meta: { ...r.trace, mood: r.mood, latencyMs: spoken.tts.latencyMs } });
  await db
    .update(playbookSessions)
    .set({
      state: r.state as unknown as Record<string, unknown>,
      transcript: transcript as unknown as Array<Record<string, unknown>>,
      outcome: r.done ? r.outcome : null,
      transferTo: r.transferTo ?? null,
      endedAt: r.done && !r.transferTo ? new Date() : null,
      status: r.done ? (r.transferTo ? "transferring" : "ended") : "active",
      endedReason: r.done && !r.transferTo ? "completed" : null,
      lastActivityAt: new Date(),
    })
    .where(eq(playbookSessions.id, sessionId));

  return {
    status: 200 as const,
    body: {
      heard: said,
      stt,
      intent,
      trace: r.trace,
      prompt: spoken,
      slots: r.state.slots,
      done: r.done,
      outcome: r.outcome ?? null,
      transferTo: r.transferTo ?? null,
    },
  };
}

export async function getSession(sessionId: number) {
  const [row] = await db.select().from(playbookSessions).where(eq(playbookSessions.id, sessionId)).limit(1);
  return row ?? null;
}

/** LLM hooks for this playbook, or none (llm off / no provider configured: the playbook runs on its data). */
function brainFor(pb: Playbook, customer: Customer): Brain | undefined {
  if (!pb.llm || pb.llm.mode === "off" || !getProfile(pb.llm.profile)) return undefined;
  const clean = Object.fromEntries(Object.entries(customer).filter(([k]) => !k.startsWith("__")));
  return {
    side: (said, st, ranked, q) => answerSideQuestion(pb, st, said, clean, ranked, q),
    drive: pb.llm.mode === "drive" ? (said, st, ranked) => driveTurn(pb, st, said, clean, ranked) : undefined,
  };
}
