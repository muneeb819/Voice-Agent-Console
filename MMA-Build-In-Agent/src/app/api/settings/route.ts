/* GET /api/settings                    { agentName, theme, themes }
 * PUT /api/settings  { agentName?, theme? }   rename the agent / set the default theme for everyone */
import { getAgentName, getDefaultTheme, setAgentName, setDefaultTheme } from "@/lib/settings";
import { THEMES } from "@/lib/themes";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({
    agentName: await getAgentName(),
    theme: await getDefaultTheme(),
    themes: THEMES.map((t) => ({ id: t.id, name: t.name, mood: t.mood, dark: t.dark })),
  });
}

export async function PUT(req: Request) {
  const body = (await req.json().catch(() => null)) as { agentName?: unknown; theme?: unknown } | null;
  try {
    const out: Record<string, string> = {};
    if (body?.agentName !== undefined) out.agentName = await setAgentName(String(body.agentName));
    if (body?.theme !== undefined) out.theme = await setDefaultTheme(String(body.theme));
    if (!Object.keys(out).length) return Response.json({ error: "send agentName and/or theme" }, { status: 400 });
    return Response.json(out);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
