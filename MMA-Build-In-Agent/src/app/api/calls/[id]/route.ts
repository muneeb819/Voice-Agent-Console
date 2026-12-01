import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { callEvents, calls, destinations, members } from "@/db/schema";
import { synthesize } from "@/lib/speech";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const id = Number((await ctx.params).id);
  const [call] = await db.select().from(calls).where(eq(calls.id, id)).limit(1);
  if (!call) return Response.json({ error: "not found" }, { status: 404 });

  const events = await db
    .select()
    .from(callEvents)
    .where(eq(callEvents.callId, id))
    .orderBy(asc(callEvents.at), asc(callEvents.id));

  const [member] = call.memberId
    ? await db.select().from(members).where(eq(members.id, call.memberId)).limit(1)
    : [];

  const [destination] = call.destinationId
    ? await db
        .select()
        .from(destinations)
        .where(eq(destinations.id, call.destinationId))
        .limit(1)
    : [];

  return Response.json({ call, events, member: member ?? null, destination: destination ?? null });
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const id = Number((await ctx.params).id);
  await db.delete(callEvents).where(eq(callEvents.callId, id));
  await db.delete(calls).where(eq(calls.id, id));
  return Response.json({ ok: true });
}
