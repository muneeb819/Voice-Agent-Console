import { speechStatus, transcribe } from "@/lib/speech";

export const dynamic = "force-dynamic";

/** Server-side STT proxy — audio goes up, a transcript comes back. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    audio?: string;
    mime?: string;
    kind?: string;
  };
  if (!body.audio) {
    return Response.json({ error: "audio required" }, { status: 400 });
  }
  const result = await transcribe(body.audio, body.mime ?? "audio/webm", body.kind);
  return Response.json({ ...result, status: speechStatus() });
}
