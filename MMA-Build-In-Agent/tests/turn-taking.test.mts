// node --experimental-strip-types tests/turn-taking.test.mts
import assert from "node:assert/strict";
import { TurnTaker } from "../src/lib/live/turn-taking.ts";

const F = 20;
function run(tt: TurnTaker, pattern: Array<[number, number]>, t0 = 0) {
  // pattern: [ms, rms]
  const events: Array<{ t: number; type: string; [k: string]: unknown }> = [];
  let t = t0;
  for (const [ms, rms] of pattern) for (let i = 0; i < ms; i += F) { t += F; for (const e of tt.feed(rms, t)) events.push({ t, ...e }); }
  return { events, t };
}
const SIL = 0.002, VOICE = 0.08, ECHO = 0.03;

// 1. barge-in: caller talks over the agent -> stopped within ~200 ms; echo-level audio does not trigger
{
  // agent audio starts at 1000 ms: its echo (0.03) is in the mic; the caller speaks at 1600 ms
  const tt = new TurnTaker(); tt.listen("confirm", 0);
  run(tt, [[1000, SIL]]);
  tt.setAgentSpeaking(true, 1000);
  const { events } = run(tt, [[600, ECHO], [400, VOICE]], 1000);
  const b = events.find((e) => e.type === "barge-in")!;
  assert.ok(b, "barge-in fired");
  assert.ok(b.t > 1600, `false barge-in on echo at ${b.t} ms`);
  assert.ok(b.t - 1600 <= 220, `barge-in latency ${b.t - 1600} ms`);
  assert.equal(events.filter((e) => e.type === "barge-in").length, 1);
  console.log("ok barge-in after", b.t - 1600, "ms of caller speech; echo ignored; agent spoke", b.agentSpokeMs, "ms");
}
// 2. quick yes/no ends fast; digits get more room
{
  const a = new TurnTaker(); a.listen("confirm", 0);
  const r1 = run(a, [[300, SIL], [400, VOICE], [1000, SIL]]);
  const e1 = r1.events.find((e) => e.type === "end-of-turn")!;
  const b = new TurnTaker(); b.listen("last4", 0);
  // "four four ... (pause 900ms) ... one seven" must NOT be cut at the pause
  const r2 = run(b, [[300, SIL], [600, VOICE], [900, SIL], [600, VOICE], [1600, SIL]]);
  const ends = r2.events.filter((e) => e.type === "end-of-turn");
  assert.equal(ends.length, 1, "digits not cut mid-thought");
  assert.ok(ends[0].t > 2400, "ended after the second group");
  console.log("ok yes/no ended", e1.t - 700, "ms after speech; digits survived a 900 ms mid-pause, ended", ends[0].t - 2400, "ms after");
}
// 3. server says unfinished -> engine waits longer, then ends
{
  const tt = new TurnTaker(); tt.listen("dob", 0);
  run(tt, [[200, SIL], [700, VOICE], [1200, SIL]]);
  tt.continueTurn(2100);
  const r = run(tt, [[2000, SIL], [600, VOICE], [1400, SIL]], 2100);
  const end = r.events.find((e) => e.type === "end-of-turn")!;
  assert.ok(end && end.continued, "continued turn ends with continued=true");
  console.log("ok continue: caller resumed after 2 s, turn ended", end.t - 4700, "ms after they stopped");
}
// 4. backchannel during a long explanation, at a short pause, max 2, not for codes
{
  const tt = new TurnTaker(); tt.listen("text", 0);
  const talk: Array<[number, number]> = [];
  for (let i = 0; i < 6; i++) talk.push([1500, VOICE], [400, SIL]);
  talk.push([1500, SIL]);
  const r = run(tt, talk);
  const bcs = r.events.filter((e) => e.type === "backchannel");
  assert.ok(bcs.length >= 1 && bcs.length <= 2, `backchannels ${bcs.length}`);
  const otp = new TurnTaker(); otp.listen("otp", 0);
  assert.equal(run(otp, talk).events.filter((e) => e.type === "backchannel").length, 0, "no mm-hmm while reading a code");
  console.log("ok backchannel x", bcs.length, "at", bcs.map((b) => b.t), "ms; none during codes");
}
// 5. no speech -> event instead of dead air
{
  const tt = new TurnTaker(); tt.listen("confirm", 0);
  const r = run(tt, [[9500, SIL]]);
  assert.ok(r.events.some((e) => e.type === "no-speech"));
  console.log("ok no-speech after", r.events.find((e) => e.type === "no-speech")!.t, "ms");
}
// 1b. loud agent echo from the very first frame (no AEC) still does not trigger barge-in
{
  const tt = new TurnTaker(); tt.listen("confirm", 0); tt.setAgentSpeaking(true, 0);
  const r = run(tt, [[3000, 0.05]]);
  assert.equal(r.events.filter((e) => e.type === "barge-in").length, 0, "own loud echo is not a barge-in");
  const r2 = run(tt, [[300, 0.16]], 3000);
  assert.ok(r2.events.some((e) => e.type === "barge-in"), "caller clearly louder than echo still barges in");
  console.log("ok loud echo ignored; caller over loud echo detected after", r2.events.find((e) => e.type === "barge-in")!.t - 3000, "ms");
}
// 6. noisy room: floor adapts, steady noise is not speech
{
  const tt = new TurnTaker(); tt.listen("confirm", 0);
  const r = run(tt, [[4000, 0.01], [1000, 0.011]]);
  assert.ok(!r.events.some((e) => e.type === "speech-start"), "steady noise is not speech");
  console.log("ok steady room noise ignored");
}
// 7. neural VAD: a loud non-speech sound (door, typing) over the agent is not a barge-in
{
  const feedWith = (tt: TurnTaker, ms: number, rms: number, prob: number, t0: number) => {
    const ev: string[] = [];
    let t = t0;
    for (let i = 0; i < ms; i += F) { t += F; for (const e of tt.feed(rms, t, prob)) ev.push(e.type); }
    return { ev, t };
  };
  const tt = new TurnTaker(); tt.listen("confirm", 0); tt.setAgentSpeaking(true, 0);
  let r = feedWith(tt, 1000, ECHO, 0.05, 0);
  r = feedWith(tt, 400, 0.2, 0.08, r.t); // loud thump, VAD says "not speech"
  assert.ok(!r.ev.includes("barge-in"), "loud non-speech is not a barge-in when the VAD disagrees");
  const r2 = feedWith(tt, 400, 0.2, 0.97, r.t); // the caller actually talks
  assert.ok(r2.ev.includes("barge-in"), "real speech still barges in");
  console.log("ok neural VAD: loud noise ignored, real speech barges in");
}
console.log("ALL TURN-TAKING TESTS PASSED");
