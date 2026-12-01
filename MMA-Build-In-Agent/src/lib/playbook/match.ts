/* Find what the caller is asking in the playbook's own data (FAQ entries and objections).
 *
 * Two signals, best one wins:
 *   - meaning: sentence embeddings from the speech service (POST /v1/embeddings, a multilingual
 *     model, so an English FAQ matches a Spanish question). Example embeddings are computed once
 *     per playbook version and cached.
 *   - words: overlap of content words, so a playbook still works with no speech service, and so
 *     romanized Urdu/Hindi phrasings written in the playbook match even where the model is weak.
 * A match needs `matchThreshold` (default 0.6). Below that, the engine treats the utterance as an
 * answer to the current question (or asks again), never as a guess.
 */
import { normalize } from "@/lib/verify";
import type { Playbook } from "./types";

export interface Match {
  kind: "faq" | "objection";
  id: string;
  score: number;
  via: "embedding" | "words";
}

interface Example {
  kind: "faq" | "objection";
  id: string;
  text: string;
}

const STOP = new Set(
  "a an the is are was were be to of in on at for and or but i you me my your it its this that do does did can could would will we our us they them he she what how when where which who why please just so um uh yeah ok okay hai ka ki ke ko se mein main ye yeh woh kya el la los las de del y o que en un una es por para".split(" "),
);

const tokens = (s: string) => normalize(s).split(" ").filter((w) => w.length > 1 && !STOP.has(w));

function wordScore(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const sb = new Set(tb);
  const hit = ta.filter((t) => sb.has(t) || [...sb].some((x) => x.length > 4 && t.length > 4 && (x.startsWith(t.slice(0, 5)) || t.startsWith(x.slice(0, 5))))).length;
  // Dice coefficient on content words; short questions need most words to match.
  const dice = (2 * hit) / (ta.length + tb.length);
  // ...or the whole example said inside a longer sentence ("this isn't mine, I already PAID THIS"),
  // counted when the example has at least two content words.
  const covered = tb.length >= 2 ? tb.filter((t) => ta.includes(t)).length / tb.length : 0;
  return Math.max(dice, covered * 0.9);
}

/** Spelling-tolerant similarity for short, romanized phrases: "KITNI KAHAI" ~ "kitne ka hai". */
function charScore(a: string, b: string): number {
  const squash = (x: string) => normalize(x).replace(/\s+/g, "");
  const A = squash(a);
  const B = squash(b);
  if (A.length < 4 || B.length < 4 || A.length > 40 || B.length > 40) return 0;
  const grams = (x: string) => {
    const g = new Map<string, number>();
    for (let i = 0; i < x.length - 2; i++) g.set(x.slice(i, i + 3), (g.get(x.slice(i, i + 3)) ?? 0) + 1);
    return g;
  };
  const ga = grams(A);
  const gb = grams(B);
  let inter = 0;
  let total = 0;
  for (const [k, v] of ga) inter += Math.min(v, gb.get(k) ?? 0);
  for (const v of ga.values()) total += v;
  for (const v of gb.values()) total += v;
  return total ? (2 * inter) / total : 0;
}

function examples(pb: Playbook): Example[] {
  const out: Example[] = [];
  for (const f of pb.faq ?? []) for (const q of f.q) out.push({ kind: "faq", id: f.id, text: q });
  for (const o of pb.objections ?? []) for (const w of o.when) out.push({ kind: "objection", id: o.id, text: w });
  return out;
}

/* ---------------------------------------------------------------- embeddings */

const CACHE = new Map<string, { ex: Example[]; vecs: number[][] }>();

function serviceBase(): string {
  return (process.env.SPEECH_SERVICE_URL ?? "").trim().replace(/\/+$/, "");
}

async function embed(texts: string[]): Promise<number[][] | null> {
  const base = serviceBase();
  if (!base || process.env.SPEECH_EMBEDDINGS === "off" || !texts.length) return null;
  const out: number[][] = [];
  try {
    for (let i = 0; i < texts.length; i += 256) {
      const res = await fetch(`${base}/v1/embeddings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(process.env.SPEECH_API_KEY ? { Authorization: `Bearer ${process.env.SPEECH_API_KEY}` } : {}),
        },
        body: JSON.stringify({ input: texts.slice(i, i + 256).map((t) => t.slice(0, 2000)) }),
        signal: AbortSignal.timeout(i === 0 && texts.length > 1 ? 60_000 : 3000), // first call may load the model
        cache: "no-store",
      });
      if (!res.ok) return null;
      const j = (await res.json()) as { data: Array<{ embedding: number[] }> };
      out.push(...j.data.map((d) => d.embedding));
    }
    return out;
  } catch {
    return null;
  }
}

const dot = (a: number[], b: number[]) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/** Pre-compute example embeddings for a playbook (called when it is saved and on first use). */
export async function warm(pb: Playbook): Promise<boolean> {
  const key = `${pb.id}@${pb.version ?? 0}`;
  if (CACHE.has(key)) return true;
  const ex = examples(pb);
  const vecs = await embed(ex.map((e) => e.text));
  if (!vecs || vecs.length !== ex.length) return false;
  CACHE.set(key, { ex, vecs });
  return true;
}

/** Best FAQ/objection for what the caller said, or null when nothing is close enough. */
/** Best score per FAQ/objection entry for what the caller said, highest first. */
export async function rankEntries(pb: Playbook, text: string): Promise<Match[]> {
  const ex = examples(pb);
  if (!ex.length || !text.trim()) return [];
  const best = new Map<string, Match>();
  const consider = (m: Match) => {
    const k = `${m.kind}:${m.id}`;
    const cur = best.get(k);
    if (!cur || m.score > cur.score) best.set(k, m);
  };
  for (const e of ex) {
    consider({ kind: e.kind, id: e.id, score: wordScore(text, e.text) * 0.95, via: "words" });
    consider({ kind: e.kind, id: e.id, score: charScore(text, e.text) * 0.9, via: "words" });
  }
  const key = `${pb.id}@${pb.version ?? 0}`;
  if (!CACHE.has(key)) await warm(pb);
  const cached = CACHE.get(key);
  if (cached) {
    const q = await embed([text]);
    if (q?.[0]) cached.vecs.forEach((v, i) => consider({ kind: cached.ex[i].kind, id: cached.ex[i].id, score: dot(q[0], v), via: "embedding" }));
  }
  return [...best.values()].map((m) => ({ ...m, score: Math.round(m.score * 1000) / 1000 })).sort((a, b) => b.score - a.score);
}

/** Best FAQ/objection for what the caller said, or null when nothing is close enough. */
export async function matchUtterance(pb: Playbook, text: string): Promise<Match | null> {
  const top = (await rankEntries(pb, text))[0];
  return top && top.score >= (pb.matchThreshold ?? 0.6) ? top : null;
}

export function clearMatchCache(id?: string) {
  for (const k of [...CACHE.keys()]) if (!id || k.startsWith(`${id}@`)) CACHE.delete(k);
}
