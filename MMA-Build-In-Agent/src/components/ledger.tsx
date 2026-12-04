"use client";

import type { Call, Destination } from "@/lib/types";
import { PanelHead, fmtClock, fmtDay, fmtDuration } from "./ui";

export default function Ledger({
  calls,
  destinations,
  activeId,
  onSelect,
}: {
  calls: Call[];
  destinations: Destination[];
  activeId: number | null;
  onSelect: (id: number) => void;
}) {
  return (
    <div className="shrink-0 border-t-2 border-hair bg-panel">
      <PanelHead
        title="Ticket ledger"
        right={
          <span className="font-mono text-[11px] text-muted tabular">
            {calls.length} tickets · newest first
          </span>
        }
      />
      <div className="flex gap-2.5 overflow-x-auto px-3 py-3">
        {calls.length === 0 ? (
          <p className="py-6 font-mono text-[11px] text-muted">
            No tickets yet — every disposition lands here.
          </p>
        ) : null}
        {calls.map((c, i) => {
          const dest = destinations.find((d) => d.id === c.destinationId) ?? null;
          const verified = c.verdict === "verified";
          const tone = verified ? "var(--color-stamp-ok)" : "var(--color-stamp-bad)";
          const active = c.id === activeId;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelect(c.id)}
              className={`ticket-in group relative w-[210px] shrink-0 overflow-hidden border-l-[3px] px-3 py-2.5 text-left transition-transform hover:-translate-y-0.5 ${
                active ? "-translate-y-0.5" : ""
              }`}
              style={{
                animationDelay: `${Math.min(i, 8) * 45}ms`,
                borderColor: active ? "var(--color-amber)" : tone,
                backgroundColor: "var(--color-paper)",
                backgroundImage: "var(--texture-paper)",
                backgroundSize: "cover",
                color: "var(--color-paperink)",
                boxShadow: active
                  ? "0 6px 18px rgba(0,0,0,.5)"
                  : "0 3px 10px rgba(0,0,0,.38)",
              }}
            >
              <span
                className="pointer-events-none absolute top-0 right-0 h-full w-[7px]"
                style={{
                  backgroundImage:
                    "radial-gradient(circle at 100% 50%, var(--color-bake) 3px, transparent 3.5px)",
                  backgroundSize: "7px 10px",
                }}
              />
              <div className="flex items-baseline justify-between">
                <span className="font-mono text-[11px] font-semibold tabular">
                  #{String(c.id).padStart(5, "0")}
                </span>
                <span className="font-mono text-[10px] opacity-70 tabular">
                  {fmtDay(c.startedAt)} {fmtClock(c.startedAt)}
                </span>
              </div>
              <p className="mt-1 truncate font-mono text-[11px] opacity-85">
                {c.callerNumber}
                {c.callerName ? ` · ${c.callerName}` : ""}
              </p>
              <div
                className="mt-2 border-y border-dashed py-1"
                style={{ borderColor: "color-mix(in srgb, var(--color-paperink) 35%, transparent)" }}
              >
                <p
                  className="truncate text-[13px] font-extrabold uppercase tracking-[0.1em]"
                  style={{ color: tone }}
                >
                  {c.dispositionCode ?? "IN PROGRESS"}
                </p>
                <p className="truncate font-mono text-[10px] uppercase tracking-[0.08em] opacity-75">
                  {dest ? `→ ${dest.name}` : verified ? "→ destination" : "no transfer"}
                </p>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between font-mono text-[10px]">
                <span className="uppercase tracking-[0.1em] opacity-70">{c.state}</span>
                <span className="tabular">{fmtDuration(c.durationMs)}</span>
              </div>
              {active ? (
                <span
                  className="absolute top-1.5 right-6 h-1.5 w-1.5 rounded-full lamp-pulse"
                  style={{ background: "var(--color-amber)" }}
                />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
