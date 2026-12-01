import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { callEvents, calls, flows, members, questions } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { synthesize } from "@/lib/speech";
import { getAgentName } from "@/lib/settings";

export const dynamic = "force-dynamic";

/**
 * SIP trunk / CPaaS inbound webhook.
 * Point your trunk's "call established" HTTP callback here:
 *
 *   curl -X POST https://your-host/api/webhooks/inbound \
 *     -H 'content-type: application/json' \
 *     -H 'x-patchbay-token: $PATCHBAY_WEBHOOK_SECRET' \
 *     -d '{"from":"+14155550188","to":"+14155550142","callId":"CAMP-88213","trunk":"meridian-pstn-01"}'
 *
 * The caller is screen-popped against the member roster, an OTP is minted and
 * the opening prompt is synthesized with your TTS; the console then picks the
 * call up on the verification ladder.
 */
export async function POST(req: Request) {
  const agentName = await getAgentName();
  await ensureSeeded();

  const secret = process.env.PATCHBAY_WEBHOOK_SECRET;
  const provided =
    req.headers.get("x-patchbay-token") ??
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (secret && provided !== secret) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    from?: string;
    to?: string;
    callId?: string;
    trunk?: string;
    direction?: string;
  };
  if (!body.from) {
    return Response.json({ error: "from is required" }, { status: 400 });
  }

  const [flow] = await db.select().from(flows).limit(1);
  const roster = await db.select().from(members).orderBy(members.id);
  const digits = (s: string) => (s.match(/\d/g) ?? []).join("");
  const tail = digits(body.from).slice(-10);
  const member =
    roster.find((m) => digits(m.phone).slice(-10) === tail) ??
    (roster.length
      ? roster[Number(digits(body.from).slice(-3) || "0") % roster.length]
      : null);

  const [call] = await db
    .insert(calls)
    .values({
      flowId: flow.id,
      callerNumber: body.from,
      callerName: member?.name ?? null,
      memberId: member?.id ?? null,
      source: "webhook",
      state: "verifying",
      step: 0,
      attempts: 0,
      otp: String(Math.floor(100000 + Math.random() * 900000)),
      verdict: "pending",
      meta: {
        trunk: body.trunk ?? "unknown-trunk",
        remoteCallId: body.callId ?? null,
        calledNumber: body.to ?? null,
        direction: body.direction ?? "inbound",
      },
    })
    .returning();

  const ladder = await db
    .select()
    .from(questions)
    .where(eq(questions.flowId, flow.id))
    .orderBy(asc(questions.sortOrder));
  const first = ladder[0] ?? null;

  const opening = await synthesize(flow.openingPrompt);
  const followUp = first ? await synthesize(first.prompt) : null;

  const rows: (typeof callEvents.$inferInsert)[] = [
    {
      callId: call.id,
      role: "system",
      kind: "ring",
      text: `Inbound webhook · ${body.from} → ${body.to ?? flow.lineNumber} · trunk ${
        body.trunk ?? "unknown-trunk"
      } · ${body.callId ?? "no remote id"} · screen pop ${member?.memberNo ?? "NO MATCH"}`,
      meta: { trunk: body.trunk ?? "unknown-trunk", remoteCallId: body.callId ?? null },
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
  await db.insert(callEvents).values(rows);

  return Response.json({
    ok: true,
    call,
    member,
    prompt: { ...opening, text: flow.openingPrompt },
    followUp: followUp ? { ...followUp, text: first.prompt } : null,
    question: first ? { ...first, attempt: 1 } : null,
    next: `/api/calls/${call.id}/turn`,
  });
}
