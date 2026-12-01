"use client";

import { useEffect, useState } from "react";
import { Settings2, PhoneIncoming } from "lucide-react";
import type { Phase, SpeechStatus } from "@/lib/types";
import { Lamp, Logo, Screw } from "./ui";
import AgentName from "./agent-name";
import ThemeSwitcher from "./theme-switcher";

/** LLM status: which provider/model is configured (provider-independent; optional per playbook). */
function LlmLamp() {
  const [llm, setLlm] = useState<{ enabled: boolean; profiles: Array<{ name: string; model: string }> } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/llm", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => alive && setLlm(d))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const on = !!llm?.enabled;
  const model = llm?.profiles?.[0]?.model ?? "";
  return <Lamp on={on} tone={on ? "verd" : "off"} label={on ? "LLM" : "LLM off"} title={on ? `LLM provider: ${llm!.profiles.map((p) => `${p.name} (${p.model})`).join(", ")}` : "No LLM configured: playbooks run on their own data"} pulse={false} key={model} />;
}

export default function TopBar({
  speech,
  state,
  onAnswer,
  onOpenSettings,
  busy,
}: {
  speech: SpeechStatus;
  state: Phase;
  onAnswer: () => void;
  onOpenSettings: () => void;
  busy: boolean;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const live = state === "verifying" || state === "ringing";

  return (
    <header className="relative z-20 shrink-0 border-b border-hair bg-panel">
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.2]"
        style={{ backgroundImage: "var(--texture-steel)", backgroundSize: "520px" }}
        aria-hidden="true"
      />
      <div className="relative flex flex-wrap items-center gap-x-5 gap-y-2 px-3 py-2.5">
        <div className="flex items-center gap-2.5">
          <Logo size={30} />
          <div className="leading-none">
            <AgentName />
            <p className="label mt-1">MMA Voice Agent Console</p>
          </div>
        </div>

        <span className="hidden h-8 w-px bg-hair sm:block" />

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
          <Lamp on tone="verd" label="SIP trunk" />
          <Lamp on={speech.sttConfigured} tone={speech.sttConfigured ? "amber" : "off"} label={`STT ${speech.mode === "speech-service" ? "MMA" : speech.sttConfigured ? "custom" : "mock"}`} title="MMA Speech Recognition Engine (in-house)" />
          <Lamp on={speech.ttsConfigured} tone={speech.ttsConfigured ? "amber" : "off"} label={`TTS ${speech.mode === "speech-service" ? "MMA" : speech.ttsConfigured ? "custom" : "mock"}`} title="MMA Voice Synthesis Engine (in-house)" />
          <LlmLamp />
          <Lamp on tone="verd" label="DB" />
          <Lamp on={live} tone={live ? "amber" : "off"} label={live ? "line busy" : "line idle"} pulse={live} />
        </div>

        <div className="ml-auto flex items-center gap-3">
          <span className="hidden font-mono text-[13px] text-ink tabular sm:inline">
            {now.toLocaleTimeString("en-GB", { hour12: false })}
          </span>
          <span className="hidden font-mono text-[11px] text-muted md:inline">
            {now.toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short" }).toUpperCase()}
          </span>
          <ThemeSwitcher />
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex items-center gap-1.5 border border-hair px-2.5 py-2 label text-muted transition-colors hover:border-ink hover:text-ink"
          >
            <Settings2 size={13} /> speech
          </button>
          <button
            type="button"
            onClick={onAnswer}
            disabled={busy || live}
            className="flex items-center gap-2 border border-amber/70 bg-amber/18 px-3.5 py-2 label text-amber transition-colors hover:bg-amber/32 disabled:opacity-35"
          >
            <PhoneIncoming size={13} className={live ? "ring-shake" : ""} />
            {live ? "on line" : "answer"}
          </button>
          <Screw className="hidden sm:block" />
        </div>
      </div>
    </header>
  );
}
