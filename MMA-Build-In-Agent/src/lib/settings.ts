/* Editable console settings, stored in the app_settings table. */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import { DEFAULT_THEME, THEMES } from "@/lib/themes";

export const DEFAULT_AGENT_NAME = "MMA-Build-In-Agent";
const AGENT_NAME_KEY = "agent_name";
const THEME_KEY = "theme";

/** 2-40 characters: letters (any language), digits, spaces, dash, underscore, dot. */
export function validAgentName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const name = v.trim().replace(/\s+/g, " ");
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,39}$/u.test(name) ? name : null;
}

/** The name shown in the console and written on call records. Env AGENT_NAME sets the first default. */
export async function getAgentName(): Promise<string> {
  try {
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, AGENT_NAME_KEY)).limit(1);
    if (row?.value) return row.value;
  } catch {
    // database not ready yet: fall back to the default
  }
  return validAgentName(process.env.AGENT_NAME) ?? DEFAULT_AGENT_NAME;
}

export async function setAgentName(name: string): Promise<string> {
  const v = validAgentName(name);
  if (!v) throw new Error("name must be 2-40 characters: letters, digits, spaces, dash, underscore or dot");
  await db
    .insert(appSettings)
    .values({ key: AGENT_NAME_KEY, value: v })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: v, updatedAt: new Date() } });
  return v;
}

/** The console's default theme for everyone (each browser can still pick its own). */
export async function getDefaultTheme(): Promise<string> {
  try {
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, THEME_KEY)).limit(1);
    if (row && THEMES.some((t) => t.id === row.value)) return row.value;
  } catch {
    // database not ready
  }
  const env = process.env.CONSOLE_THEME;
  return env && THEMES.some((t) => t.id === env) ? env : DEFAULT_THEME;
}

export async function setDefaultTheme(id: string): Promise<string> {
  if (!THEMES.some((t) => t.id === id)) throw new Error(`unknown theme "${id}"`);
  await db
    .insert(appSettings)
    .values({ key: THEME_KEY, value: id })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: id, updatedAt: new Date() } });
  return id;
}
