import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { callEvents, calls, destinations, flows, members, questions } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { synthesize, synthesizeTurn } from "@/lib/speech";
import { getAgentName } from "@/lib/settings";

export const dynamic = "force-dynamic";

const otp = () => String(Math.floor(100000 + Math.random() * 900000));

function digitsOf(s: string) {
  return (s.match(/\d/g) ?? []).join("");
}

export async function GET() {
  await ensureSeeded();
  const rows = await db.select().from(calls).orderBy(desc(calls.startedAt)).limit(40);
  return Response.json({ calls: rows });
}

/** Answer the line: create a call, screen-pop the dossier, speak the opening prompt. */
export async function POST(req: Request) {
  const agentName = await getAgentName();
  await ensureSeeded();
  const body = (await req.json().catch(() => ({}))) as {
    from?: string;
    name?: string | null;
    memberId?: number;
    source?: string;
  };

  const [flow] = await db.select().from(flows).limit(1);
  const roster = await db.select().from(members).orderBy(members.id);

  // Screen pop: match the calling number to a dossier, else hash into the roster.
  let member =
    roster.find((m) => digitsOf(m.phone) === digitsOf(body.from ?? "")) ?? null;
  if (!member && body.memberId) {
    member = roster.find((m) => m.id === body.memberId) ?? null;
  }
  if (!member && roster.length) {
    const seedNum = digitsOf(body.from ?? "0").slice(-3) || "7";
    member = roster[Number(seedNum) % roster.length];
  }

  const from = body.from ?? member?.phone ?? "+1 (415) 555-0000";

  const [call] = await db
    .insert(calls)
    .values({
      flowId: flow.id,
      callerNumber: from,
      callerName: body.name ?? member?.name ?? null,
      memberId: member?.id ?? null,
      source: body.source ?? "simulator",
      state: "ringing",
      step: 0,
      attempts: 0,
      otp: otp(),
      verdict: "pending",
      meta: { trunk: "meridian-pstn-01", agent: agentName },
    })
    .returning();

  const ladder = await db
    .select()
    .from(questions)
    .where(eq(questions.flowId, flow.id))
    .orderBy(questions.sortOrder);
  const first = ladder[0] ?? null;

  const opening = await synthesizeTurn([{ text: flow.openingPrompt, role: "body" }]);
  const followUp = first ? await synthesizeTurn([{ text: first.prompt, role: "body" }]) : null;

  const rows: (typeof callEvents.$inferInsert)[] = [
    {
      callId: call.id,
      role: "system",
      kind: "ring",
      text: `Inbound leg offered from ${from} · SIP trunk meridian-pstn-01 · screen pop ${
        member ? member.memberNo : "NO MATCH"
      }`,
      meta: { trunk: "meridian-pstn-01" },
    },
    {
      callId: call.id,
      role: "system",
      kind: "answer",
      text: `Answered by ${agentName} · ${flow.lineName} · verification ladder engaged`,
    },
    {
      callId: call.id,
      role: "agent",
      kind: "tts",
      text: flow.openingPrompt,
      meta: { provider: opening.provider, latencyMs: opening.latencyMs },
    },
  ];
  if (first && followUp) {
    rows.push({
      callId: call.id,
      role: "agent",
      kind: "tts",
      text: first.prompt,
      meta: { provider: followUp.provider, latencyMs: followUp.latencyMs },
    });
  }

  const events = await db.insert(callEvents).values(rows).returning();

  const updated = await db
    .update(calls)
    .set({ state: "verifying" })
    .where(eq(calls.id, call.id))
    .returning();

  const dests = await db.select().from(destinations).orderBy(destinations.priority);

  return Response.json({
    call: { ...updated[0] },
    events,
    member,
    prompt: { ...opening, text: flow.openingPrompt },
    followUp: followUp ? { ...followUp, text: first.prompt } : null,
    question: first ? { ...first, attempt: 1 } : null,
    destinations: dests,
  });
}
