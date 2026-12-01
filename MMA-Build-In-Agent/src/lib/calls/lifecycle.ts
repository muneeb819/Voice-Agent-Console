/* Call management: the session lifecycle, owned by the console (no third-party call platform).
 *
 *   connecting ──answer──▶ active ◀──resume── on_hold
 *        │                   │ ──hold──▶ on_hold
 *        │                   │ ──transfer──▶ transferring ──(done)──▶ ended
 *        └─────────── hangup / timeout / error ─────────────────────▶ ended
 *
 * Rules enforced here, for every channel (API, browser, phone via the media gateway):
 *  - only legal transitions; an ended call stays ended
 *  - caller turns are accepted only while active (on hold = 409, ended = 409)
 *  - idle timeout: no caller activity for CALL_IDLE_TIMEOUT_S (default 90 s) ends the call
 *  - maximum length: CALL_MAX_SECONDS (default 1800 s)
 *  - concurrency: at most CALL_MAX_ACTIVE live calls (default 50); new calls get 503 when full
 *  - every change is an event on the session (who/what/when), so a call can be audited afterwards
 * Timeouts are applied by sweep(), which runs on every list/start/turn and can be called by a cron
 * or the media gateway's heartbeat; there is no background timer to lose.
 */
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { playbookSessions } from "@/db/schema";

export type CallStatus = "connecting" | "active" | "on_hold" | "transferring" | "ended";
export type CallAction = "answer" | "hold" | "resume" | "transfer" | "hangup";

const LIVE: CallStatus[] = ["connecting", "active", "on_hold", "transferring"];

const TRANSITIONS: Record<CallAction, { from: CallStatus[]; to: CallStatus }> = {
  answer: { from: ["connecting"], to: "active" },
  hold: { from: ["active"], to: "on_hold" },
  resume: { from: ["on_hold"], to: "active" },
  transfer: { from: ["active", "on_hold"], to: "transferring" },
  hangup: { from: LIVE, to: "ended" },
};

export const limits = () => ({
  idleSeconds: Number(process.env.CALL_IDLE_TIMEOUT_S) || 90,
  maxSeconds: Number(process.env.CALL_MAX_SECONDS) || 1800,
  maxActive: Number(process.env.CALL_MAX_ACTIVE) || 50,
});

export function event(type: string, detail: Record<string, unknown> = {}) {
  return { at: new Date().toISOString(), type, ...detail };
}

export function canTransition(from: CallStatus, action: CallAction): CallStatus | null {
  const t = TRANSITIONS[action];
  return t.from.includes(from) ? t.to : null;
}

/** End calls that went quiet or ran too long. Returns how many were ended. */
export async function sweep(now = new Date()): Promise<number> {
  const { idleSeconds, maxSeconds } = limits();
  const idleBefore = new Date(now.getTime() - idleSeconds * 1000);
  const startedBefore = new Date(now.getTime() - maxSeconds * 1000);
  const rows = await db
    .select({ id: playbookSessions.id, last: playbookSessions.lastActivityAt, started: playbookSessions.startedAt, status: playbookSessions.status })
    .from(playbookSessions)
    .where(and(inArray(playbookSessions.status, ["connecting", "active", "on_hold"]), or(lt(playbookSessions.lastActivityAt, idleBefore), lt(playbookSessions.startedAt, startedBefore))));
  for (const r of rows) {
    const reason = r.started < startedBefore ? "max-duration" : "idle-timeout";
    await db
      .update(playbookSessions)
      .set({
        status: "ended",
        endedAt: now,
        endedReason: reason,
        outcome: sql`coalesce(${playbookSessions.outcome}, ${reason === "idle-timeout" ? "NO-RESPONSE" : "MAX-DURATION"})`,
        events: sql`${playbookSessions.events} || ${JSON.stringify([event("ended", { reason, from: r.status })])}::jsonb`,
      })
      .where(and(eq(playbookSessions.id, r.id), inArray(playbookSessions.status, LIVE)));
  }
  return rows.length;
}

export async function activeCount(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(playbookSessions).where(inArray(playbookSessions.status, LIVE));
  return r?.n ?? 0;
}

/** Apply a control action. Returns the new status, or an error with an HTTP status. */
export async function control(
  sessionId: number,
  action: CallAction,
  detail: { to?: string; reason?: string; by?: string } = {},
): Promise<{ ok: true; status: CallStatus } | { ok: false; status: number; error: string }> {
  const [row] = await db.select().from(playbookSessions).where(eq(playbookSessions.id, sessionId)).limit(1);
  if (!row) return { ok: false, status: 404, error: "session not found" };
  const from = row.status as CallStatus;
  const to = canTransition(from, action);
  if (!to) return { ok: false, status: 409, error: `cannot ${action} a call that is ${from}` };
  const now = new Date();
  const ending = to === "ended";
  await db
    .update(playbookSessions)
    .set({
      status: to,
      lastActivityAt: now,
      ...(ending ? { endedAt: now, endedReason: detail.reason ?? "hangup", outcome: row.outcome ?? (detail.reason === "caller-hangup" ? "CALLER-HANGUP" : "HANGUP") } : {}),
      ...(action === "transfer" ? { transferTo: detail.to ?? row.transferTo ?? "agent", outcome: row.outcome ?? "XFER" } : {}),
      events: sql`${playbookSessions.events} || ${JSON.stringify([event(action, { from, to, ...detail })])}::jsonb`,
    })
    .where(and(eq(playbookSessions.id, sessionId), eq(playbookSessions.status, from))); // compare-and-set
  return { ok: true, status: to };
}

/** Record that the agent was cut off by the caller (barge-in) and how much of the line was heard. */
export async function recordBargeIn(sessionId: number, d: { playedMs?: number; totalMs?: number; source?: string }) {
  await db
    .update(playbookSessions)
    .set({ lastActivityAt: new Date(), events: sql`${playbookSessions.events} || ${JSON.stringify([event("barge_in", d)])}::jsonb` })
    .where(eq(playbookSessions.id, sessionId));
}
