// Real-browser live-mode test (barge-in, turn-taking) with a fake microphone.
// Needs: Chrome, `npm i puppeteer-core`, the app on :3100, a speech service started with
// SPEECH_BACKEND=fake SPEECH_FAKE_TTS_SECONDS=1.5, and /tmp/caller.wav (3 s silence, 1.4 s speech, 6 s silence).
import puppeteer from "puppeteer-core";
const B = "http://127.0.0.1:3100";
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
         "--use-file-for-fake-audio-capture=/tmp/caller.wav", "--autoplay-policy=no-user-gesture-required"],
});
const page = await browser.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
page.on("response", (r) => { if (r.status() >= 400) logs.push(`[http ${r.status()}] ${r.url()}`); });
// instrument audio playback: record play / pause / ended with timestamps
await page.evaluateOnNewDocument(() => {
  window.__audio = [];
  const t0 = performance.now();
  const P = HTMLMediaElement.prototype;
  for (const ev of ["play", "pause"]) {
    const orig = P[ev];
    P[ev] = function (...a) { window.__audio.push({ ev, t: Math.round(performance.now() - t0), vol: this.volume }); return orig.apply(this, a); };
  }
  document.addEventListener("ended", (e) => window.__audio.push({ ev: "ended", t: Math.round(performance.now() - t0) }), true);
});
await page.goto(B, { waitUntil: "networkidle0" });
const clickText = async (txt) => {
  const ok = await page.evaluate((txt) => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim().toLowerCase() === txt);
    if (b) { b.click(); return true; } return false;
  }, txt);
  if (!ok) throw new Error(`no button "${txt}"`);
};
const buttons = await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.textContent.trim()).filter(Boolean));
console.log("buttons:", buttons.slice(0, 12).join(" | "));
const answerLabel = buttons.find((b) => /answer|pick up/i.test(b));
await clickText(answerLabel.toLowerCase());
await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim().toLowerCase() === "live"), { timeout: 10000 });
await clickText("live");
console.log("live mode on at", await page.evaluate(() => Math.round(performance.now())), "ms");
await new Promise((r) => setTimeout(r, 16000));
const audio = await page.evaluate(() => window.__audio);
const board = await (await fetch(`${B}/api/board`)).json();
const callId = board.calls[0].id;
const detail = await (await fetch(`${B}/api/calls/${callId}`)).json();
console.log("audio timeline:", JSON.stringify(audio));
console.log("call", callId, "state", detail.call.state, "attempts", detail.call.attempts);
for (const e of detail.events) if (["note", "stt", "tts", "eval"].includes(e.kind)) console.log(`  ${e.role.padEnd(8)} ${e.kind.padEnd(5)} ${String(e.text).slice(0, 110)} ${e.meta?.channel ? "· " + e.meta.channel : ""}`);
console.log(logs.filter((l) => /http 4|http 5|pageerror/.test(l)).slice(0, 8).join("\n") || "no failed requests");
await browser.close();
