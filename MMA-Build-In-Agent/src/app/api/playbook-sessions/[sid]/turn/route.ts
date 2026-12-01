/* POST /api/playbook-sessions/:sid/turn   one caller turn
 * body: { audioBase64, mime } (speech) or { utterance } (typed / already transcribed)
 *       interrupted?: { playedMs, totalMs }   the caller cut off the agent's last turn (barge-in) */
import { sessionTurn } from "@/lib/playbook/run";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ sid: string }> }) {
  const body = (await req.json().catch(() => null)) as { utterance?: string; audioBase64?: string; mime?: string; interrupted?: { playedMs?: number; totalMs?: number } } | null;
  if (!body || (!body.utterance && !body.audioBase64 && body.utterance !== "")) return Response.json({ error: "send audioBase64 or utterance" }, { status: 400 });
  if (body.audioBase64 && body.audioBase64.length > 14_000_000) return Response.json({ error: "audio too large (10 MB max)" }, { status: 413 });
  const r = await sessionTurn(Number((await ctx.params).sid), {
    utterance: body.utterance?.slice(0, 2000),
    audioBase64: body.audioBase64,
    mime: body.mime,
    interrupted: body.interrupted && typeof body.interrupted === "object" ? { playedMs: Number(body.interrupted.playedMs) || 0, totalMs: Number(body.interrupted.totalMs) || 0 } : undefined,
  });
  return Response.json(r.body, { status: r.status });
}
