import { checkSpeechService, speechStatus } from "@/lib/speech";

export const dynamic = "force-dynamic";

/**
 * Which speech services are wired up (never the secrets themselves).
 * `?check=1` also probes the speech service live: reachable, models ready, key accepted,
 * voice exists, quota left.
 */
export async function GET(req: Request) {
  const check = new URL(req.url).searchParams.get("check");
  if (!check) return Response.json({ speech: speechStatus() });
  return Response.json({ speech: speechStatus(), check: await checkSpeechService() });
}
