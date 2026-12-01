"use client";

import { useState } from "react";
import { Activity } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Copy, X } from "lucide-react";
import type { SpeechCheck, SpeechStatus } from "@/lib/types";
import { Lamp, PanelHead, Screw } from "./ui";

const SERVICE_ENVS = [
  { key: "SPEECH_SERVICE_URL", what: "Base URL of your self-hosted Speech Service, e.g. https://speech.example.com" },
  { key: "SPEECH_API_KEY", what: "Key issued by the speech service — sent server-side only" },
  { key: "SPEECH_VOICE_ID", what: "Kokoro voice: af_heart (default), am_michael, bf_emma… or alloy / nova / onyx" },
  { key: "SPEECH_LANGUAGE", what: "en-US, en-IN, es-ES… (Whisper gets the language part) or auto" },
  { key: "SPEECH_TTS_FORMAT", what: "mp3 (default) | wav | opus | flac" },
  { key: "PATCHBAY_WEBHOOK_SECRET", what: "Optional token checked on /api/webhooks/inbound" },
];

const GENERIC_ENVS = [
  { key: "SPEECH_TTS_URL", what: "POST {text, voice, format} → audio bytes or {audio: base64}" },
  { key: "SPEECH_STT_URL", what: "POST {audio, contentType, language} → {text}" },
  { key: "SPEECH_API_KEY", what: "Bearer token, sent server-side only" },
  { key: "SPEECH_VOICE_ID", what: "Default voice / speaker profile" },
  { key: "SPEECH_LANGUAGE", what: "Language tag, e.g. en-US or en-IN" },
  { key: "PATCHBAY_WEBHOOK_SECRET", what: "Optional token checked on /api/webhooks/inbound" },
];

export default function SettingsDrawer({
  open,
  onClose,
  speech,
}: {
  open: boolean;
  onClose: () => void;
  speech: SpeechStatus;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const [check, setCheck] = useState<SpeechCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const service = speech.mode === "speech-service";
  const ENVS = speech.mode === "custom" ? GENERIC_ENVS : SERVICE_ENVS;

  const runCheck = async () => {
    setChecking(true);
    try {
      const res = await fetch("/api/speech/status?check=1", { cache: "no-store" });
      setCheck(((await res.json()) as { check: SpeechCheck }).check);
    } catch {
      setCheck({ mode: speech.mode, reachable: false, ready: false, problems: ["console API unreachable"], latencyMs: 0 });
    } finally {
      setChecking(false);
    }
  };

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      setCopied(null);
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "https://your-host";
  const curl = `curl -X POST ${origin}/api/webhooks/inbound \\
  -H 'content-type: application/json' \\
  -H 'x-patchbay-token: $PATCHBAY_WEBHOOK_SECRET' \\
  -d '{"from":"+14155550188","to":"+14155550142","callId":"CAMP-88213","trunk":"meridian-pstn-01"}'`;

  const serviceContract = `# .env of this console
SPEECH_SERVICE_URL=https://speech.example.com
SPEECH_API_KEY=sk_spch_…
SPEECH_VOICE_ID=af_heart
SPEECH_LANGUAGE=en-US

# what the console calls on your speech service
POST /v1/audio/speech         {input, voice, response_format}
POST /v1/audio/transcriptions  multipart file + language`;

  const ttsContract = `POST /api/speech/tts
{ "text": "Thank you for calling…", "voice": "…" }
→ 200 audio/mpeg  (bytes)
or  200 { "audio": "<base64>", "mime": "audio/mpeg" }`;

  const sttContract = `POST /api/speech/stt
{ "audio": "<base64>", "contentType": "audio/webm" }
→ 200 { "text": "yes that's me" }
or  200 { "results": [{ "alternatives": [{ "transcript": "…" }] }] }`;

  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.div
            className="fixed inset-0 z-30 bg-black/55"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.aside
            className="fixed top-0 right-0 z-40 flex h-full w-full max-w-[440px] flex-col border-l border-hair bg-panel"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 34 }}
            aria-label="Speech service configuration"
          >
            <PanelHead
              title="Your speech services"
              right={
                <button
                  type="button"
                  onClick={onClose}
                  className="border border-hair p-1.5 text-muted transition-colors hover:text-ink"
                  aria-label="Close"
                >
                  <X size={13} />
                </button>
              }
            />

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
              <p className="font-mono text-[12px] leading-relaxed text-muted">
                The agent does not ship a voice. Every prompt is synthesised and every spoken answer
                transcribed server-side by{" "}
                <span className="text-ink">
                  {service ? `your Speech Service at ${speech.serviceHost}` : "your speech services"}
                </span>
                , so the key never reaches the browser.
              </p>

              <div className="mt-3 flex items-center gap-2">
                <span className="label">Mode</span>
                <code className="font-mono text-[12px] text-amber">{speech.mode}</code>
                <button
                  type="button"
                  onClick={runCheck}
                  disabled={checking || speech.mode === "mock"}
                  className="ml-auto flex items-center gap-1 border border-hair px-2 py-1 label text-muted transition-colors hover:border-ink hover:text-ink disabled:opacity-40"
                >
                  <Activity size={11} /> {checking ? "testing…" : "test connection"}
                </button>
              </div>

              <a
                href="/api/voice/eval?format=md"
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-block font-mono text-[11px] text-muted underline decoration-hair underline-offset-2 hover:text-ink"
              >
                voice &amp; script QA report →
              </a>

              {check ? (
                <div className="mt-2 border border-hair bg-bake px-3 py-2.5 font-mono text-[11px] leading-relaxed inset-well">
                  <div className="flex items-center gap-2">
                    <Lamp on={check.reachable && check.ready && !check.problems.length} tone={check.problems.length ? "red" : "verd"} size={8} />
                    <span className="text-ink">
                      {check.problems.length ? "needs attention" : "connected — ready for calls"}
                    </span>
                    <span className="ml-auto text-muted">{check.latencyMs}ms</span>
                  </div>
                  {check.engines ? (
                    <p className="mt-1 text-muted">
                      STT {check.engines.stt} · TTS {check.engines.tts}
                      {check.voices ? ` · ${check.voices.length} voices` : ""}
                    </p>
                  ) : null}
                  {check.key?.name ? (
                    <p className="text-muted">
                      key “{check.key.name}” · {check.key.scopes?.join(", ")}
                      {check.key.remaining
                        ? ` · left this month: ${
                            check.key.remaining.stt_seconds == null
                              ? "∞"
                              : `${(check.key.remaining.stt_seconds / 3600).toFixed(1)}h`
                          } STT, ${check.key.remaining.tts_chars ?? "∞"} TTS chars`
                        : ""}
                    </p>
                  ) : null}
                  {check.problems.map((p) => (
                    <p key={p} className="text-lampred">• {p}</p>
                  ))}
                </div>
              ) : null}

              <div className="mt-4 space-y-2">
                {ENVS.map((e) => {
                  const on =
                    e.key === "SPEECH_SERVICE_URL"
                      ? service
                      : e.key === "SPEECH_TTS_URL"
                        ? speech.ttsConfigured
                        : e.key === "SPEECH_STT_URL"
                          ? speech.sttConfigured
                          : e.key === "SPEECH_API_KEY"
                            ? speech.keyConfigured
                            : true;
                  return (
                    <div
                      key={e.key}
                      className="border border-hair bg-bake px-3 py-2.5 inset-well"
                    >
                      <div className="flex items-center gap-2">
                        <Lamp on={on} tone={on ? "verd" : "off"} size={8} />
                        <code className="font-mono text-[12px] text-amber">{e.key}</code>
                        <span className="ml-auto label">{on ? "set" : "not set"}</span>
                      </div>
                      <p className="mt-1.5 font-mono text-[11px] leading-snug text-muted">
                        {e.what}
                      </p>
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 flex items-center gap-2">
                <Screw />
                <span className="label">Current routing</span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px]">
                <Readout k="Voice" v={speech.voice || "— default —"} />
                <Readout k="Language" v={speech.language} />
                <Readout k="Synthesis" v={service ? `Kokoro · ${speech.ttsFormat}` : speech.ttsConfigured ? "your TTS" : "local fallback"} />
                <Readout k="Transcription" v={service ? "Whisper (server)" : speech.sttConfigured ? "your STT" : "browser / typed"} />
              </div>

              {speech.mode !== "custom" ? (
                <Block title="Speech Service setup" body={serviceContract} id="svc" copied={copied} onCopy={copy} />
              ) : null}
              <Block
                title="TTS contract"
                body={ttsContract}
                id="tts"
                copied={copied}
                onCopy={copy}
              />
              <Block
                title="STT contract"
                body={sttContract}
                id="stt"
                copied={copied}
                onCopy={copy}
              />
              <Block
                title="Inbound webhook (SIP trunk)"
                body={curl}
                id="curl"
                copied={copied}
                onCopy={copy}
              />

              <p className="mt-4 font-mono text-[11px] leading-relaxed text-muted">
                Restart the app after changing <span className="text-ink">.env</span> — these are
                read on the server at request time and never exposed to the browser.
              </p>
            </div>
          </motion.aside>
        </>
      ) : null}
    </AnimatePresence>
  );
}

function Readout({ k, v }: { k: string; v: string }) {
  return (
    <div className="border border-hair bg-bake px-2.5 py-2">
      <p className="label">{k}</p>
      <p className="mt-1 truncate text-ink">{v}</p>
    </div>
  );
}

function Block({
  title,
  body,
  id,
  copied,
  onCopy,
}: {
  title: string;
  body: string;
  id: string;
  copied: string | null;
  onCopy: (id: string, text: string) => void;
}) {
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between">
        <span className="label">{title}</span>
        <button
          type="button"
          onClick={() => onCopy(id, body)}
          className="flex items-center gap-1 border border-hair px-2 py-1 label text-muted transition-colors hover:border-ink hover:text-ink"
        >
          {copied === id ? <Check size={11} /> : <Copy size={11} />}
          {copied === id ? "copied" : "copy"}
        </button>
      </div>
      <pre className="mt-1.5 overflow-x-auto border border-hair bg-bake px-3 py-2.5 font-mono text-[11px] leading-relaxed text-muted inset-well">
        {body}
      </pre>
    </div>
  );
}
