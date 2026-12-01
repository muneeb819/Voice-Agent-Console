import { QUESTION_SCRIPT } from "@/lib/persona";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { flows, questions } from "@/db/schema";

export const dynamic = "force-dynamic";

type Body = {
  id?: number;
  flowId?: number;
  label?: string;
  kind?: string;
  prompt?: string;
  retryPrompt?: string;
  required?: boolean;
  maxAttempts?: number;
  direction?: "up" | "down";
};

async function firstFlow() {
  const [flow] = await db.select().from(flows).limit(1);
  return flow;
}

export async function POST(req: Request) {
  const body = (await req.json()) as Body;
  const flow = await firstFlow();
  if (!flow) return Response.json({ error: "no flow" }, { status: 400 });

  const [last] = await db
    .select({ sortOrder: questions.sortOrder })
    .from(questions)
    .where(eq(questions.flowId, flow.id))
    .orderBy(asc(questions.sortOrder))
    .limit(1)
    .then((r) => [r[r.length - 1]]);

  const [row] = await db
    .insert(questions)
    .values({
      flowId: flow.id,
      sortOrder: (last?.sortOrder ?? 0) + 1,
      label: (body.label ?? "NEW CHECK").toUpperCase(),
      kind: body.kind ?? "text",
      prompt: body.prompt ?? QUESTION_SCRIPT[body.kind ?? "text"]?.prompt ?? "One more quick one. Which branch do you usually visit?",
      retryPrompt:
        body.retryPrompt ??
        QUESTION_SCRIPT[body.kind ?? "text"]?.retryPrompt ??
        "Sorry, I didn't catch that. Which branch do you usually go to?",
      required: body.required ?? true,
      maxAttempts: body.maxAttempts ?? 2,
    })
    .returning();

  return Response.json({ question: row });
}

export async function PATCH(req: Request) {
  const body = (await req.json()) as Body;
  if (!body.id) return Response.json({ error: "id required" }, { status: 400 });

  if (body.direction) {
    const flow = await firstFlow();
    const all = await db
      .select()
      .from(questions)
      .where(eq(questions.flowId, flow.id))
      .orderBy(questions.sortOrder);
    const idx = all.findIndex((q) => q.id === body.id);
    const swap = body.direction === "up" ? idx - 1 : idx + 1;
    if (idx >= 0 && swap >= 0 && swap < all.length) {
      await db
        .update(questions)
        .set({ sortOrder: all[swap].sortOrder })
        .where(eq(questions.id, all[idx].id));
      await db
        .update(questions)
        .set({ sortOrder: all[idx].sortOrder })
        .where(eq(questions.id, all[swap].id));
    }
    const after = await db.select().from(questions).orderBy(questions.sortOrder);
    return Response.json({ questions: after });
  }

  const patch: Partial<typeof questions.$inferInsert> = {};
  if (body.label !== undefined) patch.label = body.label.toUpperCase();
  if (body.kind !== undefined) patch.kind = body.kind;
  if (body.prompt !== undefined) patch.prompt = body.prompt;
  if (body.retryPrompt !== undefined) patch.retryPrompt = body.retryPrompt;
  if (body.required !== undefined) patch.required = body.required;
  if (body.maxAttempts !== undefined) patch.maxAttempts = body.maxAttempts;

  const [row] = await db
    .update(questions)
    .set(patch)
    .where(eq(questions.id, body.id))
    .returning();

  return Response.json({ question: row });
}

export async function DELETE(req: Request) {
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!id) return Response.json({ error: "id required" }, { status: 400 });
  await db.delete(questions).where(and(eq(questions.id, id)));
  return Response.json({ ok: true });
}
