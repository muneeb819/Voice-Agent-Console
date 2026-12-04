import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  calls,
  destinations,
  dispositions,
  flows,
  members,
  questions,
} from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { speechStatus } from "@/lib/speech";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureSeeded();

    const [flow] = await db.select().from(flows).limit(1);
    const qs = await db
      .select()
      .from(questions)
      .where(eq(questions.flowId, flow.id))
      .orderBy(questions.sortOrder);
    const dests = await db.select().from(destinations).orderBy(destinations.priority);
    const disps = await db.select().from(dispositions).orderBy(dispositions.code);
    const roster = await db.select().from(members).orderBy(members.name);
    const recent = await db
      .select()
      .from(calls)
      .orderBy(desc(calls.startedAt))
      .limit(24);

    return Response.json({
      flow,
      questions: qs,
      destinations: dests,
      dispositions: disps,
      members: roster,
      calls: recent,
      speech: speechStatus(),
    });
  } catch (err) {
    console.error("board", err);
    return Response.json({ error: "board unavailable" }, { status: 500 });
  }
}
