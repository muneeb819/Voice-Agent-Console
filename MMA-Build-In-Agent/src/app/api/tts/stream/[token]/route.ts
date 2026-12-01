/* GET /api/tts/stream/:token[?format=ulaw]   live audio of one agent turn, first sound in about a second.
 *   default      audio/wav, 24 kHz 16-bit mono, streamed (play it in an <audio> element)
 *   format=ulaw  raw G.711 mu-law 8 kHz, for a phone / SIP media bridge
 * Tokens come from synthesizeTurn({ stream: true }); they are random, per turn, and expire after 10 min. */
import { openStream } from "@/lib/speech";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const token = (await ctx.params).token;
  if (!/^[0-9a-f-]{36}$/.test(token)) return new Response("bad token", { status: 400 });
  const format = new URL(req.url).searchParams.get("format") === "ulaw" ? "ulaw" : "wav";
  const s = await openStream(token, format);
  if (!s) return new Response("stream not found or speech service unavailable", { status: 404 });
  return new Response(s.body, { headers: { "Content-Type": s.mime, "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
