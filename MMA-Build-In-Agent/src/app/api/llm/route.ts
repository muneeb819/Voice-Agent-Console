/* GET  /api/llm                          configured LLM profiles (no keys)
 * POST /api/llm  { profile?, model?, prompt? }   send one test prompt, return reply + latency */
import { chat, describeProfiles, getProfile, LlmError } from "@/lib/llm/provider";

export const dynamic = "force-dynamic";

export async function GET() {
  const list = describeProfiles();
  return Response.json({ enabled: list.length > 0, profiles: list });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { profile?: string; model?: string; prompt?: string };
  const p = getProfile(body.profile);
  if (!p) return Response.json({ error: "no such LLM profile (set LLM_PROVIDER / LLM_MODEL or LLM_PROFILES)" }, { status: 404 });
  try {
    const r = await chat(p, [{ role: "user", content: (body.prompt ?? "Say hello in five words.").slice(0, 2000) }], { maxTokens: 60, model: body.model });
    return Response.json({ ok: true, profile: r.profile, model: r.model, latencyMs: r.latencyMs, reply: r.text });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof LlmError ? e.message : String(e) }, { status: 502 });
  }
}
