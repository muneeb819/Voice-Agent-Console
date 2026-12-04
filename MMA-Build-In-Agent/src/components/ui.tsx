"use client";

import type { ReactNode } from "react";

export const TONE: Record<string, string> = {
  amber: "var(--color-amber)",
  verd: "var(--color-verd)",
  red: "var(--color-lampred)",
  ink: "var(--color-ink)",
  off: "var(--color-paperink)",
};

export function Screw({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 12 12" className={`h-2.5 w-2.5 shrink-0 ${className}`} aria-hidden="true">
      <circle cx="6" cy="6" r="5" fill="var(--color-well)" stroke="var(--color-hair-strong)" strokeWidth="1" />
      <path d="M3.3 7.6 L8.7 4.4" stroke="var(--color-faint)" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export function Lamp({
  on,
  tone = "amber",
  label,
  pulse = false,
  size = 9,
  title,
}: {
  on: boolean;
  tone?: keyof typeof TONE | string;
  label?: string;
  pulse?: boolean;
  size?: number;
  title?: string;
}) {
  const c = TONE[tone] ?? tone;
  return (
    <span className="flex items-center gap-2" title={title}>
      <span
        className={`inline-block rounded-full ${on && pulse ? "lamp-pulse" : ""} ${
          on && !pulse ? "lamp-breathe" : ""
        }`}
        style={{
          width: size,
          height: size,
          background: on ? c : "var(--color-paperink)",
          boxShadow: on
            ? `0 0 9px 1px color-mix(in srgb, ${c} 60%, transparent), inset 0 0 3px rgba(255,255,255,.55)`
            : "inset 0 1px 2px rgba(0,0,0,.9)",
          border: "1px solid rgba(0,0,0,.6)",
        }}
        aria-hidden="true"
      />
      {label ? (
        <span
          className="label engraved"
          style={{ color: on ? c : undefined }}
        >
          {label}
        </span>
      ) : null}
    </span>
  );
}

export function PanelHead({
  title,
  right,
  tone = "ink",
}: {
  title: string;
  right?: ReactNode;
  tone?: string;
}) {
  const c = TONE[tone] ?? tone;
  return (
    <div className="flex items-center justify-between gap-3 border-b border-hair bg-panel/70 px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Screw />
        <h2 className="label engraved truncate" style={{ color: c }}>
          {title}
        </h2>
      </div>
      {right ? <div className="flex shrink-0 items-center gap-2">{right}</div> : null}
    </div>
  );
}

export function Jack({
  lit = false,
  tone = "amber",
  size = 24,
}: {
  lit?: boolean;
  tone?: string;
  size?: number;
}) {
  const c = TONE[tone] ?? tone;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="var(--color-void)" stroke="var(--color-hair-strong)" strokeWidth="1" />
      <circle cx="12" cy="12" r="8.4" fill="var(--color-well)" stroke="var(--color-hair)" strokeWidth="1" />
      <circle cx="12" cy="12" r="4.6" fill={lit ? c : "var(--color-void)"} />
      {lit ? <circle cx="10.6" cy="10.6" r="1.5" fill="rgba(255,255,255,.7)" /> : null}
      <path
        d="M12 1.2 L12 4"
        stroke="var(--color-hair-strong)"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg viewBox="0 0 34 34" width={size} height={size} aria-label="MMA-Build-In-Agent">
      <rect x="0.5" y="0.5" width="33" height="33" fill="var(--color-well)" stroke="var(--color-hair)" />
      <circle cx="13" cy="15" r="8.6" fill="var(--color-bake)" stroke="var(--color-amber)" strokeWidth="1.8" />
      <circle cx="13" cy="15" r="3.6" fill="var(--color-amber)" />
      <path
        d="M21.4 15.6 C 28.6 16.6, 31.4 22, 27.4 27.4"
        stroke="var(--color-verd)"
        strokeWidth="2.4"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="27" cy="28.2" r="2.6" fill="var(--color-verd)" />
    </svg>
  );
}

export function LevelBars({
  active,
  bars = 9,
  height = 18,
  tone = "var(--color-amber)",
}: {
  active: boolean;
  bars?: number;
  height?: number;
  tone?: string;
}) {
  return (
    <span className="flex items-end gap-[3px]" style={{ height }} aria-hidden="true">
      {Array.from({ length: bars }).map((_, i) => (
        <span
          key={i}
          style={{
            width: 3,
            height: "100%",
            background: active ? tone : "var(--color-stub)",
            transformOrigin: "bottom",
            animation: active
              ? `bar ${320 + (i % 5) * 90}ms ease-in-out ${i * 45}ms infinite alternate`
              : undefined,
            opacity: active ? 1 : 0.55,
          }}
        />
      ))}
    </span>
  );
}

export function Chip({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: string;
}) {
  const c = TONE[tone];
  return (
    <span
      className="label inline-flex items-center border px-1.5 py-[3px] leading-none"
      style={{
        color: c ?? undefined,
        borderColor: c ? `color-mix(in srgb, ${c} 33%, transparent)` : "var(--color-hair)",
        background: c ? `color-mix(in srgb, ${c} 8%, transparent)` : "transparent",
      }}
    >
      {children}
    </span>
  );
}

export const fmtDuration = (ms?: number | null) => {
  if (ms == null) return "—";
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export const fmtClock = (d: string | Date) => {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleTimeString("en-GB", { hour12: false });
};

export const fmtDay = (d: string | Date) => {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short" }).toUpperCase();
};
