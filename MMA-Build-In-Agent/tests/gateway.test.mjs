/* End-to-end phone-call test for the media gateway (needs the console, the speech service and the
 * gateway running; see docs/ARCHITECTURE.md). A simulated carrier connects with the Media Streams
 * protocol, streams caller audio in real time (20 ms mu-law frames, silence between utterances) and:
 *   1. talks over the agent's opening line          -> expects "clear" (barge-in) within ~1 s
 *   2. answers the rest of the call normally         -> expects the sale to reach the checkout team
 * Then it checks the console's session record: outcome, lifecycle status, barge-in event.
 *
 *   GATEWAY_URL=ws://127.0.0.1:8090/media GATEWAY_TOKEN=... CONSOLE_URL=http://127.0.0.1:3000 \
 *   CLIPS=/path/to/clips node tests/gateway.test.mjs
 * Clips are 8 kHz mu-law files: gw_goon, gw_take, gw_black, gw_yesgo (.ulaw).
 */
import { readFileSync } from "node:fs";
import WebSocket from "ws";

const GW = process.env.GATEWAY_URL ?? "ws://127.0.0.1:8090/media";
const TOKEN = process.env.GATEWAY_TOKEN ?? "";
const CONSOLE = process.env.CONSOLE_URL ?? "http://127.0.0.1:3000";
const CLIPS = process.env.CLIPS ?? ".";
const clip = (n) => readFileSync(`${CLIPS}/gw_${n}.ulaw`);

const t0 = Date.now();
const ms = () => Date.now() - t0;
const SILENCE = Buffer.alloc(160, 0xff);
let outgoing = Buffer.alloc(0); // caller audio waiting to be sent
let speakingSince = null; // when the current caller clip started
const agentAudio = []; // timestamps of agent media frames
let clearAt = null;
let bargeSentAt = null;
let closedWith = null;
const marks = [];
const script = ["take", "black", "yesgo"];
let lastAgentFrame = 0;
let clipEndsAt = 0; // when the caller's current clip finished playing out
const clears = []; // reaction times for every barge-in
const gaps = []; // silences inside the agent's audio (between frames)

const ws = new WebSocket(`${GW}?token=${encodeURIComponent(TOKEN)}`);
ws.on("open", () => {
  ws.send(JSON.stringify({ event: "connected", protocol: "Call", version: "1.0.0" }));
  ws.send(JSON.stringify({ event: "start", streamSid: "MZtest", start: { streamSid: "MZtest", callSid: "CAtest", customParameters: { playbook: "cold-call-bag-sales", customer: JSON.stringify({ first_name: "Ali" }) } } }));
  // the carrier sends audio continuously: caller speech when there is some, silence otherwise
  let next = Date.now();
  const tick = () => {
    if (ws.readyState !== WebSocket.OPEN) return;
    let frame = SILENCE;
    if (outgoing.length) {
      frame = outgoing.subarray(0, 160);
      outgoing = outgoing.subarray(160);
      if (frame.length < 160) frame = Buffer.concat([frame, SILENCE.subarray(0, 160 - frame.length)]);
    }
    ws.send(JSON.stringify({ event: "media", streamSid: "MZtest", media: { track: "inbound", payload: frame.toString("base64") } }));
    next += 20;
    setTimeout(tick, Math.max(0, next - Date.now()));
  };
  tick();
});

ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.event === "media") {
    const now = ms();
    const prevFrame = agentAudio[agentAudio.length - 1];
    if (prevFrame !== undefined && now - prevFrame > 250 && now - prevFrame < 4000) gaps.push({ at: now, gap: now - prevFrame });
    agentAudio.push(now);
    lastAgentFrame = Date.now();
    // 1. barge-in: 1.5 s into the agent's first line, the caller talks over it
    if (bargeSentAt === null && agentAudio.length === 75) {
      bargeSentAt = ms();
      outgoing = clip("goon");
      clipEndsAt = bargeSentAt + (outgoing.length / 160) * 20;
      console.log(`  ${bargeSentAt} ms  caller talks over the agent ("Yeah, go on.")`);
    }
  } else if (m.event === "clear") {
    clearAt ??= ms();
    const since = ms() - (speakingSince ?? bargeSentAt);
    clears.push(since);
    console.log(`  ${ms()} ms  gateway: clear (agent stopped) ${since} ms after the caller started`);
  } else if (m.event === "mark") {
    marks.push(m.mark?.name);
  }
});

// 2. normal turns: once the agent has answered our last words and then been quiet for 1.2 s
const turnTimer = setInterval(() => {
  if (!bargeSentAt || clearAt === null || outgoing.length) return;
  const lastAgent = agentAudio[agentAudio.length - 1] ?? 0;
  if (lastAgent > clipEndsAt && Date.now() - lastAgentFrame > 1200) {
    const next = script.shift();
    if (!next) return;
    speakingSince = ms();
    outgoing = clip(next);
    clipEndsAt = speakingSince + (outgoing.length / 160) * 20;
    console.log(`  ${speakingSince} ms  caller: ${next}`);
  }
}, 100);

ws.on("close", async (code, reason) => {
  clearInterval(turnTimer);
  closedWith = `${code} ${reason}`;
  console.log(`  ${ms()} ms  line closed by the gateway: ${closedWith}; marks: ${marks.join(", ")}`);
  await new Promise((r) => setTimeout(r, 800));
  const list = await (await fetch(`${CONSOLE}/api/playbook-sessions?status=all&limit=5`)).json();
  const s = list.sessions.find((x) => x.channel === "phone");
  const full = (await (await fetch(`${CONSOLE}/api/playbook-sessions/${s.id}`)).json()).session;
  const barge = (full.events ?? []).filter((e) => e.type === "barge_in");
  console.log(`\n  gaps in agent audio > 250 ms: ${gaps.map((g) => `${g.gap} ms @${g.at}`).join(", ") || "none"}`);
  console.log("\n  transcript:");
  for (const t of full.transcript) console.log(`    ${t.role === "agent" ? "BOT" : "YOU"}: ${t.text}`);
  const checks = [
    [clears.length === 1 && clears[0] < 1500, `barge-in: agent stopped ${clears[0]} ms after the caller started (< 1500 ms); ${clears.length} interruption(s)`],
    [/one black bag/.test(full.transcript.map((t) => t.text).join(" ")), "the caller's colour (black) was read back"],
    [barge.length >= 1, `barge-in recorded on the session (${barge.map((b) => `heard ${b.playedMs} ms`).join(", ")})`],
    [full.outcome === "SALE" && full.transferTo === "checkout", `outcome ${full.outcome} -> ${full.transferTo}`],
    [full.status === "ended" && full.endedReason === "transferred", `lifecycle: ${full.status} (${full.endedReason})`],
    [marks.some((m) => m?.startsWith("hangup:transfer:checkout")), "line handed over with a transfer mark"],
  ];
  let failed = 0;
  console.log("");
  for (const [ok, what] of checks) {
    if (!ok) failed++;
    console.log(`  ${ok ? "ok" : "FAIL"} ${what}`);
  }
  console.log(failed ? `\n${failed} FAILED` : "\nGATEWAY CALL PASSED");
  process.exit(failed ? 1 : 0);
});

setTimeout(() => {
  console.log("timeout");
  process.exit(2);
}, 180_000);
