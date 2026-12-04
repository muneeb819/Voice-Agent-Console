"use client";

/* Theme switcher (top bar). A theme picked here applies to this browser only (saved locally);
 * "Make default" sets it for everyone who hasn't chosen their own. */
import { useEffect, useRef, useState } from "react";
import { Check, Palette } from "lucide-react";
import { THEMES, type Theme } from "@/lib/themes";

function Swatch({ t }: { t: Theme }) {
  const c = t.colors;
  return (
    <span className="flex h-7 w-12 shrink-0 overflow-hidden rounded-[3px] border" style={{ borderColor: c.hairStrong, background: c.bake }} aria-hidden="true">
      <span className="h-full w-1/2" style={{ background: c.panel }} />
      <span className="flex h-full w-1/2 flex-col">
        <span className="h-1/3" style={{ background: c.amber }} />
        <span className="h-1/3" style={{ background: c.verd }} />
        <span className="h-1/3" style={{ background: c.lampred }} />
      </span>
    </span>
  );
}

function readRoot(key: "theme" | "defaultTheme"): string {
  return typeof document === "undefined" ? "" : (document.documentElement.dataset[key] ?? "");
}

function writeRoot(key: "theme" | "defaultTheme", value: string) {
  document.documentElement.dataset[key] = value;
}

export default function ThemeSwitcher() {
  const [open, setOpen] = useState(false);
  // The list only renders after a click, so reading the DOM here cannot cause a hydration mismatch.
  const [current, setCurrent] = useState<string>(() => readRoot("theme"));
  const [fallback, setFallback] = useState<string>(() => readRoot("defaultTheme"));
  const [saved, setSaved] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const pick = (id: string) => {
    writeRoot("theme", id);
    try {
      localStorage.setItem("mma-theme", id);
    } catch {
      // private mode: the choice lasts for this page only
    }
    setCurrent(id);
    setSaved(null);
  };

  const makeDefault = async () => {
    const r = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme: current }) });
    if (r.ok) {
      writeRoot("defaultTheme", current);
      setFallback(current);
      setSaved("Default for everyone");
    } else setSaved("Could not save");
  };

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Theme"
        className="flex items-center gap-1.5 border border-hair px-2 py-1 text-ink hover:border-amber"
      >
        <Palette size={14} aria-hidden="true" />
        <span className="label hidden sm:inline">Theme</span>
      </button>
      {open ? (
        <div className="absolute right-0 top-[calc(100%+6px)] z-50 w-[330px] border border-hair-strong bg-panel p-2 shadow-[0_14px_40px_rgba(0,0,0,var(--shadow-strength,.5))]">
          <ul role="listbox" aria-label="Console theme" className="max-h-[60vh] overflow-y-auto">
            {THEMES.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={t.id === current}
                  onClick={() => pick(t.id)}
                  className={`flex w-full items-center gap-3 px-2 py-2 text-left hover:bg-bezel ${t.id === current ? "bg-bezel" : ""}`}
                >
                  <Swatch t={t} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[13px] font-bold text-ink" style={{ fontFamily: t.fonts.display }}>
                      {t.name}
                      {t.id === fallback ? <span className="label text-[9px]">default</span> : null}
                    </span>
                    <span className="block text-[11px] leading-snug text-muted">{t.mood}</span>
                  </span>
                  {t.id === current ? <Check size={14} className="text-amber" aria-hidden="true" /> : null}
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex items-center justify-between border-t border-hair px-1 pt-2">
            <span className="text-[11px] text-muted">{saved ?? "Your choice is saved in this browser."}</span>
            <button type="button" onClick={() => void makeDefault()} disabled={current === fallback} className="label border border-hair px-2 py-1 hover:border-amber disabled:opacity-40">
              Make default
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
