/* What does the caller want? Uses the speech service's fine-tuned caller-intent model
 * (POST /v1/intents/classify) and falls back to local keyword rules when the service is not
 * configured, is an older version without the endpoint, or is unreachable.
 */

export type Intent =
  | "affirm"
  | "deny"
  | "request_human"
  | "ask_if_bot"
  | "opt_out"
  | "repeat"
  | "unsure"
  | "frustrated"
  | "callback"
  | "wait"
  | "answer"
  | "report_fraud"
  | "complex_request"
  | "account_request"
  | "language_switch"
  | "distress";

export interface IntentResult {
  intent: Intent;
  confidence: number;
  topSimilarity: number | null;
  source: "model" | "keywords";
}

const RULES: Array<[Intent, RegExp]> = [
  // situations that must win over "someone"/"agent" style words below
  ["report_fraud", /\b(fraud|scam|stole|stolen|hacked|didn'?t make|don'?t recogni[sz]e|unauthori[sz]ed|skimmed|phishing|without my permission)\b/],
  ["complex_request", /\b(passed away|died|late (husband|wife|mother|father|mom|dad)|power of attorney|executor|estate|complaint|hard of hearing|guardian|court order)\b/],
  ["language_switch", /\b(spanish|espa[nñ]ol|urdu|hindi|punjabi|arabic|no hablo|my english is not good|another language|mein baat)\b/],
  ["opt_out", /\b(stop calling|remove (me|my number)|do not call|don't call|take me off)\b/],
  ["request_human", /\b(representative|operator|agent|real person|a person|human|someone|somebody|supervisor|teller)\b/],
  ["ask_if_bot", /\b(robot|a bot|computer|automated|machine|recording|artificial|are you (real|human))\b/],
  ["repeat", /^(what|huh|pardon|sorry what|come again)\??$|\b(repeat|say (that|it) again|didn'?t catch|missed that)\b/],
  ["callback", /\b(call me (back|later|tomorrow)|busy right now|not a good time|i'?m driving|can'?t talk)\b/],
  ["wait", /\b(hold on|hang on|one (second|sec|moment)|just a (second|sec|moment)|give me a (minute|second))\b/],
  ["frustrated", /\b(ridiculous|already told you|frustrat|waste of (my )?time|fed up|useless|seriously)\b/],
  ["unsure", /\b(don'?t know|not sure|don'?t remember|can'?t remember|forgot|no idea)\b/],
  ["deny", /^(no|nope|nah|negative|nahi|nahin|ji nahi)\b|\b(not me|isn'?t me|not the (primary|main))\b/],
  ["affirm", /^(yes|yeah|yep|yup|correct|speaking|that'?s (me|right|correct)|right|sure|absolutely|definitely|i am|haan|ha ji|haji|ji haan|jee|ji|bilkul|s[ií]|claro)\b/],
  ["account_request", /\b(balance|payment|statement|debit card|new card|address|transfer|routing number|checks?|loan|mortgage|credit limit)\b/],
  ["distress", /\b(worried|scared|terrified|anxious|panicking|stressed|overwhelmed|upset)\b/],
];

export function keywordIntent(text: string): IntentResult {
  const low = text.toLowerCase().replace(/[^\w\s'?]/g, "").trim();
  const hit = RULES.find(([, rx]) => rx.test(low));
  return { intent: hit ? hit[0] : "answer", confidence: hit ? 1 : 0, topSimilarity: null, source: "keywords" };
}

export async function classifyIntent(text: string): Promise<IntentResult> {
  const base = (process.env.SPEECH_SERVICE_URL ?? "").trim().replace(/\/+$/, "");
  if (!base || process.env.SPEECH_INTENTS === "off" || !text.trim()) return keywordIntent(text);
  try {
    const res = await fetch(`${base}/v1/intents/classify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.SPEECH_API_KEY ? { Authorization: `Bearer ${process.env.SPEECH_API_KEY}` } : {}),
      },
      body: JSON.stringify({ text: text.slice(0, 2000) }),
      signal: AbortSignal.timeout(Number(process.env.SPEECH_INTENT_TIMEOUT_MS) || 2500),
      cache: "no-store",
    });
    if (!res.ok) return keywordIntent(text);
    const j = (await res.json()) as { intent: Intent; confidence: number; top_similarity: number | null; model?: string };
    return {
      intent: j.intent,
      confidence: j.confidence,
      topSimilarity: j.top_similarity,
      source: j.model === "keywords" ? "keywords" : "model",
    };
  } catch {
    return keywordIntent(text);
  }
}

/**
 * Intents that END or REROUTE the call need more certainty than ones that just re-ask.
 * A model result below the bar is treated as an ordinary answer (scored, retried if wrong).
 */
export function actionable(r: IntentResult): boolean {
  if (r.intent === "answer") return false;
  if (r.source === "keywords") return true;
  // ends the call > reroutes it > only changes how this one turn is handled
  const bar =
    r.intent === "opt_out" || r.intent === "callback"
      ? 0.6
      : r.intent === "request_human" || r.intent === "frustrated" || r.intent === "report_fraud" ||
          r.intent === "complex_request" || r.intent === "language_switch"
        ? 0.5
        : 0.45;
  return (r.topSimilarity ?? 0) >= bar;
}
