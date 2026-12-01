/* GET /api/settings            { agentName }
 * PUT /api/settings  { agentName }   rename the agent (shown in the console and on new call records) */
import { getAgentName, setAgentName } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ agentName: await getAgentName() });
}

export async function PUT(req: Request) {
  const body = (await req.json().catch(() => null)) as { agentName?: unknown } | null;
  try {
    const agentName = await setAgentName(String(body?.agentName ?? ""));
    return Response.json({ agentName });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
