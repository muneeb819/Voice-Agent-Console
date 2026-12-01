/* GET /api/playbook-sessions?status=live|ended|all&limit=50   calls, newest first (timeouts applied first) */
import { desc, inArray } from "drizzle-orm";
import { db } from "@/db";
import { playbookSessions } from "@/db/schema";
import { limits, sweep } from "@/lib/calls/lifecycle";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? "live";
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));
  const swept = await sweep();
  const filter = status === "live" ? ["connecting", "active", "on_hold", "transferring"] : status === "ended" ? ["ended"] : null;
  const q = db
    .select({
      id: playbookSessions.id,
      playbookId: playbookSessions.playbookId,
      status: playbookSessions.status,
      channel: playbookSessions.channel,
      outcome: playbookSessions.outcome,
      transferTo: playbookSessions.transferTo,
      startedAt: playbookSessions.startedAt,
      lastActivityAt: playbookSessions.lastActivityAt,
      endedAt: playbookSessions.endedAt,
      endedReason: playbookSessions.endedReason,
    })
    .from(playbookSessions)
    .orderBy(desc(playbookSessions.startedAt))
    .limit(limit);
  const rows = filter ? await q.where(inArray(playbookSessions.status, filter)) : await q;
  return Response.json({ sessions: rows, limits: limits(), swept });
}
