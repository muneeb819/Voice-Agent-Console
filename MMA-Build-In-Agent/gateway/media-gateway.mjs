#!/usr/bin/env node
/* MMA media gateway: in-house call connection management and barge-in for phone calls.
 *
 * Carries the audio of live phone calls between the telephony side and the MMA stack:
 *
 *   phone / dialer ──audio──▶ gateway ──▶ MMA Speech Recognition Engine (/v1/stream/stt, VAD events)
 *                                  │                      │ final transcript
 *                                  │                      ▼
 *                                  │          MMA Voice Agent Console (playbook session turn)
 *                                  │                      │ reply stream URL
 *   phone / dialer ◀──audio──── gateway ◀── MMA Voice Synthesis Engine (streamed, 8 kHz mu-law)
 *
 * Two telephony protocols, one call bridge:
 *   - WebSocket "Media Streams" (Twilio format; also SignalWire, Telnyx, Plivo-style bridges):
 *       ws://host:GATEWAY_PORT/media?token=GATEWAY_TOKEN
 *       start.customParameters: { playbook, customer (JSON string), voice }
 *   - Asterisk AudioSocket (TCP, signed-linear 8 kHz), e.g. from a VICIdial/Asterisk dialplan:
 *       exten => ...,n,AudioSocket(${UUID},gateway-host:AUDIOSOCKET_PORT)
 *     Tell the gateway what the call is first: POST /prepare {uuid, playbook, customer, voice}
 *     (or set DEFAULT_PLAYBOOK).
 *
 * Barge-in (own interruption detection and handling): while the agent is speaking, the STT engine's
 * VAD reports {"type":"speech_start"} as soon as the caller starts talking. The gateway then stops
 * the agent mid-word: aborts the synthesis stream, drops queued audio and (Media Streams) sends
 * "clear" so the carrier flushes its buffer. The console is told how much of the line was heard,
 * so the next reply repeats a question the caller never finished hearing.
 *
 * Connection management: per-call state machine, outbound audio paced in real-time 20 ms frames (so
 * an interruption takes effect within one frame), a no-input re-prompt, ping/pong liveness,
 * MAX_CONNECTIONS, clean teardown on either side hanging up, and the console's session lifecycle
 * (hangup / transfer) kept in step with the line.
 */
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";

const env = (k, d) => process.env[k] ?? d;
const CONFIG = {
  port: Number(env("GATEWAY_PORT", 8090)),
  audioSocketPort: Number(env("AUDIOSOCKET_PORT", 9092)),
  consoleUrl: env("CONSOLE_URL", "http://127.0.0.1:3000").replace(/\/+$/, ""),
  speechUrl: env("SPEECH_SERVICE_URL", "http://127.0.0.1:8000").replace(/\/+$/, ""),
  speechKey: env("SPEECH_API_KEY", ""),
  token: env("GATEWAY_TOKEN", ""),
  defaultPlaybook: env("DEFAULT_PLAYBOOK", ""),
  maxConnections: Number(env("MAX_CONNECTIONS", 50)),
  bargeIn: env("BARGE_IN", "on") !== "off",
  // ignore caller speech in the first N ms of each agent turn (line echo / the caller's "hello" overlap)
  bargeGraceMs: Number(env("BARGE_GRACE_MS", 250)),
  noInputMs: Number(env("NO_INPUT_MS", 8000)),
  endpointMs: Number(env("STT_ENDPOINT_MS", 700)),
  // jitter buffer: start a reply once this much audio is ready (or the line is complete), so a slow
  // next sentence doesn't leave a hole in the middle of a turn
  prebufferMs: Number(env("PREBUFFER_MS", 300)),
  maxPrebufferMs: Number(env("MAX_PREBUFFER_MS", 1500)),
};

const log = (level, msg, extra = {}) => process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra })}\n`);

/* ---------------------------------------------------------------- G.711 mu-law */

const MULAW_DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const sign = u & 0x80;
  const exp = (u >> 4) & 0x07;
  const mant = u & 0x0f;
  let s = (((mant << 3) + 0x84) << exp) - 0x84;
  MULAW_DECODE[i] = sign ? -s : s;
}
function mulawToPcm16(buf) {
  const out = Buffer.alloc(buf.length * 2);
  for (let i = 0; i < buf.length; i++) out.writeInt16LE(MULAW_DECODE[buf[i]], i * 2);
  return out;
}
const SILENCE_ULAW = Buffer.alloc(160, 0xff);
const FRAME_BYTES = 160; // 20 ms at 8 kHz mu-law

/* ---------------------------------------------------------------- console + speech clients */

/* The console checks this header (see src/proxy.ts) so the gateway can call it while browsers need the password. */
function consoleAuthHeaders() {
  return CONFIG.token ? { "x-gateway-token": CONFIG.token } : {};
}

async function consoleApi(method, path, body) {
  const res = await fetch(`${CONFIG.consoleUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", ...consoleAuthHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error ?? `console ${res.status}`), { status: res.status });
  return json;
}

function sttSocket() {
  const url = `${CONFIG.speechUrl.replace(/^http/, "ws")}/v1/stream/stt`;
  return new WebSocket(url, { headers: CONFIG.speechKey ? { authorization: `Bearer ${CONFIG.speechKey}` } : {} });
}

/* ---------------------------------------------------------------- the call bridge */

let live = 0;
const prepared = new Map(); // AudioSocket uuid -> {playbook, customer, voice, at}

class CallBridge {
  /** @param {{sendAudio:(ulaw:Buffer)=>void, clearAudio:()=>void, hangup:(reason:string)=>void, inputEncoding:"ulaw"|"pcm"}} transport */
  constructor(transport, connectionId) {
    this.t = transport;
    this.id = connectionId;
    this.state = "connecting"; // connecting | listening | thinking | speaking | closing | closed
    this.session = null;
    this.queue = []; // outbound mu-law frames
    this.pacer = null;
    this.playAbort = null;
    this.playedMs = 0;
    this.turnStartedAt = 0;
    this.pendingFinal = null;
    this.interrupted = null;
    this.noInputTimer = null;
    this.endAfterPlayback = null;
    this.metrics = { bargeIns: [], turns: 0, underrunMs: 0 };
    // adaptive jitter buffer: grows by what the last turn under-ran, shrinks slowly when turns run clean
    this.prebufferMs = CONFIG.prebufferMs;
    this.turnUnderrunMs = 0;
  }

  async start({ playbook, customer, voice }) {
    if (!playbook) throw new Error("no playbook for this call (customParameters.playbook, POST /prepare or DEFAULT_PLAYBOOK)");
    const r = await consoleApi("POST", `/api/playbooks/${encodeURIComponent(playbook)}/sessions`, { customer: customer ?? {}, voice, channel: "phone", connectionId: this.id });
    this.session = r.session;
    log("info", "call started", { conn: this.id, session: this.session, playbook });
    await this.openStt(r.playbook?.language ?? "en");
    this.play(r.prompt, r.done ? "end" : null);
  }

  openStt(language) {
    return new Promise((resolve, reject) => {
      const ws = sttSocket();
      this.stt = ws;
      ws.on("open", () =>
        ws.send(JSON.stringify({ encoding: this.t.inputEncoding, sample_rate: 8000, partials: false, speech_events: true, language, endpoint_ms: CONFIG.endpointMs })),
      );
      ws.on("message", (raw) => {
        let m;
        try {
          m = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (m.type === "ready") resolve();
        else if (m.type === "speech_start") this.onSpeechStart();
        else if (m.type === "final") this.onFinal(m.text);
        else if (m.type === "error") log("warn", "stt error", { conn: this.id, message: m.message });
      });
      ws.on("error", (e) => (this.state === "connecting" ? reject(e) : log("warn", "stt socket error", { conn: this.id, error: String(e) })));
      ws.on("close", () => {
        if (this.state !== "closing" && this.state !== "closed") this.close("stt-lost");
      });
    });
  }

  /** Caller audio in (mu-law or 16-bit PCM at 8 kHz, per transport). */
  inbound(buf) {
    if (this.stt?.readyState === WebSocket.OPEN) this.stt.send(buf);
  }

  /* ---- speaking ------------------------------------------------------------------ */

  async play(prompt, after) {
    this.endAfterPlayback = after;
    clearTimeout(this.noInputTimer);
    const url = prompt?.tts?.streamUrl;
    if (!url) {
      log("warn", "reply has no stream URL (set PLAYBOOK_TTS=stream)", { conn: this.id });
      return this.afterPlayback();
    }
    this.state = "speaking";
    this.playedMs = 0;
    this.turnUnderrunMs = 0;
    this.turnStartedAt = Date.now();
    const abort = new AbortController();
    this.playAbort = abort;
    this.startPacer();
    try {
      const res = await fetch(`${CONFIG.consoleUrl}${url}${url.includes("?") ? "&" : "?"}format=ulaw`, { signal: abort.signal, headers: consoleAuthHeaders() });
      if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
      let carry = Buffer.alloc(0);
      for await (const chunk of res.body) {
        carry = Buffer.concat([carry, Buffer.from(chunk)]);
        while (carry.length >= FRAME_BYTES) {
          this.queue.push(carry.subarray(0, FRAME_BYTES));
          carry = carry.subarray(FRAME_BYTES);
        }
      }
      if (carry.length) this.queue.push(Buffer.concat([carry, SILENCE_ULAW.subarray(0, FRAME_BYTES - carry.length)]));
      this.streamDone = true;
    } catch (e) {
      if (abort.signal.aborted) return; // barge-in or hangup
      log("warn", "playback failed", { conn: this.id, error: String(e) });
      this.streamDone = true;
    }
  }

  startPacer() {
    this.streamDone = false;
    if (this.pacer) return;
    let next = Date.now();
    let started = false;
    const tick = () => {
      if (this.state === "closed") return;
      if (!started) {
        // hold the first frame until the jitter buffer is full or the whole line has arrived
        if (this.queue.length * 20 < this.prebufferMs && !this.streamDone) {
          next = Date.now() + 20;
          this.pacer = setTimeout(tick, 20);
          return;
        }
        started = true;
        next = Date.now();
      }
      const frame = this.queue.shift();
      if (frame) {
        this.t.sendAudio(frame);
        this.playedMs += 20;
      } else if (this.streamDone && this.state === "speaking") {
        this.stopPacer();
        return this.afterPlayback();
      } else if (this.state === "speaking") {
        this.turnUnderrunMs += 20; // synthesis fell behind playback: a hole the caller hears
      }
      next += 20;
      this.pacer = setTimeout(tick, Math.max(0, next - Date.now()));
    };
    this.pacer = setTimeout(tick, 0);
  }

  stopPacer() {
    clearTimeout(this.pacer);
    this.pacer = null;
  }

  afterPlayback() {
    this.adaptBuffer();
    if (this.endAfterPlayback) return this.close(this.endAfterPlayback);
    this.state = "listening";
    if (this.pendingFinal !== null) {
      const t = this.pendingFinal;
      this.pendingFinal = null;
      return this.onFinal(t);
    }
    clearTimeout(this.noInputTimer);
    this.noInputTimer = setTimeout(() => this.state === "listening" && this.turn(""), CONFIG.noInputMs);
  }

  adaptBuffer() {
    const u = this.turnUnderrunMs;
    this.metrics.underrunMs += u;
    this.prebufferMs = u > 0 ? Math.min(CONFIG.maxPrebufferMs, this.prebufferMs + u) : Math.max(CONFIG.prebufferMs, this.prebufferMs - 100);
    this.turnUnderrunMs = 0;
  }

  /* ---- barge-in -------------------------------------------------------------------- */

  onSpeechStart() {
    clearTimeout(this.noInputTimer);
    if (!CONFIG.bargeIn || this.state !== "speaking" || this.endAfterPlayback) return;
    if (Date.now() - this.turnStartedAt < CONFIG.bargeGraceMs) return;
    const reactedAt = Date.now();
    this.playAbort?.abort();
    this.queue.length = 0;
    this.stopPacer();
    this.t.clearAudio();
    this.interrupted = { playedMs: this.playedMs, totalMs: 0 };
    this.state = "listening";
    this.metrics.bargeIns.push({ playedMs: this.playedMs, at: reactedAt });
    log("info", "barge-in: agent stopped", { conn: this.id, session: this.session, playedMs: this.playedMs });
  }

  /* ---- turns ----------------------------------------------------------------------- */

  onFinal(text) {
    if (this.state === "speaking" && !CONFIG.bargeIn) return; // half-duplex: ignore talk-over
    if (this.state === "thinking" || this.state === "speaking") {
      this.pendingFinal = [this.pendingFinal, text].filter(Boolean).join(" ");
      return;
    }
    if (this.state === "listening") this.turn(text);
  }

  async turn(text) {
    clearTimeout(this.noInputTimer);
    this.state = "thinking";
    this.metrics.turns++;
    const interrupted = this.interrupted;
    this.interrupted = null;
    try {
      const r = await consoleApi("POST", `/api/playbook-sessions/${this.session}/turn`, { utterance: text, ...(interrupted ? { interrupted } : {}) });
      log("info", "turn", { conn: this.id, session: this.session, heard: text, action: r.trace?.action, done: r.done, outcome: r.outcome });
      if (this.state === "closing" || this.state === "closed") return;
      this.play(r.prompt, r.done ? (r.transferTo ? `transfer:${r.transferTo}` : `end:${r.outcome}`) : null);
    } catch (e) {
      log("warn", "turn failed", { conn: this.id, error: String(e), status: e.status });
      if (e.status === 409) return this.close("session-closed");
      this.state = "listening";
    }
  }

  /* ---- teardown -------------------------------------------------------------------- */

  async close(reason) {
    if (this.state === "closing" || this.state === "closed") return;
    this.state = "closing";
    clearTimeout(this.noInputTimer);
    this.playAbort?.abort();
    this.stopPacer();
    try {
      this.stt?.send(JSON.stringify({ type: "close" }));
      this.stt?.close();
    } catch {
      /* already closed */
    }
    if (this.session) {
      // keep the console's lifecycle in step with the line
      const action = reason.startsWith("transfer:") ? "transfer" : "hangup";
      const why = reason.startsWith("transfer:") ? undefined : reason.startsWith("end:") ? "completed" : reason;
      await consoleApi("POST", `/api/playbook-sessions/${this.session}/control`, { action, to: reason.split(":")[1], reason: why, by: "gateway" }).catch(() => undefined);
      if (action === "transfer") await consoleApi("POST", `/api/playbook-sessions/${this.session}/control`, { action: "hangup", reason: "transferred", by: "gateway" }).catch(() => undefined);
    }
    this.state = "closed";
    live--;
    log("info", "call closed", { conn: this.id, session: this.session, reason, turns: this.metrics.turns, bargeIns: this.metrics.bargeIns.length, underrunMs: this.metrics.underrunMs, prebufferMs: this.prebufferMs });
    this.t.hangup(reason);
  }
}

/* ---------------------------------------------------------------- auth */

function tokenOk(given) {
  if (!CONFIG.token) return true; // open: only for local development
  const a = Buffer.from(String(given ?? ""));
  const b = Buffer.from(CONFIG.token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ---------------------------------------------------------------- HTTP + Media Streams WebSocket */

const http = createHttpServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && url.pathname === "/health") return json(200, { ok: true, liveCalls: live, maxConnections: CONFIG.maxConnections, bargeIn: CONFIG.bargeIn });
  if (req.method === "POST" && url.pathname === "/prepare") {
    if (!tokenOk(req.headers["x-gateway-token"])) return json(401, { error: "bad token" });
    let body = "";
    for await (const c of req) body += c;
    try {
      const p = JSON.parse(body);
      if (!/^[0-9a-f-]{36}$/i.test(p.uuid ?? "") || !p.playbook) return json(400, { error: "uuid and playbook required" });
      prepared.set(p.uuid.toLowerCase(), { playbook: p.playbook, customer: p.customer ?? {}, voice: p.voice, at: Date.now() });
      for (const [k, v] of prepared) if (Date.now() - v.at > 10 * 60_000) prepared.delete(k);
      return json(200, { ok: true });
    } catch {
      return json(400, { error: "body must be JSON" });
    }
  }
  json(404, { error: "not found" });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
http.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname !== "/media" || !tokenOk(url.searchParams.get("token") ?? req.headers["x-gateway-token"])) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
});

wss.on("connection", (ws) => {
  if (live >= CONFIG.maxConnections) return ws.close(1013, "busy");
  live++;
  const id = `ws-${randomUUID().slice(0, 8)}`;
  let streamSid = null;
  let bridge = null;
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  const transport = {
    inputEncoding: "ulaw",
    sendAudio: (frame) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ event: "media", streamSid, media: { payload: frame.toString("base64") } })),
    clearAudio: () => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ event: "clear", streamSid })),
    hangup: (reason) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ event: "mark", streamSid, mark: { name: `hangup:${reason}` } }));
        ws.close(1000, reason.slice(0, 120));
      }
    },
  };
  ws.on("message", async (raw) => {
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (m.event === "start") {
      streamSid = m.start?.streamSid ?? m.streamSid ?? id;
      const p = m.start?.customParameters ?? {};
      let customer = {};
      try {
        customer = typeof p.customer === "string" ? JSON.parse(p.customer) : (p.customer ?? {});
      } catch {
        /* keep empty */
      }
      bridge = new CallBridge(transport, id);
      bridge.start({ playbook: p.playbook || CONFIG.defaultPlaybook, customer, voice: p.voice }).catch((e) => {
        log("error", "call start failed", { conn: id, error: String(e) });
        bridge.close(`error:${e.status === 503 ? "busy" : "start-failed"}`);
      });
    } else if (m.event === "media" && bridge && m.media?.payload) {
      if (m.media.track && m.media.track !== "inbound") return;
      bridge.inbound(Buffer.from(m.media.payload, "base64"));
    } else if (m.event === "stop") {
      bridge?.close("caller-hangup");
    }
  });
  ws.on("close", () => {
    if (bridge) bridge.close("caller-hangup");
    else live--;
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 15_000).unref();

/* ---------------------------------------------------------------- Asterisk AudioSocket (TCP) */

const AS = { HANGUP: 0x00, UUID: 0x01, AUDIO: 0x10, ERROR: 0xff };
function asFrame(type, payload = Buffer.alloc(0)) {
  const h = Buffer.alloc(3);
  h[0] = type;
  h.writeUInt16BE(payload.length, 1);
  return Buffer.concat([h, payload]);
}

const audioSocket = createTcpServer((sock) => {
  if (live >= CONFIG.maxConnections) {
    sock.end(asFrame(AS.HANGUP));
    return;
  }
  live++;
  const id = `as-${randomUUID().slice(0, 8)}`;
  let buf = Buffer.alloc(0);
  let bridge = null;
  sock.setNoDelay(true);
  const transport = {
    inputEncoding: "pcm", // AudioSocket carries signed-linear 16-bit 8 kHz
    sendAudio: (ulaw) => sock.writable && sock.write(asFrame(AS.AUDIO, mulawToPcm16(ulaw))),
    clearAudio: () => undefined, // nothing buffered on the Asterisk side: frames are paced in real time
    hangup: () => sock.writable && sock.end(asFrame(AS.HANGUP)),
  };
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 3) {
      const type = buf[0];
      const len = buf.readUInt16BE(1);
      if (buf.length < 3 + len) break;
      const payload = buf.subarray(3, 3 + len);
      buf = buf.subarray(3 + len);
      if (type === AS.UUID && !bridge) {
        const hex = payload.toString("hex");
        const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        const meta = prepared.get(uuid) ?? { playbook: CONFIG.defaultPlaybook, customer: {} };
        prepared.delete(uuid);
        bridge = new CallBridge(transport, `${id}:${uuid}`);
        bridge.start(meta).catch((e) => {
          log("error", "call start failed", { conn: id, uuid, error: String(e) });
          bridge.close("error:start-failed");
        });
      } else if (type === AS.AUDIO && bridge) {
        bridge.inbound(payload);
      } else if (type === AS.HANGUP || type === AS.ERROR) {
        bridge?.close(type === AS.HANGUP ? "caller-hangup" : "line-error");
      }
    }
  });
  sock.on("close", () => {
    if (bridge) bridge.close("caller-hangup");
    else live--;
  });
  sock.on("error", () => sock.destroy());
});

http.listen(CONFIG.port, () => log("info", "media gateway listening", { http: CONFIG.port, console: CONFIG.consoleUrl, speech: CONFIG.speechUrl, bargeIn: CONFIG.bargeIn, auth: CONFIG.token ? "token" : "OPEN (set GATEWAY_TOKEN)" }));
if (CONFIG.audioSocketPort) audioSocket.listen(CONFIG.audioSocketPort, () => log("info", "audiosocket listening", { port: CONFIG.audioSocketPort }));

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    log("info", "shutting down", { liveCalls: live });
    http.close();
    audioSocket.close();
    setTimeout(() => process.exit(0), 500).unref();
  });
}
