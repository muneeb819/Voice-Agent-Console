/**
 * Medicare call-handling knowledge base.
 *
 * The source document was a sales script that instructed the assistant to deny
 * being an AI and to promise benefits. That content was filtered out (see
 * data/medicare-kb-report.json for every dropped entry and the reason).
 *
 * What ships here is question-level guidance only, and any answer that asserted
 * something unverifiable (being human, being in a location, a benefit being
 * available, an action already taken) was removed, leaving the question.
 */

import fs from 'fs';
import path from 'path';

export interface MedicareKbEntry {
  id: string;
  category: string;
  question: string;
  guidance: string;
  answer_removed?: boolean;
  source: string;
}

export interface MedicareKb {
  name: string;
  version: string;
  generated_at: string;
  source_document: string;
  review_status: string;
  policy: Record<string, string>;
  counts: { source_entries: number; kept: number; dropped: number; answers_removed: number };
  entries: MedicareKbEntry[];
}

let cached: MedicareKb | null = null;
let loadError: string | null = null;

function candidatePaths(): string[] {
  const override = process.env.VAC_MEDICARE_KB;
  return [
    ...(override ? [path.resolve(override)] : []),
    path.resolve(__dirname, '..', 'data', 'medicare-kb.json'),
    path.resolve(process.cwd(), 'data', 'medicare-kb.json'),
  ];
}

function load(): MedicareKb | null {
  if (cached) return cached;
  for (const candidate of candidatePaths()) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as MedicareKb;
      if (!Array.isArray(parsed.entries)) throw new Error('entries[] missing');
      cached = parsed;
      loadError = null;
      return cached;
    } catch (err) {
      loadError = err instanceof Error ? err.message : String(err);
    }
  }
  return null;
}

export function getMedicareKb(): MedicareKb | null {
  return load();
}

export function getMedicareKbStatus(): {
  loaded: boolean;
  entries: number;
  counts: MedicareKb['counts'] | null;
  error: string | null;
} {
  const kb = load();
  return {
    loaded: Boolean(kb),
    entries: kb ? kb.entries.length : 0,
    counts: kb ? kb.counts : null,
    error: loadError,
  };
}

/** Case-insensitive question search, bounded so a query cannot dump the file. */
export function searchMedicareKb(query: string, limit = 25): MedicareKbEntry[] {
  const kb = load();
  if (!kb) return [];
  const needle = query.trim().toLowerCase();
  if (!needle) return kb.entries.slice(0, Math.min(limit, 25));
  const scored: Array<{ entry: MedicareKbEntry; score: number }> = [];
  for (const entry of kb.entries) {
    const q = entry.question.toLowerCase();
    if (q.includes(needle)) {
      scored.push({ entry, score: q.startsWith(needle) ? 2 : 1 });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.min(limit, 50)).map((s) => s.entry);
}
