import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { flows, members, questions } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { PERSONA } from "@/lib/persona";
import { speechStatus } from "@/lib/speech";
import { gate, lintScript, pronunciationItems, renderPronunciation, scriptLines } from "@/lib/voice/eval";

export const dynamic = "force-dynamic";

/**
 * Voice & script QA (persona-clone-eval skill).
 *   GET /api/voice/eval            JSON: findings, pronunciation clips (base64 audio), go-live gate
 *   GET /api/voice/eval?format=md  Markdown report (no audio)
 *   GET /api/voice/eval?audio=0    skip TTS rendering (lint only)
 */
export async function GET(req: Request) {
  await ensureSeeded();
  const url = new URL(req.url);
  const [flow] = await db.select().from(flows).limit(1);
  const qs = await db.select().from(questions).where(eq(questions.flowId, flow.id)).orderBy(asc(questions.sortOrder));
  const roster = await db.select().from(members);

  const lines = scriptLines(flow, qs);
  const findings = lintScript(lines, roster);
  const product = roster[0]?.product ?? "checking";
  const pron = url.searchParams.get("audio") === "0" ? [] : await renderPronunciation(pronunciationItems(flow.lineNumber, product));
  const verdict = gate(findings, pron.length ? pron : [{ provider: "custom", latencyMs: 0 }]);

  if (url.searchParams.get("format") === "md") {
    const s = speechStatus();
    const md = [
      `# Voice & script QA — ${flow.name}`,
      "",
      `Persona **${PERSONA.name}**, ${PERSONA.role}. Voice \`${s.voice || "default"}\` (${s.mode}), language ${s.language}.`,
      "",
      `**Go-live gate (automated part): ${verdict.pass ? "PASS" : "NOT YET"}** — ${verdict.critical} critical, ${verdict.fixes} to fix, TTS ${
        verdict.ttsOk ? "ok" : "falling back to the browser voice"
      }, TTS latency p50 ${verdict.ttsLatencyMs.p50} ms / max ${verdict.ttsLatencyMs.max} ms.`,
      "",
      "## Findings",
      "",
      findings.length ? "| Severity | Line | Check | Detail |\n|---|---|---|---|" : "_No findings._",
      ...findings.map((f) => `| ${f.severity} | ${f.line} | ${f.check} | ${f.detail.replace(/\|/g, "/")} |`),
      "",
      "## Pronunciation test list",
      "",
      "| Item | Written | Sent to TTS as | TTS | ms |\n|---|---|---|---|---|",
      ...pron.map((p) => `| ${p.item} | ${p.display} | ${p.spoken} | ${p.provider} | ${p.latencyMs} |`),
      "",
      "## Script as spoken",
      "",
      ...lines.map((l) => `- **${l.id}**: ${l.text}`),
      "",
      "## Still to do by ear (not automatable)",
      "",
      ...verdict.stillManual.map((m) => `- [ ] ${m}`),
      "",
    ].join("\n");
    return new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8" } });
  }

  return Response.json({ persona: PERSONA, findings, pronunciation: pron, gate: verdict, lines });
}
