"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Mic, MicOff, Phone, Send } from "lucide-react";
import type {
  Call,
  CallEvent,
  Destination,
  Disposition,
  Member,
  Phase,
  Question,
} from "@/lib/types";
import { Chip, LevelBars, Lamp, fmtClock, fmtDuration } from "./ui";

export interface TtsState {
  provider: "custom" | "mock" | null;
  latencyMs: number;
  detail: string;
  speaking: boolean;
}

export interface EvalResult {
  pass: boolean;
  score: number;
  detail: string;
  attempt: number;
  max: number;
}

/** Ticks once a second while a call is on the line. */
function useElapsed(call: Call | null, live: boolean) {
  // the clock lives in state (set by the interval), so rendering stays pure
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  if (!call) return "—";
  const end = call.endedAt ? new Date(call.endedAt).getTime() : Math.max(now, new Date(call.startedAt).getTime());
  return fmtDuration(end - new Date(call.startedAt).getTime());
}

export default function Instrument({
  call,
  events,
  member,
  question,
  state,
  disposition,
  destination,
  lastEval,
  tts,
  busy,
  listening,
  draft,
  setDraft,
  onAnswer,
  onSend,
  onMic,
  handsFree = false,
  onHandsFree,
}: {
  call: Call | null;
  events: CallEvent[];
  member: Member | null;
  question: (Question & { attempt?: number }) | null;
  state: Phase;
  disposition: Disposition | null;
  destination: Destination | null;
  lastEval: EvalResult | null;
  tts: TtsState;
  busy: boolean;
  listening: boolean;
  draft: string;
  setDraft: (v: string) => void;
  onAnswer: () => void;
  onSend: () => void;
  onMic: () => void;
  handsFree?: boolean;
  onHandsFree?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events.length, question?.id]);

  const live = state === "verifying" || state === "ringing";
  const terminal = state === "transferred" || state === "disposed";
  const verified = state === "transferred";
  const talkTime = useElapsed(call, live);

  const suggestions = buildSuggestions(question, member, call);

  return (
    <div className="flex h-full min-h-0 flex-col bg-bake">
      {/* ---- screen pop ------------------------------------------------ */}
      <div className="relative border-b border-hair bg-panel/60">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.16]"
          style={{
            backgroundImage: "var(--texture-steel)",
            backgroundSize: "460px",
            mixBlendMode: "overlay",
          }}
          aria-hidden="true"
        />
        <div className="relative flex flex-wrap items-start gap-x-8 gap-y-3 px-4 py-3">
          <div className="min-w-[190px]">
            <span className="label">Calling party</span>
            <p className="mt-1 font-mono text-[15px] tracking-tight text-ink tabular">
              {call ? call.callerNumber : "— — —"}
            </p>
            <p className="mt-1 font-mono text-[11px] text-muted">
              {call
                ? `#${String(call.id).padStart(5, "0")} · ${call.source} · ${fmtClock(call.startedAt)}`
                : "no leg established"}
            </p>
          </div>

          <div className="flex-1">
            <span className="label">CTI screen pop · member dossier</span>
            {member ? (
              <dl className="mt-1 flex flex-wrap gap-x-6 gap-y-1.5">
                <Field k="Member" v={member.name} strong />
                <Field k="No." v={member.memberNo} />
                <Field k="DOB" v={member.dob} />
                <Field k="Last 4" v={member.last4} />
                <Field k="Product" v={member.product} />
                <Field k="Branch" v={member.branch} />
                <Field k="On file" v={member.phone} />
                <Field
                  k="Risk"
                  v={member.riskFlag ?? "clear"}
                  tone={member.riskFlag ? "var(--color-lampred)" : "var(--color-verd)"}
                />
              </dl>
            ) : (
              <p className="mt-1 font-mono text-[12px] text-muted">
                no CTI match — verification will run against an empty dossier
              </p>
            )}
          </div>

          <div className="min-w-[150px] border-l border-hair pl-4">
            <span className="label">One-time code issued</span>
            <p className="mt-1 font-mono text-[22px] leading-none tracking-[0.2em] text-amber tabular">
              {call?.otp ?? "——————"}
            </p>
            <p className="mt-1.5 font-mono text-[10px] text-muted">
              SMS → {member?.phone ?? call?.callerNumber ?? "—"}
            </p>
            <div className="mt-2 flex items-center gap-2">
              <LevelBars active={tts.speaking || listening} height={14} />
              <span className="label">
                {tts.provider === "custom" ? "your tts" : tts.provider ? "local tts" : "tts idle"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ---- lamp bank ------------------------------------------------- */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-hair bg-bezel/40 px-4 py-2.5">
        <Lamp on={!!call} tone="amber" label="Ringing" pulse={state === "ringing"} />
        <Lamp on={state === "verifying"} tone="amber" label="Answering" />
        <Lamp on={state === "verifying"} tone="amber" label="Verifying" pulse={!!question} />
        <Lamp on={state === "transferred"} tone="verd" label="Transfer" />
        <Lamp on={state === "disposed"} tone="red" label="Dispose" pulse={state === "disposed"} />
        <span className="ml-auto flex items-center gap-3">
          <Chip tone={verified ? "verd" : terminal ? "red" : "amber"}>
            {state === "idle"
              ? "line idle"
              : verified
                ? "call patched"
                : state === "disposed"
                  ? "call disposed"
                  : `step ${(call?.step ?? 0) + 1}`}
          </Chip>
          <span className="font-mono text-[11px] text-muted tabular">talk time {talkTime}</span>
        </span>
      </div>

      {/* ---- transcript ------------------------------------------------ */}
      <div className="relative min-h-0 flex-1 max-lg:min-h-[440px]">
      <div ref={scrollRef} className="h-full overflow-y-auto px-4 py-4">
        {!call ? (
          <IdleState onAnswer={onAnswer} busy={busy} />
        ) : (
          <div className="mx-auto flex max-w-[720px] flex-col gap-3.5">
            {events.map((e) => (
              <EventRow key={e.id} event={e} />
            ))}
            {busy && state === "verifying" ? (
              <div className="flex items-center gap-2.5 pl-1">
                <span className="label lamp-pulse text-amber">agent listening</span>
                <LevelBars active bars={7} height={13} />
              </div>
            ) : null}
          </div>
        )}

        <AnimatePresence>
          {terminal && call ? (
            <motion.div
              className="pointer-events-none absolute inset-0 grid place-items-center px-4"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              <Stamp
                verified={verified}
                code={call.dispositionCode ?? ""}
                label={disposition?.label ?? (verified ? "VERIFIED" : "DISPOSED")}
                destination={destination}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      </div>

      {/* ---- question + composer --------------------------------------- */}
      <div className="border-t border-hair bg-panel/70">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2">
          <span className="label">Now asking</span>
          <span className="font-mono text-[12px] text-amber">
            {state === "verifying" && question
              ? question.prompt
              : state === "verifying"
                ? "…"
                : terminal
                  ? disposition?.kind === "transfer"
                    ? "holding for the destination group"
                    : "line released"
                  : "line idle"}
          </span>
          {question && state === "verifying" ? (
            <span className="ml-auto flex items-center gap-2">
              <Chip>{question.label}</Chip>
              <Chip tone="amber">
                attempt {question.attempt ?? 1}/{question.maxAttempts}
              </Chip>
            </span>
          ) : null}
        </div>

        {lastEval && state === "verifying" ? (
          <p
            className="px-4 pb-1.5 font-mono text-[11px]"
            style={{ color: lastEval.pass ? "var(--color-verd)" : "var(--color-lampred)" }}
          >
            {lastEval.pass ? "✓" : "✕"} {lastEval.detail}
          </p>
        ) : null}

        {live ? (
          <div className="px-4 pt-1 pb-3">
            {suggestions.length ? (
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="label mr-1">caller says</span>
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => {
                      setDraft(s);
                      inputRef.current?.focus();
                    }}
                    className="border border-hair bg-bake px-2 py-1 font-mono text-[11px] text-muted transition-colors hover:border-amber hover:text-amber"
                  >
                    “{s}”
                  </button>
                ))}
              </div>
            ) : null}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                onSend();
              }}
              className="flex items-stretch gap-1.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 border border-hair bg-bake px-3 inset-well focus-within:border-amber">
                <span className="label shrink-0">stt ▸</span>
                <input
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={listening ? "listening…" : "type the caller's answer"}
                  className="min-w-0 flex-1 bg-transparent py-2.5 font-mono text-[13px] text-ink outline-none placeholder:text-muted/70"
                />
              </div>
              <button
                type="button"
                onClick={onMic}
                disabled={busy}
                aria-label="Speak the caller's answer"
                className={`flex items-center gap-1.5 border px-3 label transition-colors disabled:opacity-40 ${
                  listening
                    ? "border-lampred bg-lampred/20 text-lampred"
                    : "border-hair text-muted hover:border-ink hover:text-ink"
                }`}
              >
                {listening ? <MicOff size={14} /> : <Mic size={14} />}
                {listening ? "stop" : "mic"}
              </button>
              {onHandsFree ? (
                <button
                  type="button"
                  onClick={onHandsFree}
                  aria-pressed={handsFree}
                  title="Hands-free: barge-in, automatic turn-taking, listening cues"
                  className={`flex items-center gap-1.5 border px-3 label transition-colors ${
                    handsFree ? "border-verd bg-verd/20 text-verd" : "border-hair text-muted hover:border-ink hover:text-ink"
                  }`}
                >
                  <span className={`inline-block h-1.5 w-1.5 rounded-full ${handsFree ? "bg-verd lamp-pulse" : "bg-hair"}`} />
                  live
                </button>
              ) : null}
              <button
                type="submit"
                disabled={busy || !draft.trim()}
                className="flex items-center gap-1.5 border border-amber/70 bg-amber/18 px-4 label text-amber transition-colors hover:bg-amber/30 disabled:opacity-35"
              >
                <Send size={13} /> send
              </button>
            </form>
            <p className="mt-1.5 font-mono text-[10px] text-muted">
              utterance → {tts.provider === "custom" ? "your STT" : "typed stand-in"} → verdict →{" "}
              {tts.provider === "custom" ? "your TTS" : "local synthesiser"}
            </p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3 px-4 pt-1 pb-3">
            <button
              type="button"
              onClick={onAnswer}
              disabled={busy}
              className="flex items-center gap-2 border border-amber bg-amber/20 px-4 py-2.5 label text-amber transition-colors hover:bg-amber/35 disabled:opacity-40"
            >
              <Phone size={14} /> {busy ? "answering…" : "answer inbound call"}
            </button>
            <p className="font-mono text-[11px] leading-snug text-muted">
              or POST a live SIP leg to{" "}
              <span className="text-ink">/api/webhooks/inbound</span> — the ladder picks it up
              automatically.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function Field({ k, v, tone, strong }: { k: string; v: string; tone?: string; strong?: boolean }) {
  return (
    <div>
      <dt className="label">{k}</dt>
      <dd
        className={`mt-0.5 font-mono text-[12px] tabular ${strong ? "text-ink" : "text-muted"}`}
        style={tone ? { color: tone } : undefined}
      >
        {v}
      </dd>
    </div>
  );
}

function EventRow({ event }: { event: CallEvent }) {
  const t = fmtClock(event.at);
  const meta = (event.meta ?? {}) as Record<string, unknown>;

  if (event.kind === "transfer" || event.kind === "hangup") {
    const good = event.kind === "transfer";
    const c = good ? "var(--color-verd)" : "var(--color-lampred)";
    return (
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        className="border-y px-3 py-2.5"
        style={{ borderColor: `color-mix(in srgb, ${c} 40%, transparent)`, background: `color-mix(in srgb, ${c} 8%, transparent)` }}
      >
        <div className="flex items-baseline justify-between gap-3">
          <span
            className="text-[13px] font-extrabold tracking-[0.14em] uppercase"
            style={{ color: c }}
          >
            {event.text}
          </span>
          <span className="font-mono text-[10px] text-muted tabular">{t}</span>
        </div>
      </motion.div>
    );
  }

  if (event.kind === "tts" || event.kind === "stt") {
    const isCustomer = event.kind === "stt";
    return (
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28 }}
        className={`pl-3 ${isCustomer ? "" : "border-l-2 border-amber/70"}`}
      >
        <div className="flex items-baseline gap-2">
          <span className="label" style={{ color: isCustomer ? "var(--color-muted)" : "var(--color-amber)" }}>
            {isCustomer ? "caller" : "patchbay"}
          </span>
          <span className="font-mono text-[10px] text-muted tabular">{t}</span>
          {typeof meta.score === "number" ? (
            <span
              className="font-mono text-[10px]"
              style={{ color: meta.pass === false ? "var(--color-lampred)" : "var(--color-verd)" }}
            >
              conf {(Number(meta.score) * 100).toFixed(0)}%
            </span>
          ) : null}
          {meta.provider ? (
            <span className="font-mono text-[10px] text-muted">
              {String(meta.provider)} · {String(meta.latencyMs ?? 0)}ms
            </span>
          ) : null}
        </div>
        <p
          className={
            isCustomer
              ? "mt-1 font-voice text-[19px] leading-snug text-ink italic"
              : "mt-1 font-mono text-[13px] leading-relaxed text-ink/90"
          }
        >
          {event.text}
        </p>
      </motion.div>
    );
  }

  const pass = meta.pass;
  const c =
    event.kind === "eval"
      ? pass === true
        ? "var(--color-verd)"
        : pass === false
          ? "var(--color-lampred)"
          : "var(--color-muted)"
      : event.kind === "ring"
        ? "var(--color-amber)"
        : "var(--color-muted)";

  return (
    <div className="flex items-baseline gap-2.5 font-mono text-[11px] leading-relaxed">
      <span className="w-[52px] shrink-0 text-muted tabular">{t}</span>
      <span className="shrink-0" style={{ color: c }}>
        {event.kind === "ring"
          ? "◇ ring"
          : event.kind === "answer"
            ? "◆ answer"
            : event.kind === "eval"
              ? "▸ check"
              : event.kind === "note"
                ? "· note"
                : "·"}
      </span>
      <span className="text-muted" style={{ color: c === "var(--color-muted)" ? undefined : c }}>
        {event.text}
      </span>
    </div>
  );
}

function Stamp({
  verified,
  code,
  label,
  destination,
}: {
  verified: boolean;
  code: string;
  label: string;
  destination: Destination | null;
}) {
  const c = verified ? "var(--color-stamp-ok)" : "var(--color-stamp-bad)";
  return (
    <motion.div
      initial={{ scale: 1.75, opacity: 0, rotate: -16 }}
      animate={{ scale: 1, opacity: 1, rotate: -6 }}
      exit={{ scale: 1.1, opacity: 0 }}
      transition={{ type: "spring", stiffness: 300, damping: 17, mass: 0.75 }}
      className="relative select-none"
      style={{
        background: "var(--color-paper)",
        color: c,
        boxShadow: "0 18px 40px rgba(0,0,0,.55)",
        border: `4px double ${c}`,
        padding: "14px 26px",
        backgroundImage:
          "repeating-linear-gradient(45deg, color-mix(in srgb, var(--color-paperink) 5%, transparent) 0 2px, transparent 2px 5px)",
      }}
    >
      <p
        className="text-center font-extrabold uppercase"
        style={{ fontSize: "clamp(1.5rem,4.2vw,2.9rem)", letterSpacing: "0.1em", lineHeight: 1 }}
      >
        {code || (verified ? "VERIFIED" : "DISPOSED")}
      </p>
      <p
        className="mt-2 text-center font-semibold uppercase"
        style={{ fontSize: "clamp(.6rem,1.3vw,.82rem)", letterSpacing: "0.2em" }}
      >
        {label}
      </p>
      <p
        className="mt-1 text-center font-mono uppercase"
        style={{ fontSize: "clamp(.55rem,1.1vw,.7rem)", letterSpacing: "0.14em", opacity: 0.8 }}
      >
        {verified && destination
          ? `patched → ext ${destination.extension} · jack ${destination.jack}`
          : "call released · no transfer"}
      </p>
    </motion.div>
  );
}

/** A field of jacks and patch cords, drawn in the theme's own colours (no image files). */
function JackField() {
  const cols = 9;
  const rows = 5;
  const cords = [
    { a: [2, 1], b: [6, 3], c: "var(--color-amber)" },
    { a: [4, 0], b: [8, 2], c: "var(--color-verd)" },
    { a: [5, 4], b: [7, 1], c: "var(--color-lampred)" },
    { a: [3, 3], b: [6, 0], c: "var(--color-verd)" },
  ];
  const x = (i: number) => 90 + i * 58;
  const y = (j: number) => 60 + j * 62;
  return (
    <svg className="absolute inset-y-0 right-0 h-full w-[78%]" viewBox="0 0 600 380" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" style={{ opacity: 0.6 }}>
      <rect width="600" height="380" fill="var(--color-panel)" />
      {Array.from({ length: rows }).map((_, j) =>
        Array.from({ length: cols }).map((__, i) => (
          <g key={`${i}-${j}`}>
            <circle cx={x(i)} cy={y(j)} r="13" fill="var(--color-well)" stroke="var(--color-hair-strong)" strokeWidth="1.5" />
            <circle cx={x(i)} cy={y(j)} r="5" fill="var(--color-void)" />
            <circle cx={x(i) + 20} cy={y(j) - 14} r="3.2" fill={(i * 7 + j * 3) % 5 === 0 ? "var(--color-amber)" : "var(--color-stub)"} />
          </g>
        )),
      )}
      {cords.map(({ a, b, c }, k) => (
        <path
          key={k}
          d={`M${x(a[0])},${y(a[1])} C${x(a[0])},${y(a[1]) + 150} ${x(b[0])},${y(b[1]) + 150} ${x(b[0])},${y(b[1])}`}
          fill="none"
          stroke={c}
          strokeWidth="5"
          strokeLinecap="round"
          opacity="0.85"
        />
      ))}
    </svg>
  );
}

function IdleState({ onAnswer, busy }: { onAnswer: () => void; busy: boolean }) {
  return (
    <div className="relative -mx-4 -my-4 h-full min-h-[340px] overflow-hidden">
      <JackField />
      <div
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(90deg, var(--color-bake) 12%, color-mix(in srgb, var(--color-bake) 86%, transparent) 46%, color-mix(in srgb, var(--color-bake) 35%, transparent) 100%)",
        }}
      />
      <div className="relative flex h-full flex-col justify-center px-6 py-10">
        <span className="label">Line idle · trunk meridian-pstn-01 registered</span>
        <h1
          className="mt-3 font-extrabold uppercase leading-[0.92]"
          style={{ fontSize: "clamp(2.2rem,5.4vw,4rem)", letterSpacing: "-0.02em" }}
        >
          Answer,
          <br />
          <span className="text-amber">verify,</span>
          <br />
          then patch
          <br />
          or release.
        </h1>
        <p className="mt-4 max-w-md font-mono text-[12.5px] leading-relaxed text-muted">
          One agent on the line: it greets the caller, walks the verification ladder over your own
          TTS and STT, then either plugs the leg into a destination group or disposes it with a
          dedicated code.
        </p>
        <div className="mt-5">
          <button
            type="button"
            onClick={onAnswer}
            disabled={busy}
            className="flex items-center gap-2 border border-amber bg-amber/20 px-5 py-3 label text-amber transition-colors hover:bg-amber/40 disabled:opacity-40"
          >
            <Phone size={14} /> {busy ? "answering…" : "answer inbound call"}
          </button>
        </div>
      </div>
    </div>
  );
}

function buildSuggestions(
  question: (Question & { attempt?: number }) | null,
  member: Member | null,
  call: Call | null,
): string[] {
  if (!question) return [];
  switch (question.kind) {
    case "confirm":
      // the second one is the deliberate failure path
      return ["Yes, that's me", "No"];
    case "dob":
      return member ? [member.dob, longDate(member.dob)] : [];
    case "last4":
      return member ? [member.last4, spellOut(member.last4)] : [];
    case "otp":
      return call?.otp ? [call.otp] : [];
    case "name":
      return member ? [member.name] : [];
    default:
      return member ? [member.branch] : [];
  }
}

const MONTH_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "1987-03-14" → "14 March 1987" — the way a person actually says it. */
function longDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${d} ${MONTH_LONG[m - 1]} ${y}`;
}

const NINE = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

function spellOut(v: string) {
  return v
    .split("")
    .map((c) => NINE[Number(c)] ?? c)
    .join(" ");
}
