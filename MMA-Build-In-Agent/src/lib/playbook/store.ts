/* Playbooks live in Postgres (table `playbooks`). The JSON files in /playbooks are examples: they are
 * loaded on first use when the table has no playbook with that id, and never overwrite edits. */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { playbooks } from "@/db/schema";
import { clearMatchCache, warm } from "./match";
import type { Playbook } from "./types";
import { validatePlaybook, type Check } from "./validate";

let seeded = false;

async function seedExamples(): Promise<void> {
  if (seeded) return;
  seeded = true;
  const dir = path.join(process.cwd(), "playbooks");
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return;
  }
  const have = new Set((await db.select({ id: playbooks.id }).from(playbooks)).map((r) => r.id));
  for (const f of files) {
    try {
      const pb = JSON.parse(await readFile(path.join(dir, f), "utf8")) as Playbook;
      if (have.has(pb.id) || !validatePlaybook(pb).ok) continue;
      await db.insert(playbooks).values({ id: pb.id, name: pb.name, version: pb.version ?? 1, data: pb as unknown as Record<string, unknown> }).onConflictDoNothing();
    } catch {
      // a broken example file never blocks the console
    }
  }
}

export async function listPlaybooks() {
  await seedExamples();
  const rows = await db.select().from(playbooks).orderBy(playbooks.name);
  return rows.map((r) => {
    const pb = r.data as unknown as Playbook;
    return {
      id: r.id,
      name: r.name,
      version: r.version,
      updatedAt: r.updatedAt,
      agent: pb.persona?.agent,
      company: pb.persona?.company,
      language: pb.persona?.language ?? "en",
      voice: pb.persona?.voice ?? null,
      steps: pb.steps?.length ?? 0,
      faq: pb.faq?.length ?? 0,
      faqPhrasings: (pb.faq ?? []).reduce((n, f) => n + f.q.length, 0),
      objections: pb.objections?.length ?? 0,
    };
  });
}

export async function getPlaybook(id: string): Promise<Playbook | null> {
  await seedExamples();
  const [row] = await db.select().from(playbooks).where(eq(playbooks.id, id)).limit(1);
  if (!row) return null;
  return { ...(row.data as unknown as Playbook), version: row.version };
}

/** Validate and save. Every save bumps the version (sessions keep the version they started on). */
export async function savePlaybook(input: unknown): Promise<{ check: Check; playbook?: Playbook; embeddings?: boolean }> {
  const check = validatePlaybook(input);
  if (!check.ok) return { check };
  const pb = input as Playbook;
  const [existing] = await db.select({ version: playbooks.version }).from(playbooks).where(eq(playbooks.id, pb.id)).limit(1);
  const version = (existing?.version ?? 0) + 1;
  const saved: Playbook = { ...pb, version };
  await db
    .insert(playbooks)
    .values({ id: pb.id, name: pb.name, version, data: saved as unknown as Record<string, unknown> })
    .onConflictDoUpdate({ target: playbooks.id, set: { name: pb.name, version, data: saved as unknown as Record<string, unknown>, updatedAt: new Date() } });
  clearMatchCache(pb.id);
  const embeddings = await warm(saved); // pre-compute FAQ embeddings so the first caller isn't slower
  return { check, playbook: saved, embeddings };
}

export async function deletePlaybook(id: string): Promise<boolean> {
  const r = await db.delete(playbooks).where(eq(playbooks.id, id)).returning({ id: playbooks.id });
  clearMatchCache(id);
  return r.length > 0;
}
