/* Seamless human handoff: the person who picks up must never have to start from zero.
 * Built from the call record + the agent's conversation memory, stored on call.meta.handoff,
 * shown on the console, returned by the API and (optionally) POSTed to HANDOFF_WEBHOOK_URL.
 */
import type { ConvMemory, Feeling } from "@/lib/conversation/empathy";

export interface Handoff {
  reason: string;
  reasonCode: "verified" | "requested" | "frustration" | "fraud" | "complex" | "language" | "struggle";
  priority: "urgent" | "high" | "normal";
  verified: boolean;
  checks: Array<{ label: string; result: "passed" | "failed" | "not reached" }>;
  callerWords: string[];
  callerNeeds: string[];
  feeling: Feeling;
  feelingTrend: Feeling[];
  language: string | null;
  riskFlag: string | null;
  suggestedOpening: string;
  at: string;
}

const FEELING_WORDS: Record<Feeling, string> = {
  calm: "calm",
  worried: "worried",
  frustrated: "frustrated",
  confused: "a bit confused by the questions",
  grieving: "grieving",
  rushed: "short on time",
  upset: "upset",
};

export function buildHandoff(input: {
  reasonCode: Handoff["reasonCode"];
  reason: string;
  verified: boolean;
  ladder: Array<{ label: string; sortOrder: number }>;
  step: number;
  failedLabels: string[];
  customerTurns: string[];
  mem: ConvMemory;
  riskFlag: string | null;
}): Handoff {
  const { mem } = input;
  const feeling = [...mem.feelings].reverse().find((f) => f !== "calm") ?? "calm";
  const checks = input.ladder.map((q, i) => ({
    label: q.label,
    result: (i < input.step || input.verified
      ? input.failedLabels.includes(q.label)
        ? "failed"
        : "passed"
      : "not reached") as "passed" | "failed" | "not reached",
  }));
  const priority: Handoff["priority"] =
    input.reasonCode === "fraud" ? "urgent" : input.reasonCode === "complex" || feeling === "grieving" || feeling === "upset" ? "high" : "normal";

  const parts: string[] = ["Hi, thanks for holding, I'm taking over from Riley."];
  if (feeling === "grieving") parts.push("I'm so sorry for your loss.");
  else if (input.reasonCode === "fraud") parts.push("I understand you've spotted something wrong on your account, so let's get it secured right away.");
  else if (feeling === "frustrated") parts.push("Sorry it's taken a while, I've got the details so you won't need to repeat yourself.");
  else if (feeling === "worried" || feeling === "upset") parts.push("I can see this has been worrying, we'll sort it out together.");
  if (mem.wants.length) parts.push(`I see you're calling about ${mem.wants[mem.wants.length - 1]}.`);
  if (!input.verified) parts.push("I'll just need to confirm a couple of details first.");

  return {
    reason: input.reason,
    reasonCode: input.reasonCode,
    priority,
    verified: input.verified,
    checks,
    callerWords: input.customerTurns.slice(-3),
    callerNeeds: mem.wants,
    feeling,
    feelingTrend: mem.feelings.slice(-6),
    language: mem.language ?? null,
    riskFlag: input.riskFlag,
    suggestedOpening: parts.join(" "),
    at: new Date().toISOString(),
  };
}

export function handoffSummary(h: Handoff): string {
  return [
    `HANDOFF ${h.priority.toUpperCase()} · ${h.reason}`,
    `verified: ${h.verified ? "yes" : "NO"} · caller seems ${FEELING_WORDS[h.feeling]}`,
    h.callerNeeds.length ? `needs: ${h.callerNeeds.join("; ")}` : "",
    h.language ? `language: ${h.language}` : "",
    h.riskFlag ? `risk: ${h.riskFlag}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Optional: push the handoff to your ACD / CRM. Only when the operator configured a URL. */
export async function postHandoff(callId: number, h: Handoff): Promise<void> {
  const url = process.env.HANDOFF_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.HANDOFF_WEBHOOK_SECRET ? { "x-patchbay-token": process.env.HANDOFF_WEBHOOK_SECRET } : {}),
      },
      body: JSON.stringify({ callId, handoff: h }),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    /* the transfer itself must never fail because the CRM is down */
  }
}
