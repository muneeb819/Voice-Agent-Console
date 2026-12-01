/* GET  /api/playbooks          list playbooks (examples from /playbooks are loaded on first use)
 * POST /api/playbooks          create or update one (validated; returns errors/warnings) */
import { listPlaybooks, savePlaybook } from "@/lib/playbook/store";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ playbooks: await listPlaybooks() });
}

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "body must be JSON" }, { status: 400 });
  }
  const r = await savePlaybook(body);
  if (!r.check.ok) return Response.json({ error: "playbook has errors", errors: r.check.errors, warnings: r.check.warnings }, { status: 422 });
  return Response.json({ ok: true, id: r.playbook!.id, version: r.playbook!.version, warnings: r.check.warnings, embeddings: r.embeddings ? "ready" : "word matching only (speech service embeddings unavailable)" }, { status: 201 });
}
