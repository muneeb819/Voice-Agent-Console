import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  callEvents,
  calls,
  destinations,
  dispositions,
  flows,
  members,
  questions,
} from "@/db/schema";
import { FLOW_SCRIPT, LEGACY_DEFAULTS, PREVIOUS_DEFAULTS, QUESTION_SCRIPT } from "@/lib/persona";

const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000);

let pending: Promise<void> | null = null;

/** Idempotent bootstrap — runs once, on first read of the console. */
export function ensureSeeded(): Promise<void> {
  const g = globalThis as typeof globalThis & { __patchbaySeed?: Promise<void> };
  if (!pending) {
    pending = g.__patchbaySeed ?? seed().then(upgradeScript);
    g.__patchbaySeed = pending;
  }
  return pending;
}

async function seed(): Promise<void> {
  const existing = await db.select({ n: count() }).from(flows);
  if (Number(existing[0]?.n ?? 0) > 0) return;

  const [flow] = await db
    .insert(flows)
    .values({
      name: "Meridian Credit Union — Inbound Member Services",
      lineName: "MEMBER SERVICES",
      lineNumber: "+1 (415) 555-0142 · ext 4100",
      ...FLOW_SCRIPT,
    })
    .returning();

  await db.insert(questions).values([
    {
      flowId: flow.id,
      sortOrder: 1,
      label: "PRIMARY MEMBER CONFIRMATION",
      kind: "confirm",
      prompt: QUESTION_SCRIPT.confirm.prompt,
      retryPrompt: QUESTION_SCRIPT.confirm.retryPrompt,
      required: true,
      maxAttempts: 2,
    },
    {
      flowId: flow.id,
      sortOrder: 2,
      label: "DATE OF BIRTH",
      kind: "dob",
      prompt: QUESTION_SCRIPT.dob.prompt,
      retryPrompt: QUESTION_SCRIPT.dob.retryPrompt,
      required: true,
      maxAttempts: 2,
    },
    {
      flowId: flow.id,
      sortOrder: 3,
      label: "MEMBER NUMBER · LAST FOUR",
      kind: "last4",
      prompt: QUESTION_SCRIPT.last4.prompt,
      retryPrompt: QUESTION_SCRIPT.last4.retryPrompt,
      required: true,
      maxAttempts: 2,
    },
    {
      flowId: flow.id,
      sortOrder: 4,
      label: "ONE-TIME CODE",
      kind: "otp",
      prompt: QUESTION_SCRIPT.otp.prompt,
      retryPrompt: QUESTION_SCRIPT.otp.retryPrompt,
      required: true,
      maxAttempts: 2,
    },
  ]);

  const dest = await db
    .insert(destinations)
    .values([
      { code: "TIER1", jack: "A1", name: "Tier 1 Member Services", group: "MEMBER SERVICES", extension: "4100", priority: 10, enabled: true },
      { code: "SUPV", jack: "B5", name: "Supervisor Desk", group: "ESCALATION", extension: "4900", priority: 20, enabled: true },
      { code: "FRAUD", jack: "A4", name: "Fraud & Disputes", group: "RISK", extension: "4420", priority: 30, enabled: true },
      { code: "COLL", jack: "B2", name: "Collections", group: "RECOVERY", extension: "4610", priority: 40, enabled: false },
    ])
    .returning();

  const byCode = Object.fromEntries(dest.map((d) => [d.code, d.id]));

  await db.insert(dispositions).values([
    { code: "XFER-VER", label: "VERIFIED — ROUTED", kind: "transfer", destinationId: byCode.TIER1, note: "Every required question passed at or above threshold. Call patched to the highest priority destination." },
    { code: "XFER-FRD", label: "RISK FLAG — ESCALATED", kind: "transfer", destinationId: byCode.FRAUD, note: "Identity cleared but the account carries a risk flag. Escalated to Risk before any servicing." },
    { code: "HUP-NV01", label: "IDENTITY NOT CONFIRMED", kind: "hangup", destinationId: null, note: "A required non-code question failed after the attempt limit. Call disposed, no transfer offered." },
    { code: "HUP-NV02", label: "ONE-TIME CODE FAILED", kind: "hangup", destinationId: null, note: "Six digit code mismatch or expiry after the attempt limit." },
    { code: "HUP-ABN", label: "CALLER ABANDONED", kind: "hangup", destinationId: null, note: "Caller hung up or went silent during verification." },
    { code: "HUP-ANN", label: "VERIFICATION DECLINED", kind: "hangup", destinationId: null, note: "Caller refused to answer. Dispositioned and released." },
    ...NEW_DISPOSITIONS(byCode),
  ]);

  const mem = await db
    .insert(members)
    .values([
      { name: "Adaeze Okonkwo", memberNo: "4471-0092", dob: "1987-03-14", last4: "0092", phone: "+1 (415) 555-0188", product: "PREMIER CHECKING", branch: "Mission & 24th", riskFlag: null },
      { name: "Marcus D. Reyes", memberNo: "2280-4417", dob: "1979-11-02", last4: "4417", phone: "+1 (415) 555-0134", product: "AUTO LOAN", branch: "SOMA", riskFlag: "open dispute · card not present" },
      { name: "Priya Raghunathan", memberNo: "9013-7756", dob: "1992-06-27", last4: "7756", phone: "+1 (415) 555-0169", product: "HOME EQUITY LINE", branch: "Sunset", riskFlag: null },
      { name: "Terrence Bell", memberNo: "5540-1128", dob: "1968-01-09", last4: "1128", phone: "+1 (415) 555-0107", product: "SAVINGS + CERTIFICATE", branch: "Oakland City Center", riskFlag: "watchlist · 2 prior failed verifications" },
    ])
    .returning();

  const tier1 = byCode.TIER1;
  const supv = byCode.SUPV;

  const history: Array<{
    n: number;
    member: number;
    number: string;
    name: string | null;
    state: string;
    verdict: string;
    disp: string | null;
    dest: number | null;
    min: number;
    dur: number;
    events: Array<[string, string, string, Record<string, unknown>?]>;
  }> = [
    {
      n: 1, member: mem[0].id, number: "+1 (415) 555-0188", name: "Adaeze Okonkwo",
      state: "transferred", verdict: "verified", disp: "XFER-VER", dest: tier1, min: 14, dur: 96_000,
      events: [
        ["system", "ring", "Inbound leg offered from +1 (415) 555-0188 · SIP trunk meridian-pstn-01"],
        ["agent", "tts", "Thank you for calling Meridian Credit Union. This is the automated member line."],
        ["customer", "stt", "Yes, this is Adaeze.", { score: 1 }],
        ["transfer", "transfer", "PATCHED → Tier 1 Member Services · ext 4100 · jack A1", { code: "XFER-VER" }],
      ],
    },
    {
      n: 2, member: mem[3].id, number: "+1 (415) 555-0107", name: "Terrence Bell",
      state: "disposed", verdict: "unverified", disp: "HUP-NV02", dest: null, min: 41, dur: 148_000,
      events: [
        ["system", "ring", "Inbound leg offered from +1 (415) 555-0107 · SIP trunk meridian-pstn-01"],
        ["customer", "stt", "I don't have a code, just tell me my balance.", { score: 0.42 }],
        ["system", "eval", "One-time code rejected — attempt 2 of 2", { pass: false }],
        ["system", "hangup", "DISPOSITION HUP-NV02 · ONE-TIME CODE FAILED · call released", { code: "HUP-NV02" }],
      ],
    },
    {
      n: 3, member: mem[1].id, number: "+1 (415) 555-0134", name: "Marcus D. Reyes",
      state: "transferred", verdict: "verified", disp: "XFER-FRD", dest: byCode.FRAUD, min: 96, dur: 121_000,
      events: [
        ["system", "ring", "Inbound leg offered from +1 (415) 555-0134 · SIP trunk meridian-pstn-01"],
        ["customer", "stt", "Four four one seven", { score: 1 }],
        ["system", "eval", "Identity cleared · account carries risk flag", { pass: true }],
        ["transfer", "transfer", "PATCHED → Fraud & Disputes · ext 4420 · jack A4", { code: "XFER-FRD" }],
      ],
    },
    {
      n: 4, member: mem[2].id, number: "+1 (415) 555-0169", name: "Priya Raghunathan",
      state: "disposed", verdict: "unverified", disp: "HUP-NV01", dest: null, min: 173, dur: 64_000,
      events: [
        ["system", "ring", "Inbound leg offered from +1 (415) 555-0169 · SIP trunk meridian-pstn-01"],
        ["customer", "stt", "I'd rather not give my date of birth.", { score: 0.21 }],
        ["system", "eval", "Date of birth mismatch — attempt 2 of 2", { pass: false }],
        ["system", "hangup", "DISPOSITION HUP-NV01 · IDENTITY NOT CONFIRMED · call released", { code: "HUP-NV01" }],
      ],
    },
    {
      n: 5, member: mem[0].id, number: "+1 (628) 555-0119", name: null,
      state: "disposed", verdict: "unverified", disp: "HUP-ABN", dest: null, min: 320, dur: 22_000,
      events: [
        ["system", "ring", "Inbound leg offered from +1 (628) 555-0119 · no CTI match on file"],
        ["agent", "tts", "Thank you for calling Meridian Credit Union. This is the automated member line."],
        ["system", "hangup", "DISPOSITION HUP-ABN · CALLER ABANDONED · call released", { code: "HUP-ABN" }],
      ],
    },
  ];

  for (const h of history) {
    const started = ago(h.min);
    const [row] = await db
      .insert(calls)
      .values({
        flowId: flow.id,
        callerNumber: h.number,
        callerName: h.name,
        memberId: h.member,
        source: "webhook",
        state: h.state,
        step: h.state === "transferred" ? 4 : 1,
        attempts: h.state === "disposed" ? 2 : 0,
        otp: String(100000 + h.n * 7331),
        verdict: h.verdict,
        dispositionCode: h.disp,
        destinationId: h.dest,
        startedAt: started,
        endedAt: new Date(started.getTime() + h.dur),
        durationMs: h.dur,
        meta: { trunk: "meridian-pstn-01" },
      })
      .returning();

    await db.insert(callEvents).values(
      h.events.map(([role, kind, text, meta], i) => ({
        callId: row.id,
        at: new Date(started.getTime() + i * 4200),
        role,
        kind,
        text,
        meta: meta ?? null,
      })),
    );
  }
}

/* Dispositions added with the conversation-craft rewrite. */
function NEW_DISPOSITIONS(byCode: Record<string, number | undefined>) {
  const tier1 = byCode.TIER1;
  return [
    { code: "XFER-FRAUD", label: "FRAUD REPORTED — URGENT", kind: "transfer", destinationId: byCode.FRAUD ?? tier1 ?? null, note: "Caller reported fraud or a scam. Sent straight to Fraud & Disputes, unverified, with the handoff summary." },
    { code: "XFER-CPX", label: "COMPLEX / SENSITIVE — PERSON", kind: "transfer", destinationId: byCode.SUPV ?? tier1 ?? null, note: "Bereavement, power of attorney, complaint, accessibility or legal. Sent to a person early with context." },
    { code: "XFER-LANG", label: "LANGUAGE PREFERENCE", kind: "transfer", destinationId: tier1 ?? null, note: "Caller asked for another language. Handoff line spoken in that language where a voice exists." },
    { code: "XFER-REQ", label: "PERSON REQUESTED — UNVERIFIED", kind: "transfer", destinationId: tier1 ?? null, note: "Caller asked for a person (or stayed frustrated). Transferred without verification; the specialist must verify before servicing." },
    { code: "HUP-CB", label: "CALLBACK — NOT A GOOD TIME", kind: "hangup", destinationId: null, note: "Caller asked to do this later. Ended politely, no attempt counted." },
    { code: "HUP-DNC", label: "STOP REQUESTED", kind: "hangup", destinationId: null, note: "Caller asked us to stop / not call. Ended at once; honour on any outbound list." },
  ];
}

/**
 * Idempotent upgrade for databases seeded before the conversation-craft rewrite: replaces
 * script lines that still hold the ORIGINAL default text (lines an operator edited are left
 * alone) and adds the new dispositions if missing.
 */
async function upgradeScript(): Promise<void> {
  const [flow] = await db.select().from(flows).limit(1);
  if (!flow) return;
  const flowPatch: Partial<typeof flows.$inferInsert> = {};
  for (const key of ["openingPrompt", "transferIntro", "hangupPrompt"] as const) {
    if (flow[key] === LEGACY_DEFAULTS[key]) flowPatch[key] = FLOW_SCRIPT[key];
  }
  if (flow.openingPrompt === PREVIOUS_DEFAULTS.openingPrompt) flowPatch.openingPrompt = FLOW_SCRIPT.openingPrompt;
  if (Object.keys(flowPatch).length) await db.update(flows).set(flowPatch).where(eq(flows.id, flow.id));

  const qs = await db.select().from(questions).where(eq(questions.flowId, flow.id));
  for (const q of qs) {
    const legacy = LEGACY_DEFAULTS.questions[q.kind];
    const next = QUESTION_SCRIPT[q.kind];
    if (!legacy || !next) continue;
    const patch: Partial<typeof questions.$inferInsert> = {};
    if (q.prompt === legacy[0]) patch.prompt = next.prompt;
    if (q.retryPrompt === legacy[1] || (q.kind === "dob" && q.retryPrompt === PREVIOUS_DEFAULTS.dobRetry)) patch.retryPrompt = next.retryPrompt;
    if (Object.keys(patch).length) await db.update(questions).set(patch).where(eq(questions.id, q.id));
  }

  const have = new Set((await db.select({ code: dispositions.code }).from(dispositions)).map((d) => d.code));
  const dests = await db.select().from(destinations);
  const byCode = Object.fromEntries(dests.map((d) => [d.code, d.id]));
  const missing = NEW_DISPOSITIONS(byCode).filter((d) => !have.has(d.code));
  if (missing.length) await db.insert(dispositions).values(missing);
}
