"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { PhoneOff } from "lucide-react";
import type { Call, Destination, Disposition, Phase } from "@/lib/types";
import { Chip, Jack, Lamp, PanelHead, Screw } from "./ui";

export default function PatchPanel({
  destinations,
  dispositions,
  call,
  state,
  failed,
  armedId,
  onDispose,
}: {
  destinations: Destination[];
  dispositions: Disposition[];
  call: Call | null;
  state: Phase;
  failed: boolean;
  armedId: number | null;
  onDispose: (code: string) => void;
}) {
  const [selected, setSelected] = useState<string>("HUP-ABN");
  const live = state === "verifying" || state === "ringing";
  const routed = state === "transferred";
  const released = state === "disposed";

  const armed =
    destinations.find((d) => d.id === armedId) ??
    destinations.find((d) => d.enabled) ??
    null;

  return (
    <div className="flex h-full flex-col border-hair bg-panel/40 lg:border-l">
      <PanelHead
        title="Patch field"
        right={
          <span className="flex items-center gap-2">
            <Lamp on={routed} tone="verd" size={8} label="IN" />
            <Lamp on={released} tone="red" size={8} label="REL" pulse />
          </span>
        }
      />

      {/* inbound line jack */}
      <div className="flex items-center gap-3 border-b border-hair bg-bezel/50 px-3 py-2.5">
        <Jack lit={state !== "idle"} tone={failed ? "red" : "amber"} />
        <div className="min-w-0">
          <p className="label">Inbound line</p>
          <p className="truncate font-mono text-[11px] text-ink">
            {call ? call.callerNumber : "no call on the line"}
          </p>
        </div>
        <span className="ml-auto">
          <Chip tone={failed ? "red" : state === "verifying" ? "amber" : "muted"}>
            {state === "idle" ? "idle" : failed ? "released" : state}
          </Chip>
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto max-lg:min-h-[340px]">
        <ul>
          {destinations.map((d) => {
            const isTarget = routed && call?.destinationId === d.id;
            const isArmed = !routed && armed?.id === d.id && live;
            const tone = isTarget ? "verd" : isArmed ? "amber" : "off";
            const cordOn = isTarget || isArmed;
            return (
              <li
                key={d.id}
                className="flex items-center gap-2.5 border-b border-hair/70 px-3 py-3"
                style={{
                  background: isTarget ? "color-mix(in srgb, var(--color-verd) 9%, transparent)" : undefined,
                }}
              >
                {/* patch cord: bus line → jack */}
                <svg
                  viewBox="0 0 30 44"
                  width="30"
                  height="44"
                  className="shrink-0"
                  aria-hidden="true"
                >
                  <path d="M5 0 L5 44" stroke="var(--color-stub)" strokeWidth="2" />
                  <motion.path
                    d="M5 6 C 5 26, 26 20, 26 34"
                    fill="none"
                    stroke={isTarget ? "var(--color-verd)" : isArmed ? "var(--color-amber)" : "var(--color-hair)"}
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    initial={false}
                    animate={
                      cordOn
                        ? { pathLength: 1, opacity: 1 }
                        : { pathLength: 0.18, opacity: 0.55 }
                    }
                    transition={{ duration: 0.7, ease: [0.2, 0.9, 0.25, 1] }}
                  />
                  <circle
                    cx="5"
                    cy="6"
                    r="2.4"
                    fill={cordOn ? (isTarget ? "var(--color-verd)" : "var(--color-amber)") : "var(--color-hair)"}
                  />
                </svg>

                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <p
                      className="truncate text-[13px] font-semibold tracking-tight"
                      style={{ color: d.enabled ? "var(--color-ink)" : "var(--color-faint)" }}
                    >
                      {d.name}
                    </p>
                    <span className="font-mono text-[11px] text-amber tabular">
                      {d.extension}
                    </span>
                  </div>
                  <p className="label mt-1 truncate">
                    {d.group} · jack {d.jack} · pri {d.priority}
                  </p>
                  {isTarget ? (
                    <p className="mt-1.5 font-mono text-[11px] text-verd">
                      ← call patched through
                    </p>
                  ) : null}
                  {!d.enabled ? (
                    <p className="mt-1.5 font-mono text-[11px] text-lampred">
                      destination disabled
                    </p>
                  ) : null}
                </div>
                <Jack lit={cordOn} tone={isTarget ? "verd" : "amber"} size={22} />
              </li>
            );
          })}
        </ul>

        {/* disposition register */}
        <div className="border-b border-hair bg-panel/70 px-3 py-2">
          <div className="flex items-center gap-2">
            <Screw />
            <span className="label">Disposition register</span>
          </div>
        </div>

        <ul className="px-3 py-2">
          {dispositions.map((d) => {
            const isCurrent = call?.dispositionCode === d.code;
            const transfer = d.kind === "transfer";
            const tone = transfer ? "var(--color-verd)" : "var(--color-lampred)";
            return (
              <li key={d.code} className="py-1.5">
                <button
                  type="button"
                  disabled={!live}
                  onClick={() => onDispose(d.code)}
                  title={d.note}
                  className="group flex w-full items-start gap-2 text-left disabled:cursor-default"
                >
                  <span
                    className="mt-[3px] h-2 w-2 shrink-0 rounded-full transition-all"
                    style={{
                      background: isCurrent ? tone : "var(--color-stub)",
                      boxShadow: isCurrent ? `0 0 8px ${tone}` : "inset 0 1px 2px #000",
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span
                        className="font-mono text-[11px] font-medium"
                        style={{ color: isCurrent ? tone : "var(--color-muted)" }}
                      >
                        {d.code}
                      </span>
                      <span
                        className="truncate text-[11px] uppercase tracking-[0.08em]"
                        style={{ color: isCurrent ? "var(--color-ink)" : "var(--color-faint)" }}
                      >
                        {d.label}
                      </span>
                    </span>
                    <span className="mt-0.5 block font-mono text-[10px] leading-snug text-muted opacity-70 group-hover:opacity-100">
                      {d.note}
                    </span>
                  </span>
                  {live && !isCurrent ? (
                    <span className="label mt-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                      set
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <HandoffCard call={call} />

      <div className="border-t border-hair bg-panel px-3 py-3">
        <div className="mb-2 flex items-center gap-2">
          <Screw />
          <span className="label">Manual release</span>
        </div>
        <div className="flex gap-1.5">
          <select
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            disabled={!live}
            className="min-w-0 flex-1 border border-hair bg-bake px-2 py-2 font-mono text-[11px] text-ink outline-none focus:border-lampred disabled:opacity-50"
          >
            {dispositions
              .filter((d) => d.kind === "hangup")
              .map((d) => (
                <option key={d.code} value={d.code}>
                  {d.code} — {d.label}
                </option>
              ))}
          </select>
          <button
            type="button"
            disabled={!live}
            onClick={() => onDispose(selected)}
            className="flex items-center gap-1.5 border border-lampred/70 bg-lampred/15 px-3 py-2 label text-lampred transition-colors hover:bg-lampred/30 disabled:opacity-35"
          >
            <PhoneOff size={12} /> Release
          </button>
        </div>
        <p className="mt-2 font-mono text-[10px] leading-snug text-muted">
          A disposition is minted on every exit — nothing leaves this line unclassified.
        </p>
      </div>
    </div>
  );
}

/* ---- seamless handoff: what the specialist sees the moment the call lands ---------------- */

type HandoffView = {
  reason: string;
  priority: "urgent" | "high" | "normal";
  verified: boolean;
  checks: Array<{ label: string; result: string }>;
  callerWords: string[];
  callerNeeds: string[];
  feeling: string;
  language: string | null;
  riskFlag: string | null;
  suggestedOpening: string;
};

function HandoffCard({ call }: { call: Call | null }) {
  const h = (call?.meta as { handoff?: HandoffView } | null)?.handoff;
  if (!h) return null;
  const tone = h.priority === "urgent" ? "red" : h.priority === "high" ? "amber" : "muted";
  return (
    <div className="border-t border-hair bg-bake/60 px-3 py-3 font-mono text-[11px] leading-relaxed">
      <div className="mb-1.5 flex items-center gap-2">
        <Screw />
        <span className="label">Handoff to specialist</span>
        <span className="ml-auto">
          <Chip tone={tone}>{h.priority}</Chip>
        </span>
      </div>
      <p className="text-ink">{h.reason}</p>
      <p className="text-muted">
        {h.verified ? "verified" : "NOT verified"} · caller seems {h.feeling}
        {h.language ? ` · language: ${h.language}` : ""}
      </p>
      {h.riskFlag ? <p className="text-lampred">risk: {h.riskFlag}</p> : null}
      {h.callerNeeds.length ? <p className="text-ink">needs: {h.callerNeeds.join("; ")}</p> : null}
      <p className="mt-1 text-muted">
        {h.checks.map((c) => `${c.label.split(" ")[0]} ${c.result === "passed" ? "✓" : c.result === "failed" ? "✗" : "·"}`).join("  ")}
      </p>
      {h.callerWords.length ? (
        <p className="mt-1 text-muted">
          said: {h.callerWords.map((w) => `“${w}”`).join(" ")}
        </p>
      ) : null}
      <p className="mt-1.5 border-l-2 border-amber/60 pl-2 text-ink">{h.suggestedOpening}</p>
    </div>
  );
}
