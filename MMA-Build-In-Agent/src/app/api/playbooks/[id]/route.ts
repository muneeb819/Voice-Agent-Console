/* GET /api/playbooks/:id   the full playbook JSON
 * DELETE /api/playbooks/:id */
import { deletePlaybook, getPlaybook } from "@/lib/playbook/store";
import { validatePlaybook } from "@/lib/playbook/validate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const pb = await getPlaybook((await ctx.params).id);
  if (!pb) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json({ playbook: pb, check: validatePlaybook(pb) });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const ok = await deletePlaybook((await ctx.params).id);
  return ok ? Response.json({ ok: true }) : Response.json({ error: "not found" }, { status: 404 });
}
