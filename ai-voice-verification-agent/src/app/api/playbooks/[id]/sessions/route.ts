/* POST /api/playbooks/:id/sessions   start a call on this playbook
 * body: { customer?: { first_name, ...any fields the playbook uses }, voice?: "af_heart" | "clone:<id>" }
 * -> { session, prompt: { text, tts: { audio (base64 mp3) } } } */
import { startSession } from "@/lib/playbook/run";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const body = (await req.json().catch(() => ({}))) as { customer?: Record<string, string | number>; voice?: string };
  const voice = typeof body.voice === "string" && /^(clone:[\w-]{1,64}|[a-z]{2}_[a-z]{2,20})$/.test(body.voice) ? body.voice : undefined;
  if (body.voice && !voice) return Response.json({ error: "voice must be a stock voice id (af_heart) or clone:<id>" }, { status: 400 });
  const r = await startSession((await ctx.params).id, body.customer ?? {}, { voice });
  if (!r) return Response.json({ error: "playbook not found" }, { status: 404 });
  return Response.json(r, { status: 201 });
}
