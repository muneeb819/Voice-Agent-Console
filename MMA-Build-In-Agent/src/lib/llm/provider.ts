/* Provider-independent LLM access for MMA Voice Agent Console.
 *
 * The console never depends on one vendor. A "profile" names a provider + endpoint + model:
 *
 *   openai     any OpenAI-compatible /chat/completions endpoint: OpenAI, Groq, Together, OpenRouter,
 *              DeepInfra, Fireworks, Azure OpenAI (via its compatible route), and self-hosted
 *              servers such as vLLM, llama.cpp (llama-server), Ollama, LM Studio, TGI.
 *   anthropic  the Anthropic Messages API.
 *
 * Profiles come from the environment, so keys never touch the database:
 *   LLM_PROVIDER, LLM_BASE_URL, LLM_API_KEY, LLM_MODEL        the "default" profile
 *   LLM_PROFILES='{"fast": {"provider":"openai","baseUrl":"https://api.groq.com/openai/v1",
 *                           "model":"llama-3.1-8b-instant","apiKeyEnv":"GROQ_API_KEY"}, ...}'
 * A playbook picks a profile (and may override the model), so models are interchangeable per job
 * without code changes. Unset LLM_PROVIDER = no LLM anywhere; every playbook still runs without it.
 */

export type ProviderKind = "openai" | "anthropic";

export interface LlmProfile {
  name: string;
  provider: ProviderKind;
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  maxTokens?: number;
  temperature?: number;
  /** Ask for a JSON object back (OpenAI response_format; Anthropic via prefill). */
  json?: boolean;
  model?: string;
  signal?: AbortSignal;
}

export interface ChatResult {
  text: string;
  provider: ProviderKind;
  profile: string;
  model: string;
  latencyMs: number;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

interface RawProfile {
  provider?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  timeoutMs?: number;
}

function normalize(name: string, raw: RawProfile): LlmProfile | null {
  const provider = (raw.provider ?? "").toLowerCase();
  if (provider !== "openai" && provider !== "anthropic") return null;
  const baseUrl = (raw.baseUrl || (provider === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1")).replace(/\/+$/, "");
  if (!raw.model) return null;
  const apiKey = raw.apiKeyEnv ? process.env[raw.apiKeyEnv] : raw.apiKey;
  return { name, provider, baseUrl, model: raw.model, apiKey: apiKey || undefined, timeoutMs: raw.timeoutMs ?? 8000 };
}

/** All configured profiles (keys included: server-side only, never send this to a browser). */
export function profiles(): Map<string, LlmProfile> {
  const out = new Map<string, LlmProfile>();
  const def = normalize("default", {
    provider: process.env.LLM_PROVIDER,
    baseUrl: process.env.LLM_BASE_URL,
    model: process.env.LLM_MODEL,
    apiKey: process.env.LLM_API_KEY,
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS) || undefined,
  });
  if (def) out.set("default", def);
  if (process.env.LLM_PROFILES) {
    try {
      const parsed = JSON.parse(process.env.LLM_PROFILES) as Record<string, RawProfile>;
      for (const [name, raw] of Object.entries(parsed)) {
        const p = normalize(name, raw);
        if (p) out.set(name, p);
      }
    } catch {
      // a broken LLM_PROFILES never takes the console down; GET /api/llm shows it
    }
  }
  return out;
}

export function getProfile(name?: string): LlmProfile | null {
  const all = profiles();
  return all.get(name ?? "default") ?? (name ? null : all.values().next().value ?? null);
}

/** Safe description for the UI and API (no keys). */
export function describeProfiles() {
  return [...profiles().values()].map((p) => ({ name: p.name, provider: p.provider, baseUrl: p.baseUrl, model: p.model, hasKey: !!p.apiKey }));
}

export async function chat(profile: LlmProfile, messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
  const t0 = Date.now();
  const model = opts.model || profile.model;
  const signal = opts.signal ?? AbortSignal.timeout(profile.timeoutMs);
  try {
    if (profile.provider === "anthropic") {
      const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const convo = messages.filter((m) => m.role !== "system");
      // JSON mode: prefill the assistant turn with "{" so the reply is an object.
      if (opts.json) convo.push({ role: "assistant", content: "{" });
      const res = await fetch(`${profile.baseUrl}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          ...(profile.apiKey ? { "x-api-key": profile.apiKey } : {}),
        },
        body: JSON.stringify({ model, system, messages: convo, max_tokens: opts.maxTokens ?? 200, temperature: opts.temperature ?? 0.3 }),
        signal,
      });
      if (!res.ok) throw new LlmError(`anthropic ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
      const j = (await res.json()) as { content?: Array<{ type: string; text?: string }>; usage?: { input_tokens?: number; output_tokens?: number } };
      const text = (opts.json ? "{" : "") + (j.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
      return { text, provider: "anthropic", profile: profile.name, model, latencyMs: Date.now() - t0, usage: { inputTokens: j.usage?.input_tokens, outputTokens: j.usage?.output_tokens } };
    }
    const res = await fetch(`${profile.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(profile.apiKey ? { authorization: `Bearer ${profile.apiKey}` } : {}) },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: opts.maxTokens ?? 200,
        temperature: opts.temperature ?? 0.3,
        ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      }),
      signal,
    });
    if (!res.ok) throw new LlmError(`${profile.name} ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
    const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    return {
      text: j.choices?.[0]?.message?.content ?? "",
      provider: "openai",
      profile: profile.name,
      model,
      latencyMs: Date.now() - t0,
      usage: { inputTokens: j.usage?.prompt_tokens, outputTokens: j.usage?.completion_tokens },
    };
  } catch (e) {
    if (e instanceof LlmError) throw e;
    throw new LlmError(`${profile.name}: ${(e as Error).name === "TimeoutError" ? `timed out after ${profile.timeoutMs} ms` : (e as Error).message}`);
  }
}

/** Pull the first JSON object out of a reply (models sometimes wrap it in prose or ```json). */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        const v = JSON.parse(text.slice(start, i + 1));
        return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}
