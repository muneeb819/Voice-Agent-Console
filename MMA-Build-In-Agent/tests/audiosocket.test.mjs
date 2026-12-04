import { connect } from "node:net";
const uuid = "3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f";
const r = await fetch("http://127.0.0.1:8090/prepare", { method: "POST", headers: { "content-type": "application/json", "x-gateway-token": "gw-test-token" }, body: JSON.stringify({ uuid, playbook: "medical-appointment", customer: { first_name: "James", doctor: "Doctor Patel" } }) });
console.log("prepare:", r.status, await r.text());
const frame = (type, payload = Buffer.alloc(0)) => { const h = Buffer.alloc(3); h[0] = type; h.writeUInt16BE(payload.length, 1); return Buffer.concat([h, payload]); };
const sock = connect(9092, "127.0.0.1");
let audioBytes = 0, firstAudioAt = null, hangupFromGw = false; const t0 = Date.now();
let buf = Buffer.alloc(0);
sock.on("data", (d) => { buf = Buffer.concat([buf, d]); while (buf.length >= 3) { const t = buf[0], len = buf.readUInt16BE(1); if (buf.length < 3 + len) break; if (t === 0x10) { audioBytes += len; firstAudioAt ??= Date.now() - t0; } if (t === 0x00) hangupFromGw = true; buf = buf.subarray(3 + len); } });
sock.on("connect", () => {
  sock.write(frame(0x01, Buffer.from(uuid.replace(/-/g, ""), "hex")));
  const silence = Buffer.alloc(320); // 20 ms slin16 8 kHz
  const iv = setInterval(() => sock.write(frame(0x10, silence)), 20);
  setTimeout(async () => {
    clearInterval(iv);
    sock.write(frame(0x00)); // caller hangs up
    setTimeout(async () => {
      const list = await (await fetch("http://127.0.0.1:3100/api/playbook-sessions?status=all&limit=3")).json();
      const s = list.sessions.find((x) => x.playbookId === "medical-appointment" && x.channel === "phone");
      console.log(`agent audio: ${(audioBytes / 16000).toFixed(1)} s (first after ${firstAudioAt} ms); session ${s?.id} ${s?.status} ${s?.endedReason} ${s?.outcome}`);
      const ok = audioBytes > 16000 && s?.status === "ended" && s?.endedReason === "caller-hangup";
      console.log(ok ? "AUDIOSOCKET CALL PASSED" : "AUDIOSOCKET CALL FAILED");
      process.exit(ok ? 0 : 1);
    }, 1500);
  }, 9000);
});
