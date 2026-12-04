/* GET /api/playbook-sessions/:sid   transcript, slots, outcome */
import { getSession } from "@/lib/playbook/run";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ sid: string }> }) {
  const s = await getSession(Number((await ctx.params).sid));
  if (!s) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json({ session: s });
}
