/* Speech service bridge — every TTS/STT call is made server-side, the browser never sees a key.
 *
 * MODE 1 · Self-hosted Speech Service (recommended) — just a URL and a key:
 *
 *   SPEECH_SERVICE_URL  https://speech.example.com      (base URL, no path)
 *   SPEECH_API_KEY      key issued by the speech service (sk_spch_… or a SPEECH_API_KEYS secret)
 *   SPEECH_VOICE_ID     Kokoro voice, default af_heart  (am_michael, bf_emma, … or alloy/nova/onyx)
 *   SPEECH_LANGUAGE     en-US / en-IN / es-ES … (sent to Whisper as "en", "es", …; "auto" detects)
 *   SPEECH_TTS_FORMAT   mp3 (default) | wav | opus | flac
 *   SPEECH_TTS_SPEED    0.25–4, default 1.0
 *   SPEECH_STT_PROMPT   optional extra vocabulary for Whisper (product names, branch names…)
 *
 *   TTS → POST {base}/v1/audio/speech            {model, input, voice, response_format, speed}
 *   STT → POST {base}/v1/audio/transcriptions    multipart file + language + prompt
 *
 * MODE 2 · Any other service (generic JSON contract, unchanged from before):
 *
 *   SPEECH_TTS_URL  POST {text, voice, format}             -> audio/* bytes OR {audio|data|audioBase64, mime}
 *   SPEECH_STT_URL  POST {audio, contentType, language}    -> {text} OR {results:[{alternatives:[{transcript}]}]}
 *
 * MODE 3 · Nothing configured → `mock`: the browser's local synthesiser speaks and answers are
 * typed (or captured by the browser's own recogniser), so the console stays playable offline.
 */

import { toSpokenText } from "@/lib/voice/spoken";
import { displayText, toSSML, type Part } from "@/lib/conversation/compose";
import type { Feeling } from "@/lib/conversation/empathy";

export type SpeechMode = "speech-service" | "custom" | "mock";

export interface SynthOptions {
  /** Multiplier on SPEECH_TTS_SPEED for this line (e.g. 0.95 for codes, 0.92 for required wording). */
  speed?: number;
  /** Send the text as-is (skip the spoken-form normaliser). */
  raw?: boolean;
  /** Override SPEECH_VOICE_ID for this line (e.g. a Spanish voice for a language handoff). */
  voice?: string;
}

export interface SpeechStatus {
  mode: SpeechMode;
  ttsConfigured: boolean;
  sttConfigured: boolean;
  keyConfigured: boolean;
  voice: string;
  language: string;
  /** Host of the speech service (never the key). Empty unless mode is speech-service. */
  serviceHost: string;
  ttsFormat: string;
}

export interface TtsResult {
  provider: "custom" | "mock";
  text: string;
  audio?: string;
  mime?: string;
  /** Streaming playback URL (WAV, or ?format=ulaw for phones; starts in ~1 s); set instead of `audio`. */
  streamUrl?: string;
  latencyMs: number;
  detail: string;
}

export interface SttResult {
  provider: "custom" | "mock";
  text: string | null;
  latencyMs: number;
  detail: string;
  /** Language Whisper heard (ISO-639-1) and how sure it is; only from the speech service. */
  language?: string;
  languageProbability?: number;
}

/**
 * Per-question format hints for Whisper (it copies the style of its prompt: digits as numerals,
 * dates written out). The sample values are deliberately fictional — never put a member's real
 * data or the expected answer in here, or the STT would be primed to "hear" the right answer.
 */
const KIND_HINTS: Record<string, string> = {
  confirm: "Yes. No. That's right. Haan ji. Ji nahi.",
  name: "My name is Jordan Ellis-Whitfield.",
  dob: "My date of birth is July 2, 1990.",
  last4: "The last four digits are 5 8 3 6.",
  otp: "The code is 2 9 4 1 7 3.",
};

const TTS_FORMATS: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  opus: "audio/ogg",
  flac: "audio/flac",
};

function serviceUrl(): string {
  return (process.env.SPEECH_SERVICE_URL ?? "").trim().replace(/\/+$/, "");
}

export function speechMode(): SpeechMode {
  if (serviceUrl()) return "speech-service";
  if (process.env.SPEECH_TTS_URL || process.env.SPEECH_STT_URL) return "custom";
  return "mock";
}

function ttsFormat(): string {
  const f = (process.env.SPEECH_TTS_FORMAT ?? "mp3").toLowerCase();
  return f in TTS_FORMATS ? f : "mp3";
}

/** "en-US" → "en"; "auto" stays "auto". Whisper wants ISO-639-1. */
export function whisperLanguage(tag?: string): string {
  const t = (tag ?? process.env.SPEECH_LANGUAGE ?? "en-US").trim().toLowerCase();
  if (!t || t === "auto") return "auto";
  return t.split(/[-_]/)[0];
}

export function speechStatus(): SpeechStatus {
  const mode = speechMode();
  const svc = mode === "speech-service";
  let host = "";
  if (svc) {
    try {
      host = new URL(serviceUrl()).host;
    } catch {
      host = "invalid SPEECH_SERVICE_URL";
    }
  }
  return {
    mode,
    ttsConfigured: svc || !!process.env.SPEECH_TTS_URL,
    sttConfigured: svc || !!process.env.SPEECH_STT_URL,
    keyConfigured: !!process.env.SPEECH_API_KEY,
    voice: process.env.SPEECH_VOICE_ID ?? (svc ? "af_heart" : ""),
    language: process.env.SPEECH_LANGUAGE ?? "en-US",
    serviceHost: host,
    ttsFormat: ttsFormat(),
  };
}

function authHeaders(): Record<string, string> {
  const key = process.env.SPEECH_API_KEY;
  return key ? { Authorization: `Bearer ${key}` } : {};
}

function timeout(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const b64 = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64");

/** Pull a readable message out of a speech-service error body ({detail} or {error:{message}}). */
async function errorText(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as Record<string, any>;
    const msg = j?.error?.message ?? j?.detail;
    if (typeof msg === "string") return msg.slice(0, 160);
    if (Array.isArray(msg)) return msg.map((d) => d?.msg).filter(Boolean).join("; ").slice(0, 160);
  } catch {
    /* not JSON */
  }
  return res.statusText || "error";
}

function mock(text: string, started: number, detail: string): TtsResult {
  return { provider: "mock", text, latencyMs: Date.now() - started, detail };
}

/* ------------------------------------------------------------------ TTS */

// Fixed lines (greeting, standard questions) repeat on every call: keep their audio.
const TTS_CACHE = new Map<string, TtsResult>();
const TTS_CACHE_MAX = 200;

export async function synthesize(text: string, opts: SynthOptions = {}): Promise<TtsResult> {
  const key = `${speechMode()}|${opts.voice ?? ""}|${opts.speed ?? 1}|${opts.raw ? 1 : 0}|${text}`;
  const hit = TTS_CACHE.get(key);
  if (hit) return { ...hit, latencyMs: 0, detail: "cached" };
  const res = await synthesizeUncached(text, opts);
  if (res.audio && res.provider !== "mock") {
    if (TTS_CACHE.size >= TTS_CACHE_MAX) TTS_CACHE.delete(TTS_CACHE.keys().next().value as string);
    TTS_CACHE.set(key, res);
  }
  return res;
}

async function synthesizeUncached(text: string, opts: SynthOptions = {}): Promise<TtsResult> {
  const mode = speechMode();
  // The returned `text` stays the display text; the engine receives the spoken form.
  const spoken = opts.raw ? text : toSpokenText(text);
  if (mode === "speech-service") return withDisplay(await synthesizeService(spoken, opts.speed ?? 1, opts.voice), text);
  if (mode === "custom" && process.env.SPEECH_TTS_URL) return withDisplay(await synthesizeGeneric(spoken), text);
  const words = text.split(/\s+/).filter(Boolean).length;
  return {
    provider: "mock",
    text,
    latencyMs: Math.round(words * 62) + 40,
    detail: "no speech service configured — local synthesiser will speak",
  };
}

function withDisplay(r: TtsResult, display: string): TtsResult {
  return { ...r, text: display };
}

async function synthesizeService(text: string, factor = 1, voiceOverride?: string, language?: string): Promise<TtsResult> {
  const started = Date.now();
  const format = ttsFormat();
  const voice = voiceOverride || process.env.SPEECH_VOICE_ID || "af_heart";
  const base = Number(process.env.SPEECH_TTS_SPEED ?? "1") || 1;
  const speed = Math.min(4, Math.max(0.25, Math.round(base * factor * 100) / 100));
  try {
    const res = await fetch(`${serviceUrl()}/v1/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      // A cloned voice speaks the playbook's language (multilingual clone worker).
      body: JSON.stringify({ model: "kokoro", input: text, voice, response_format: format, speed, ...(voice.startsWith("clone:") && language ? { language: language.slice(0, 2) } : {}) }),
      // whole-file synthesis grows with the text (about 2.5x real time on 2 CPU cores)
      signal: AbortSignal.timeout(Math.max(timeout("SPEECH_TTS_TIMEOUT_MS", 12000), text.length * 90)),
      cache: "no-store",
    });
    if (!res.ok) {
      return mock(text, started, `speech service TTS ${res.status}: ${await errorText(res)} — local synthesiser will speak`);
    }
    const buf = await res.arrayBuffer();
    if (!buf.byteLength) return mock(text, started, "speech service returned no audio — local synthesiser will speak");
    return {
      provider: "custom",
      text,
      audio: b64(buf),
      mime: res.headers.get("content-type")?.split(";")[0] || TTS_FORMATS[format],
      latencyMs: Date.now() - started,
      detail: `speech-service · ${voice} · ${format} · ${speed}x`,
    };
  } catch (err) {
    return mock(text, started, `speech service unreachable (${(err as Error).name}) — local synthesiser will speak`);
  }
}

async function synthesizeGeneric(text: string): Promise<TtsResult> {
  const url = process.env.SPEECH_TTS_URL!;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ text, voice: process.env.SPEECH_VOICE_ID ?? "default", format: "mp3" }),
      signal: AbortSignal.timeout(timeout("SPEECH_TTS_TIMEOUT_MS", 9000)),
      cache: "no-store",
    });
    if (!res.ok) return mock(text, started, `TTS ${res.status} — fell back to local synthesiser`);

    const type = res.headers.get("content-type") ?? "";
    if (type.startsWith("audio/") || type === "application/octet-stream") {
      const buf = await res.arrayBuffer();
      return {
        provider: "custom",
        text,
        audio: b64(buf),
        mime: type.startsWith("audio/") ? type : "audio/mpeg",
        latencyMs: Date.now() - started,
        detail: `streamed ${type}`,
      };
    }
    const json = (await res.json()) as Record<string, unknown>;
    const audio = (json.audio ?? json.audioBase64 ?? json.data ?? json.audioContent) as string | undefined;
    if (typeof audio === "string" && audio.length > 0) {
      return {
        provider: "custom",
        text,
        audio,
        mime: (json.mime as string) ?? (json.contentType as string) ?? "audio/mpeg",
        latencyMs: Date.now() - started,
        detail: "json payload",
      };
    }
    if (typeof json.url === "string") {
      return { provider: "custom", text, audio: json.url, mime: "audio/mpeg", latencyMs: Date.now() - started, detail: "signed url" };
    }
    return mock(text, started, "TTS responded without audio — local synthesiser will speak");
  } catch (err) {
    return mock(text, started, `TTS unreachable (${(err as Error).name}) — local synthesiser will speak`);
  }
}

/* ------------------------------------------------------------------ composed turns */

let featureCache: { at: number; features: string[] } | null = null;

/** What the speech service supports (v1.4+ lists "ssml" and "intents" on GET /). Cached 60 s. */
export async function serviceFeatures(): Promise<string[]> {
  if (speechMode() !== "speech-service") return [];
  if (featureCache && Date.now() - featureCache.at < 60_000) return featureCache.features;
  try {
    const res = await fetch(`${serviceUrl()}/`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    const j = res.ok ? ((await res.json()) as { features?: string[] }) : {};
    featureCache = { at: Date.now(), features: Array.isArray(j.features) ? j.features : [] };
  } catch {
    featureCache = { at: Date.now(), features: [] };
  }
  return featureCache.features;
}

/**
 * Speak a turn built from parts (empathy, ack, heard-back, question). Uses SSML with exact
 * pauses and per-part pacing when the service supports it; plain text otherwise.
 */
export async function synthesizeTurn(
  parts: Part[],
  opts: SynthOptions & { mood?: Feeling; language?: string; stream?: boolean } = {},
): Promise<TtsResult> {
  const display = displayText(parts);
  const features = speechMode() === "speech-service" ? await serviceFeatures() : [];
  if (process.env.SPEECH_SSML !== "off" && features.includes("ssml")) {
    const ssml = toSSML(parts, { mood: opts.mood, language: opts.language, pitch: features.includes("pitch") && process.env.SPEECH_PITCH !== "off" });
    const key = `ssml|${opts.voice ?? ""}|${opts.speed ?? 1}|${ssml}`;
    const hit = TTS_CACHE.get(key);
    if (hit) return { ...hit, text: display, latencyMs: 0, detail: "cached" };
    if (opts.stream) {
      const base = Number(process.env.SPEECH_TTS_SPEED ?? "1") || 1;
      const speed = Math.min(4, Math.max(0.25, Math.round(base * (opts.speed ?? 1) * 100) / 100));
      const token = putStream({ input: ssml, voice: opts.voice || process.env.SPEECH_VOICE_ID || "af_heart", speed, language: opts.language });
      return { provider: "custom", text: display, streamUrl: `/api/tts/stream/${token}`, mime: "audio/wav", latencyMs: 0, detail: "streaming · ssml (add ?format=ulaw for 8 kHz phone audio)" };
    }
    const r = await synthesizeService(ssml, opts.speed ?? 1, opts.voice, opts.language);
    const res = { ...r, text: display, detail: r.provider === "custom" ? `${r.detail} · ssml` : r.detail };
    if (res.audio) {
      if (TTS_CACHE.size >= TTS_CACHE_MAX) TTS_CACHE.delete(TTS_CACHE.keys().next().value as string);
      TTS_CACHE.set(key, res);
    }
    return res;
  }
  return synthesize(display, { ...opts, raw: opts.raw ?? (!!opts.language && !opts.language.toLowerCase().startsWith("en")) });
}

/* ------------------------------------------------------------------ STT */

const EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/flac": "flac",
  "audio/aac": "aac",
  "audio/basic": "ulaw",
};

/**
 * Transcribe one spoken answer. `kind` is the verification question type (dob, last4, …) and only
 * selects a generic vocabulary hint — the member's real data is never sent to the STT.
 */
export async function transcribe(
  audioBase64: string,
  mime: string,
  kind?: string,
  opts: { language?: string; hint?: string } = {},
): Promise<SttResult> {
  const mode = speechMode();
  if (mode === "speech-service") return transcribeService(audioBase64, mime, kind, opts);
  if (mode === "custom" && process.env.SPEECH_STT_URL) return transcribeGeneric(audioBase64, mime);
  return { provider: "mock", text: null, latencyMs: 0, detail: "no speech service configured — typed input used as the utterance" };
}

function decodeAudio(audioBase64: string): Buffer {
  const raw = audioBase64.replace(/^data:[^,]*,/, "");
  return Buffer.from(raw, "base64");
}

async function transcribeService(
  audioBase64: string,
  mime: string,
  kind?: string,
  opts: { language?: string; hint?: string } = {},
): Promise<SttResult> {
  const started = Date.now();
  const audio = decodeAudio(audioBase64);
  if (audio.length < 200) {
    return { provider: "custom", text: null, latencyMs: 0, detail: "no audio captured" };
  }
  const type = (mime || "audio/webm").split(";")[0].trim().toLowerCase();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type }), `answer.${EXT[type] ?? "webm"}`);
  form.append("model", "whisper-1");
  form.append("response_format", "verbose_json"); // includes the detected language
  // SPEECH_LANGUAGE=auto lets Whisper detect code-switching callers; otherwise it is pinned.
  // A playbook's language wins over the deployment default.
  const lang = opts.language ?? whisperLanguage();
  if (lang !== "auto") form.append("language", lang);
  const prompt = [KIND_HINTS[kind ?? ""], opts.hint, process.env.SPEECH_STT_PROMPT].filter(Boolean).join(" ");
  if (prompt) form.append("prompt", prompt.slice(0, 1900));
  try {
    const res = await fetch(`${serviceUrl()}/v1/audio/transcriptions`, {
      method: "POST",
      headers: authHeaders(),
      body: form,
      signal: AbortSignal.timeout(timeout("SPEECH_STT_TIMEOUT_MS", 20000)),
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        provider: "mock",
        text: null,
        latencyMs: Date.now() - started,
        detail: `speech service STT ${res.status}: ${await errorText(res)} — typed input used`,
      };
    }
    const json = (await res.json()) as { text?: string; language?: string; language_probability?: number };
    const text = (json.text ?? "").trim();
    return {
      provider: "custom",
      text: text || null,
      latencyMs: Date.now() - started,
      detail: text ? "transcribed by speech-service (Whisper)" : "speech-service heard no speech",
      language: json.language,
      languageProbability: json.language_probability,
    };
  } catch (err) {
    return {
      provider: "mock",
      text: null,
      latencyMs: Date.now() - started,
      detail: `speech service unreachable (${(err as Error).name}) — typed input used`,
    };
  }
}

async function transcribeGeneric(audioBase64: string, mime: string): Promise<SttResult> {
  const url = process.env.SPEECH_STT_URL!;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({
        audio: audioBase64,
        contentType: mime || "audio/webm",
        language: process.env.SPEECH_LANGUAGE ?? "en-US",
      }),
      signal: AbortSignal.timeout(timeout("SPEECH_STT_TIMEOUT_MS", 12000)),
      cache: "no-store",
    });
    if (!res.ok) {
      return { provider: "mock", text: null, latencyMs: Date.now() - started, detail: `STT ${res.status} — typed input used` };
    }
    const json = (await res.json()) as Record<string, unknown>;
    const direct = (json.text as string) ?? (json.transcript as string);
    const nested =
      Array.isArray(json.results) && json.results.length
        ? ((json.results[0] as any)?.alternatives?.[0]?.transcript as string | undefined)
        : undefined;
    const text = (direct ?? nested ?? "").trim();
    return {
      provider: "custom",
      text: text || null,
      latencyMs: Date.now() - started,
      detail: text ? "transcribed by your STT" : "your STT returned an empty transcript",
    };
  } catch (err) {
    return { provider: "mock", text: null, latencyMs: Date.now() - started, detail: `STT unreachable (${(err as Error).name}) — typed input used` };
  }
}

/* ------------------------------------------------------------------ connection check */

export interface SpeechCheck {
  mode: SpeechMode;
  reachable: boolean;
  ready: boolean;
  engines?: { stt?: string; tts?: string };
  voices?: string[];
  key?: {
    valid: boolean;
    name?: string;
    scopes?: string[];
    remaining?: { stt_seconds: number | null; tts_chars: number | null };
    usage?: { stt_seconds: number; tts_chars: number };
  };
  voiceValid?: boolean;
  problems: string[];
  latencyMs: number;
}

/** Live check of the configured speech service: up? key accepted? voice exists? quota left? */
export async function checkSpeechService(): Promise<SpeechCheck> {
  const started = Date.now();
  const mode = speechMode();
  const out: SpeechCheck = { mode, reachable: false, ready: false, problems: [], latencyMs: 0 };
  if (mode !== "speech-service") {
    out.problems.push(mode === "mock" ? "SPEECH_SERVICE_URL is not set" : "generic SPEECH_TTS_URL/SPEECH_STT_URL mode — no live check available");
    return out;
  }
  const base = serviceUrl();
  const t = AbortSignal.timeout(6000);
  try {
    const res = await fetch(`${base}/`, { headers: { Accept: "application/json" }, signal: t, cache: "no-store" });
    out.reachable = true;
    if (res.ok) {
      const s = (await res.json()) as { status?: string; stt?: string; tts?: string };
      out.ready = s.status === "ready";
      out.engines = { stt: s.stt, tts: s.tts };
      if (!out.ready) out.problems.push("speech service is still starting (loading models)");
    } else {
      out.problems.push(`GET / returned ${res.status}`);
    }
  } catch (err) {
    out.problems.push(`cannot reach ${base} (${(err as Error).name})`);
    out.latencyMs = Date.now() - started;
    return out;
  }

  if (!process.env.SPEECH_API_KEY) out.problems.push("SPEECH_API_KEY is not set");
  try {
    const res = await fetch(`${base}/v1/voices/stock`, { headers: authHeaders(), signal: AbortSignal.timeout(6000), cache: "no-store" });
    if (res.status === 401) {
      out.key = { valid: false };
      out.problems.push("the speech service rejected SPEECH_API_KEY (401)");
    } else if (res.status === 403) {
      out.key = { valid: true };
      out.problems.push("SPEECH_API_KEY lacks the 'tts' scope");
    } else if (res.ok) {
      out.key = { valid: true };
      const j = (await res.json()) as { voices: string[]; aliases?: Record<string, string> };
      out.voices = j.voices;
      const v = (process.env.SPEECH_VOICE_ID || "af_heart").toLowerCase();
      out.voiceValid = j.voices.includes(v) || !!j.aliases?.[v] || v.startsWith("clone:");
      if (!out.voiceValid) out.problems.push(`voice "${v}" does not exist on the speech service`);
    }
  } catch (err) {
    out.problems.push(`voice list failed (${(err as Error).name})`);
  }

  // v1.2.0+: key details and quota. Older services answer 404 here; that is fine.
  if (out.key?.valid) {
    try {
      const res = await fetch(`${base}/v1/me`, { headers: authHeaders(), signal: AbortSignal.timeout(6000), cache: "no-store" });
      if (res.ok) {
        const me = (await res.json()) as any;
        out.key = { valid: true, name: me.name, scopes: me.scopes, remaining: me.remaining, usage: me.usage };
        for (const s of ["stt", "tts"]) {
          if (Array.isArray(me.scopes) && !me.scopes.includes(s) && !me.scopes.includes("admin")) {
            out.problems.push(`SPEECH_API_KEY lacks the '${s}' scope`);
          }
        }
        if (me.remaining?.stt_seconds === 0) out.problems.push("monthly STT quota used up");
        if (me.remaining?.tts_chars === 0) out.problems.push("monthly TTS quota used up");
      }
    } catch {
      /* optional */
    }
  }
  out.latencyMs = Date.now() - started;
  return out;
}


/* ------------------------------------------------------------------ streaming playback */

interface PendingStream {
  input: string;
  voice: string;
  speed: number;
  language?: string;
  at: number;
}
// On globalThis: Next.js bundles each route separately, and the turn route that creates a token and
// the stream route that plays it must see the same map.
const g = globalThis as typeof globalThis & { __ttsStreams?: Map<string, PendingStream> };
const STREAMS: Map<string, PendingStream> = (g.__ttsStreams ??= new Map<string, PendingStream>());

function putStream(p: Omit<PendingStream, "at">): string {
  const now = Date.now();
  for (const [k, v] of STREAMS) if (now - v.at > 10 * 60_000) STREAMS.delete(k);
  while (STREAMS.size > 2000) STREAMS.delete(STREAMS.keys().next().value as string);
  const token = crypto.randomUUID();
  STREAMS.set(token, { ...p, at: now });
  return token;
}

/** Streaming header for 16-bit mono PCM of unknown length (browsers play it as it arrives). */
function wavStreamHeader(sampleRate: number): Uint8Array {
  const b = new ArrayBuffer(44);
  const v = new DataView(b);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 0xffffffff, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, 0xffffffff, true);
  return new Uint8Array(b);
}

/**
 * Open the live audio for a token from synthesizeTurn({ stream: true }).
 *   "wav"  : 24 kHz 16-bit WAV, streamed (browsers start playing on the first chunk)
 *   "ulaw" : raw G.711 mu-law 8 kHz, for a phone/SIP media bridge
 */
export async function openStream(token: string, format: "wav" | "ulaw" = "wav"): Promise<{ body: ReadableStream<Uint8Array>; mime: string } | null> {
  const p = STREAMS.get(token);
  if (!p) return null;
  const rate = format === "ulaw" ? 8000 : 24000;
  const res = await fetch(`${serviceUrl()}/v1/audio/speech`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({
      model: "kokoro",
      input: p.input,
      voice: p.voice,
      speed: p.speed,
      response_format: format === "ulaw" ? "ulaw" : "pcm",
      sample_rate: rate,
      stream: true,
      ssml: true,
      ...(p.voice.startsWith("clone:") && p.language ? { language: p.language.slice(0, 2) } : {}),
    }),
    signal: AbortSignal.timeout(120_000),
    cache: "no-store",
  });
  if (!res.ok || !res.body) return null;
  if (format === "ulaw") return { body: res.body, mime: "audio/basic" };
  const upstream = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(wavStreamHeader(rate));
    },
    async pull(c) {
      const { done, value } = await upstream.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel(reason) {
      return upstream.cancel(reason);
    },
  });
  return { body, mime: "audio/wav" };
}
