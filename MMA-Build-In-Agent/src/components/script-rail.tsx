"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import type { Flow, Phase, Question } from "@/lib/types";
import { Chip, PanelHead, Screw } from "./ui";

const KINDS = ["confirm", "name", "dob", "last4", "otp", "text"] as const;

const KIND_NOTE: Record<string, string> = {
  confirm: "yes / no affirmation",
  name: "fuzzy name match · 82%",
  dob: "date resolver",
  last4: "4 digits, spoken or DTMF",
  otp: "6 digit one-time code",
  text: "knowledge check vs dossier",
};

export default function ScriptRail({
  flow,
  questions,
  step,
  state,
  failed,
  onPatch,
  onAdd,
  onDelete,
  onMove,
  locked,
}: {
  flow: Flow;
  questions: Question[];
  step: number;
  state: Phase;
  failed: boolean;
  onPatch: (q: Question, patch: Partial<Question>) => Promise<void>;
  onAdd: (kind: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onMove: (id: number, dir: "up" | "down") => Promise<void>;
  locked: boolean;
}) {
  const [openId, setOpenId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Partial<Question>>({});
  const [busy, setBusy] = useState(false);
  const [newKind, setNewKind] = useState<string>("text");

  const openEditor = (q: Question) => {
    setOpenId(openId === q.id ? null : q.id);
    setDraft({
      prompt: q.prompt,
      retryPrompt: q.retryPrompt,
      maxAttempts: q.maxAttempts,
      required: q.required,
      label: q.label,
    });
  };

  const save = async (q: Question) => {
    setBusy(true);
    try {
      await onPatch(q, draft);
      setOpenId(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col border-hair bg-panel/40 lg:border-r">
      <PanelHead
        title="Verification ladder"
        right={<Chip tone="amber">{questions.length} checks</Chip>}
      />

      <div className="border-b border-hair px-3 py-2.5">
        <p className="font-mono text-[11px] leading-snug tracking-tight text-muted">
          {flow.name}
        </p>
        <p className="mt-1 font-mono text-[11px] text-amber">{flow.lineNumber}</p>
      </div>

      <ol className="min-h-0 flex-1 overflow-y-auto max-lg:min-h-[300px]">
        {questions.map((q, i) => {
          const done = state === "verifying" && i < step;
          const active = state === "verifying" && i === step;
          const dead = failed && i === step;
          const tone = dead ? "var(--color-lampred)" : active ? "var(--color-amber)" : done ? "var(--color-verd)" : "var(--color-hair)";
          return (
            <li key={q.id} className="relative border-b border-hair/70">
              <div
                className="absolute top-0 left-0 h-full w-[3px] transition-colors"
                style={{ background: tone }}
              />
              <button
                type="button"
                onClick={() => openEditor(q)}
                className="group flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-bezel/60"
              >
                <span
                  className="mt-[1px] flex h-5 w-5 shrink-0 items-center justify-center border font-mono text-[11px] tabular"
                  style={{
                    borderColor: tone,
                    color: tone,
                    background: active ? `${tone}1f` : "transparent",
                  }}
                >
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span
                      className="label truncate"
                      style={{ color: dead ? "var(--color-lampred)" : active ? "var(--color-amber)" : "var(--color-ink)" }}
                    >
                      {q.label}
                    </span>
                    {active ? (
                      <span className="label lamp-pulse" style={{ color: "var(--color-amber)" }}>
                        ●
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-1 block font-mono text-[11px] leading-snug text-muted">
                    {q.prompt}
                  </span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Chip>{q.kind}</Chip>
                    <Chip tone={q.required ? "amber" : "muted"}>
                      {q.required ? "required" : "optional"}
                    </Chip>
                    <Chip>{q.maxAttempts} attempts</Chip>
                  </span>
                </span>
                <ChevronDown
                  size={13}
                  className={`mt-1 shrink-0 text-muted transition-transform ${
                    openId === q.id ? "rotate-180" : ""
                  }`}
                />
              </button>

              <AnimatePresence initial={false}>
                {openId === q.id ? (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.22, ease: [0.2, 0.9, 0.25, 1] }}
                    className="overflow-hidden bg-bezel/70"
                  >
                    <div className="space-y-2 border-t border-hair px-3 py-3">
                      <Field
                        label="Prompt (TTS)"
                        value={draft.prompt ?? ""}
                        onChange={(v) => setDraft({ ...draft, prompt: v })}
                      />
                      <Field
                        label="Retry prompt"
                        value={draft.retryPrompt ?? ""}
                        onChange={(v) => setDraft({ ...draft, retryPrompt: v })}
                      />
                      <div className="flex items-end gap-2">
                        <label className="flex-1">
                          <span className="label">Attempts</span>
                          <input
                            type="number"
                            min={1}
                            max={5}
                            value={draft.maxAttempts ?? 2}
                            onChange={(e) =>
                              setDraft({ ...draft, maxAttempts: Number(e.target.value) })
                            }
                            className="mt-1 w-full border border-hair bg-bake px-2 py-1.5 font-mono text-[12px] text-ink outline-none focus:border-amber"
                          />
                        </label>
                        <label className="flex cursor-pointer items-center gap-2 pb-1.5">
                          <input
                            type="checkbox"
                            checked={draft.required ?? true}
                            onChange={(e) => setDraft({ ...draft, required: e.target.checked })}
                            className="h-3.5 w-3.5 accent-amber"
                          />
                          <span className="label">required</span>
                        </label>
                      </div>
                      <p className="font-mono text-[10px] leading-snug text-muted">
                        {KIND_NOTE[q.kind] ?? "custom check"}
                      </p>
                      <div className="flex items-center gap-1.5 pt-0.5">
                        <button
                          type="button"
                          disabled={busy || locked}
                          onClick={() => save(q)}
                          className="border border-amber/70 bg-amber/15 px-2.5 py-1.5 label text-amber transition-colors hover:bg-amber/25 disabled:opacity-40"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => onMove(q.id, "up")}
                          className="border border-hair p-1.5 text-muted transition-colors hover:text-ink disabled:opacity-40"
                          aria-label="Move up"
                        >
                          <ChevronUp size={13} />
                        </button>
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => onMove(q.id, "down")}
                          className="border border-hair p-1.5 text-muted transition-colors hover:text-ink disabled:opacity-40"
                          aria-label="Move down"
                        >
                          <ChevronDown size={13} />
                        </button>
                        <button
                          type="button"
                          disabled={busy || locked}
                          onClick={() => onDelete(q.id)}
                          className="ml-auto border border-hair p-1.5 text-muted transition-colors hover:border-lampred hover:text-lampred disabled:opacity-40"
                          aria-label="Delete check"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </li>
          );
        })}

        {questions.length === 0 ? (
          <li className="px-3 py-6 text-center font-mono text-[11px] text-muted">
            Ladder empty — every caller would be patched straight through.
          </li>
        ) : null}
      </ol>

      <div className="border-t border-hair bg-panel px-3 py-3">
        <div className="mb-1.5 flex items-center gap-2">
          <Screw />
          <span className="label">Append check</span>
        </div>
        <div className="flex gap-1.5">
          <select
            value={newKind}
            onChange={(e) => setNewKind(e.target.value)}
            disabled={locked}
            className="min-w-0 flex-1 border border-hair bg-bake px-2 py-1.5 font-mono text-[11px] text-ink outline-none focus:border-amber"
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={locked}
            onClick={() => onAdd(newKind)}
            className="flex items-center gap-1 border border-amber/70 bg-amber/15 px-2.5 py-1.5 label text-amber transition-colors hover:bg-amber/25 disabled:opacity-40"
          >
            <Plus size={12} /> Add
          </button>
        </div>
        <p className="mt-2 font-mono text-[10px] leading-snug text-muted">
          Editing is locked while a call is on the line.
        </p>
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full border border-hair bg-bake px-2 py-1.5 font-mono text-[11px] leading-snug text-ink outline-none focus:border-amber"
      />
    </label>
  );
}
