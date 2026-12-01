/* POST /api/playbooks/:id/prerender  { voice: "clone:<id>" }   generate the playbook's fixed lines in a
 *   cloned voice ahead of time (runs in the background on the speech service)
 * GET  /api/playbooks/:id/prerender?voice=clone:<id>            progress */
import { getPlaybook } from "@/lib/playbook/store";
import { prerender, prerenderStatus } from "@/lib/playbook/prerender";

export const dynamic = "force-dynamic";

const VOICE = /^clone:[0-9a-f]{32}$/;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const pb = await getPlaybook((await ctx.params).id);
  if (!pb) return Response.json({ error: "playbook not found" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { voice?: string };
  const voice = body.voice ?? pb.persona.voice ?? "";
  if (!VOICE.test(voice)) return Response.json({ error: "voice must be clone:<32 hex id>" }, { status: 400 });
  const r = await prerender(pb, voice);
  return r.ok ? Response.json(r, { status: 202 }) : Response.json({ error: r.error }, { status: r.status });
}

export async function GET(req: Request) {
  const voice = new URL(req.url).searchParams.get("voice") ?? "";
  if (!VOICE.test(voice)) return Response.json({ error: "voice must be clone:<32 hex id>" }, { status: 400 });
  const r = await prerenderStatus(voice);
  return Response.json(r.body, { status: r.status });
}
