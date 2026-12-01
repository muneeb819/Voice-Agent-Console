import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { callEvents, calls, destinations, dispositions } from "@/db/schema";
import { synthesize } from "@/lib/speech";

export const dynamic = "force-dynamic";

/** Operator or caller ends the line early — a disposition is always minted. */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const id = Number((await ctx.params).id);
  const body = (await req.json().catch(() => ({}))) as {
    code?: string;
    reason?: string;
  };

  const [call] = await db.select().from(calls).where(eq(calls.id, id)).limit(1);
  if (!call) return Response.json({ error: "not found" }, { status: 404 });
  if (call.state === "transferred" || call.state === "disposed") {
    return Response.json({ error: "call already dispositioned" }, { status: 409 });
  }

  const allDisps = await db.select().from(dispositions);
  const disposition =
    allDisps.find((d) => d.code === body.code) ??
    allDisps.find((d) => d.code === "HUP-ABN")!;
  const [destination] = disposition.destinationId
    ? await db
        .select()
        .from(destinations)
        .where(eq(destinations.id, disposition.destinationId))
        .limit(1)
    : [];

  const closing = await synthesize(
    disposition.kind === "transfer"
      ? "Thanks for your patience. I'm connecting you now. It'll take just a few seconds."
      : "Thanks for calling Meridian Credit Union. I'll end the call now. Goodbye.",
    { speed: 0.94 },
  );

  const now = new Date();
  const events = await db
    .insert(callEvents)
    .values([
      {
        callId: id,
        role: "system",
        kind: disposition.kind === "transfer" ? "transfer" : "hangup",
        text: body.reason
          ? `${disposition.kind === "transfer" ? "TRANSFER" : "DISPOSITION"} ${disposition.code} · ${disposition.label} · ${body.reason}`
          : `DISPOSITION ${disposition.code} · ${disposition.label} · call released`,
        meta: { code: disposition.code, manual: true },
      },
      {
        callId: id,
        role: "agent",
        kind: "tts",
        text: closing.text,
        meta: { provider: closing.provider, latencyMs: closing.latencyMs },
      },
    ])
    .returning();

  const [updated] = await db
    .update(calls)
    .set({
      state: disposition.kind === "transfer" ? "transferred" : "disposed",
      verdict: disposition.kind === "transfer" ? "verified" : "unverified",
      dispositionCode: disposition.code,
      destinationId: destination?.id ?? null,
      endedAt: now,
      durationMs: now.getTime() - call.startedAt.getTime(),
    })
    .where(eq(calls.id, id))
    .returning();

  const all = await db
    .select()
    .from(callEvents)
    .where(eq(callEvents.callId, id))
    .orderBy(asc(callEvents.at), asc(callEvents.id));

  return Response.json({
    call: updated,
    events: all,
    prompt: { ...closing },
    disposition,
    destination: destination ?? null,
    verdict: updated.verdict,
  });
}
