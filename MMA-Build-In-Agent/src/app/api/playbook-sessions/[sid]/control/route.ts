/* POST /api/playbook-sessions/:sid/control  { action: "answer"|"hold"|"resume"|"transfer"|"hangup", to?, reason? }
 * Session lifecycle control (src/lib/calls/lifecycle.ts). Illegal transitions answer 409. */
import { control, type CallAction } from "@/lib/calls/lifecycle";

export const dynamic = "force-dynamic";

const ACTIONS: CallAction[] = ["answer", "hold", "resume", "transfer", "hangup"];

export async function POST(req: Request, ctx: { params: Promise<{ sid: string }> }) {
  const body = (await req.json().catch(() => ({}))) as { action?: string; to?: string; reason?: string; by?: string };
  if (!ACTIONS.includes(body.action as CallAction)) return Response.json({ error: `action must be one of ${ACTIONS.join(", ")}` }, { status: 400 });
  const clean = (v?: string) => (typeof v === "string" ? v.slice(0, 60).replace(/[^\w .:-]/g, "") : undefined);
  const r = await control(Number((await ctx.params).sid), body.action as CallAction, { to: clean(body.to), reason: clean(body.reason), by: clean(body.by) });
  return r.ok ? Response.json({ status: r.status }) : Response.json({ error: r.error }, { status: r.status });
}
