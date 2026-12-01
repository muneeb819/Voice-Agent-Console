/* Pre-render a playbook's fixed lines in a cloned voice.
 *
 * Cloned voices are slow to generate on CPU (tens of seconds per sentence on 2 cores; about real
 * time on a GPU), but most of what a playbook says never changes. Every fixed sentence is sent to
 * the speech service once (POST /v1/voices/:id/prerender), which caches it per voice and language;
 * at call time those sentences play instantly and only lines with names, amounts or dates are
 * generated live. Sentences are prepared exactly as the voice layer will send them (same sentence
 * split, same spoken formatting), so the cache keys match.
 */
import { builtinLines } from "@/lib/conversation/empathy";
import { BOUNDARY_LINE } from "@/lib/conversation/redact";
import { sentences } from "@/lib/voice/delivery";
import { toSpokenText } from "@/lib/voice/spoken";
import { fill, newState } from "./engine";
import type { Playbook } from "./types";

const DYNAMIC = /\{(customer|slots|value|availability)\b/;
const ENGINE_LINES = ["Sorry, let me ask that again.", "Sorry, I didn't quite get that.", "No problem, let's try it this way.", "Okay, my mistake.", "No problem at all, I understand.", "Sure."];
const DEFAULT_BRIDGES = ["Now,", "Coming back to it,", "So,", "Okay,"];

export function fixedSentences(pb: Playbook): { sentences: string[]; dynamicLines: number } {
  const english = !pb.persona.language || pb.persona.language.toLowerCase().startsWith("en");
  const st = newState(pb);
  const ctx = { customer: {} };
  const lines: string[] = [];
  let dynamicLines = 0;
  const add = (t?: string) => {
    if (!t) return;
    if (DYNAMIC.test(t)) dynamicLines++;
    // Sentence by sentence: "Hi {customer.first_name}, ..." is live, the sentences after it are fixed.
    for (const s of sentences(t)) if (!DYNAMIC.test(s)) lines.push(fill(pb, st, ctx, s));
  };
  add(pb.opening);
  const bridges = pb.messages.bridge?.length ? pb.messages.bridge : DEFAULT_BRIDGES;
  for (const s of pb.steps) {
    [s.say, s.ask, s.reask, s.confirm].forEach(add);
    const q = s.reask ?? s.ask;
    if (s.type === "ask" && q && !DYNAMIC.test(q)) {
      const filled = fill(pb, st, ctx, q);
      const lowered = filled.replace(/^([¿¡]?)(\p{Lu})(?!\p{Lu})/u, (_m, mark: string, c: string) => `${mark}${c.toLowerCase()}`);
      for (const b of bridges) lines.push(`${b} ${/^I\b/.test(filled) ? filled : lowered}`);
    }
  }
  for (const f of pb.faq ?? []) add(f.a);
  for (const o of pb.objections ?? []) add(o.say);
  Object.values(pb.messages).forEach((v) => (typeof v === "string" ? add(v) : undefined));
  const ph = pb.phrases;
  if (ph) {
    [...(ph.acks ?? []), ...(ph.notUnderstood ?? []), ph.mistake, ph.cutOff, ph.respectNo, ...Object.values(ph.empathy ?? {}).flat()].forEach((t) => add(t ?? undefined));
  }
  if (english) {
    [...builtinLines(), ...ENGINE_LINES, BOUNDARY_LINE].forEach(add);
    if (!ph?.respectNo) add(`No problem at all, I understand. ${pb.messages.goodbye}`);
  }
  const out = new Set<string>();
  for (const l of lines) for (const s of sentences(l)) out.add((english ? toSpokenText(s) : s).replace(/\s+/g, " ").trim());
  return { sentences: [...out].filter(Boolean), dynamicLines };
}

function base() {
  return (process.env.SPEECH_SERVICE_URL ?? "").trim().replace(/\/+$/, "");
}
function auth(): Record<string, string> {
  return process.env.SPEECH_API_KEY ? { Authorization: `Bearer ${process.env.SPEECH_API_KEY}` } : {};
}

export async function prerender(pb: Playbook, voice: string) {
  if (!voice.startsWith("clone:")) return { ok: false as const, status: 400, error: "pre-rendering is for cloned voices (clone:<id>); stock voices are fast enough live" };
  if (!base()) return { ok: false as const, status: 503, error: "SPEECH_SERVICE_URL is not set" };
  const { sentences: list, dynamicLines } = fixedSentences(pb);
  const language = (pb.persona.language ?? "en").slice(0, 2);
  const res = await fetch(`${base()}/v1/voices/${encodeURIComponent(voice)}/prerender`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth() },
    body: JSON.stringify({ texts: list, language }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) return { ok: false as const, status: res.status, error: String(body.detail ?? body.error ?? `speech service ${res.status}`) };
  return { ok: true as const, language, sentences: list.length, dynamicLines, ...body };
}

export async function prerenderStatus(voice: string) {
  const res = await fetch(`${base()}/v1/voices/${encodeURIComponent(voice)}/prerender`, { headers: auth(), signal: AbortSignal.timeout(10_000), cache: "no-store" });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
