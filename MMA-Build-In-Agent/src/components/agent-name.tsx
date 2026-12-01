"use client";

/* The agent's name in the top bar. Click the pencil (or the name) to rename it; saved to the
 * database via PUT /api/settings, so it survives restarts and needs no rebuild. */
import { useEffect, useRef, useState } from "react";
import { Check, Pencil, X } from "lucide-react";

export const DEFAULT_AGENT_NAME = "MMA-Build-In-Agent";

export default function AgentName() {
  const [name, setName] = useState(DEFAULT_AGENT_NAME);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { agentName?: string } | null) => {
        if (alive && d?.agentName) setName(d.agentName);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  const start = () => {
    setDraft(name);
    setError(null);
    setEditing(true);
  };

  const save = async () => {
    if (draft.trim() === name) return setEditing(false);
    setSaving(true);
    try {
      const r = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentName: draft }),
      });
      const d = (await r.json()) as { agentName?: string; error?: string };
      if (!r.ok || !d.agentName) throw new Error(d.error ?? "could not save");
      setName(d.agentName);
      document.title = document.title.replace(/^.*? — /, `${d.agentName} — `);
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1">
          <input
            ref={input}
            value={draft}
            maxLength={40}
            aria-label="Agent name"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
              if (e.key === "Escape") setEditing(false);
            }}
            className="w-48 rounded border border-hair bg-panel px-1.5 py-0.5 text-[14px] font-extrabold tracking-[0.08em] outline-none focus:border-amber-500"
          />
          <button type="button" onClick={() => void save()} disabled={saving} aria-label="Save name" className="rounded p-1 hover:bg-white/10">
            <Check size={14} />
          </button>
          <button type="button" onClick={() => setEditing(false)} aria-label="Cancel" className="rounded p-1 hover:bg-white/10">
            <X size={14} />
          </button>
        </div>
        {error ? <p className="text-[11px] text-red-400">{error}</p> : null}
      </div>
    );
  }

  return (
    <button type="button" onClick={start} title="Rename the agent" className="group flex items-center gap-1.5 text-left">
      <span className="text-[15px] font-extrabold engraved" style={{ letterSpacing: "0.12em" }}>
        {name}
      </span>
      <Pencil size={12} className="opacity-40 transition-opacity group-hover:opacity-100" aria-hidden="true" />
    </button>
  );
}
