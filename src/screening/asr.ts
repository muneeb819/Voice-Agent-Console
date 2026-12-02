// Streaming speech-to-text for screening only (the self-hosted speech service). Separate from the
// voice-agent session, which is not opened until a person is confirmed.
import WebSocket from 'ws';
import { openSpeechServiceSttStream, synthesizeWithSpeechService } from '../speech-service-client';

export interface ScreeningAsr {
  send(pcm8k: Buffer): void;
  close(): void;
}

export interface AsrCallbacks {
  onReady(): void;
  onTranscript(text: string, isFinal: boolean): void;
  onError(message: string): void;
}

export type AsrFactory = (cb: AsrCallbacks) => ScreeningAsr;

/** Streaming recognition for screening, through the self-hosted speech service (8 kHz, 16-bit). */
export function createSpeechServiceAsr(_model = '', connectTimeoutMs = 3000): AsrFactory {
  return (cb) => {
    let closed = false;
    let ready = false;
    let failed = false;
    const queue: Buffer[] = [];
    const fail = (msg: string) => {
      if (failed || closed) return;
      failed = true;
      cb.onError(msg);
    };
    const timer = setTimeout(() => { if (!ready) { fail('The speech service did not connect in time'); try { ws.terminate(); } catch {} } }, connectTimeoutMs);
    const ws = openSpeechServiceSttStream({
      sampleRate: 8000,
      endpointMs: 300,
      onReady: () => {
        ready = true;
        clearTimeout(timer);
        while (queue.length) ws.send(queue.shift() as Buffer, { binary: true });
        cb.onReady();
      },
      onPartial: (text) => { if (!closed && text.trim()) cb.onTranscript(text, false); },
      onFinal: (text) => { if (!closed && text.trim()) cb.onTranscript(text, true); },
      onError: (m) => fail(m),
    });
    ws.on('unexpected-response', (_req, res) => fail(`Speech service HTTP ${res.statusCode}`));
    ws.on('close', () => { clearTimeout(timer); if (!closed) fail('The speech service connection closed'); });
    return {
      send(pcm) {
        if (closed || failed) return;
        if (ready && ws.readyState === WebSocket.OPEN) ws.send(pcm, { binary: true });
        else if (queue.length < 150) queue.push(Buffer.from(pcm));
      },
      close() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        try { ws.terminate(); } catch {}
      },
    };
  };
}

/** Speaks the short probe line once per text/voice (8 kHz, 16-bit) and keeps it in memory. */
const probeCache = new Map<string, Buffer>();
export async function speechServiceProbeAudio(text: string, voice: string, timeoutMs = 4000): Promise<Buffer | null> {
  const cacheKey = `${voice}|${text}`;
  const hit = probeCache.get(cacheKey);
  if (hit) return hit;
  if (!text.trim()) return null;
  try {
    const out = await Promise.race([
      synthesizeWithSpeechService({ text, voice, format: 'pcm', sampleRate: 8000 }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!out) return null;
    const buf = out.buffer;
    if (buf.length < 800 || buf.length > 8000 * 2 * 6) return null; // 50 ms – 6 s
    probeCache.set(cacheKey, buf);
    return buf;
  } catch {
    return null;
  }
}
