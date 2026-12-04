import { synthesize, speechStatus } from "@/lib/speech";

export const dynamic = "force-dynamic";

/** Server-side TTS proxy — your key never reaches the browser. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { text?: string };
  if (!body.text) return Response.json({ error: "text required" }, { status: 400 });
  const result = await synthesize(body.text);
  return Response.json({ ...result, status: speechStatus() });
}
