"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSpeechServiceAsr = createSpeechServiceAsr;
exports.speechServiceProbeAudio = speechServiceProbeAudio;
// Streaming speech-to-text for screening only (the self-hosted speech service). Separate from the
// voice-agent session, which is not opened until a person is confirmed.
const ws_1 = __importDefault(require("ws"));
const speech_service_client_1 = require("../speech-service-client");
/** Streaming recognition for screening, through the self-hosted speech service (8 kHz, 16-bit). */
function createSpeechServiceAsr(_model = '', connectTimeoutMs = 3000) {
    return (cb) => {
        let closed = false;
        let ready = false;
        let failed = false;
        const queue = [];
        const fail = (msg) => {
            if (failed || closed)
                return;
            failed = true;
            cb.onError(msg);
        };
        const timer = setTimeout(() => { if (!ready) {
            fail('The speech service did not connect in time');
            try {
                ws.terminate();
            }
            catch { }
        } }, connectTimeoutMs);
        const ws = (0, speech_service_client_1.openSpeechServiceSttStream)({
            sampleRate: 8000,
            endpointMs: 300,
            onReady: () => {
                ready = true;
                clearTimeout(timer);
                while (queue.length)
                    ws.send(queue.shift(), { binary: true });
                cb.onReady();
            },
            onPartial: (text) => { if (!closed && text.trim())
                cb.onTranscript(text, false); },
            onFinal: (text) => { if (!closed && text.trim())
                cb.onTranscript(text, true); },
            onError: (m) => fail(m),
        });
        ws.on('unexpected-response', (_req, res) => fail(`Speech service HTTP ${res.statusCode}`));
        ws.on('close', () => { clearTimeout(timer); if (!closed)
            fail('The speech service connection closed'); });
        return {
            send(pcm) {
                if (closed || failed)
                    return;
                if (ready && ws.readyState === ws_1.default.OPEN)
                    ws.send(pcm, { binary: true });
                else if (queue.length < 150)
                    queue.push(Buffer.from(pcm));
            },
            close() {
                if (closed)
                    return;
                closed = true;
                clearTimeout(timer);
                try {
                    ws.terminate();
                }
                catch { }
            },
        };
    };
}
/** Speaks the short probe line once per text/voice (8 kHz, 16-bit) and keeps it in memory. */
const probeCache = new Map();
async function speechServiceProbeAudio(text, voice, timeoutMs = 4000) {
    const cacheKey = `${voice}|${text}`;
    const hit = probeCache.get(cacheKey);
    if (hit)
        return hit;
    if (!text.trim())
        return null;
    try {
        const out = await Promise.race([
            (0, speech_service_client_1.synthesizeWithSpeechService)({ text, voice, format: 'pcm', sampleRate: 8000 }),
            new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
        ]);
        if (!out)
            return null;
        const buf = out.buffer;
        if (buf.length < 800 || buf.length > 8000 * 2 * 6)
            return null; // 50 ms – 6 s
        probeCache.set(cacheKey, buf);
        return buf;
    }
    catch {
        return null;
    }
}
