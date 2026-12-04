/* Scripted conversations through the playbook engine (no speech service needed: keyword intents and
 * word matching). Run: node --experimental-strip-types tests/playbook.test.mts */
import { readFileSync } from "node:fs";
import { callerTurn, startCall, type Ctx } from "../src/lib/playbook/engine.ts";
import { keywordIntent } from "../src/lib/intent.ts";
import { displayText } from "../src/lib/conversation/compose.ts";
import { validatePlaybook } from "../src/lib/playbook/validate.ts";
import type { Playbook } from "../src/lib/playbook/types.ts";
import { guard, spoken } from "../src/lib/llm/brain.ts";
import { parseJsonObject } from "../src/lib/llm/provider.ts";

const load = (id: string) => JSON.parse(readFileSync(new URL(`../playbooks/${id}.json`, import.meta.url), "utf8")) as Playbook;
const NOW = new Date(2026, 11, 1, 10, 0); // Tue 1 Dec 2026, 10:00
let failures = 0;

async function convo(id: string, ctx: Ctx, lines: Array<[string, (r: any) => boolean, string]>, title: string) {
  const pb = load(id);
  const v = validatePlaybook(pb);
  if (!v.ok) throw new Error(`${id}: ${v.errors.join("; ")}`);
  let r = startCall(pb, { ...ctx, now: NOW });
  console.log(`\n=== ${title}\n  BOT: ${displayText(r.parts)}`);
  for (const [said, check, what] of lines) {
    r = await callerTurn(pb, r.state, said, keywordIntent(said), { ...ctx, now: NOW });
    const ok = check(r);
    if (!ok) failures++;
    console.log(`  YOU: ${said}\n  BOT: ${displayText(r.parts)}\n       ${ok ? "ok" : "FAIL"} ${what} [${r.trace.action}${r.trace.match ? " " + r.trace.match.id : ""}] mood=${r.mood}${r.done ? " DONE " + r.outcome : ""}`);
  }
}

const say = (re: RegExp) => (r: any) => re.test(displayText(r.parts));
const outcome = (o: string) => (r: any) => r.done && r.outcome === o;

const debtor = { customer: { first_name: "Maria", last_name: "Lopez", dob: "1984-07-02", creditor: "Brightline Card", balance: 1250 } };

await convo("credit-recovery", debtor, [
  ["yes speaking", say(/date of birth/), "asks DOB after right party"],
  ["how much do i owe", say(/once I've confirmed/), "no balance before identity check"],
  ["July 2nd 1984", say(/attempt to collect a debt[\s\S]*balance is one thousand two hundred fifty dollars[\s\S]*full balance today/i), "disclosure, balance, question"],
  ["no i can't", say(/what amount could you manage/i), "asks for an amount"],
  ["maybe two fifty", say(/two hundred fifty dollars, is that right/), "reads the amount back"],
  ["yes", say(/what date/i), "asks the date"],
  ["next friday", say(/Friday|December/), "reads the date back"],
  ["yes", outcome("PTP"), "promise to pay recorded"],
], "Credit recovery: partial payment promise");

await convo("credit-recovery", debtor, [
  ["no, wrong number", outcome("WRONG-PARTY"), "wrong party: no details given"],
], "Credit recovery: wrong person");

await convo("credit-recovery", debtor, [
  ["yes", say(/date of birth/), ""],
  ["1984-07-02", say(/full balance today/), ""],
  ["this isn't my debt, i already paid this", (r) => r.done && r.outcome === "DISPUTE" && r.transferTo === "disputes", "dispute goes to the disputes team"],
], "Credit recovery: dispute");

await convo("credit-recovery", debtor, [
  ["yes", say(/date of birth/), ""],
  ["march 3 1990", say(/doesn't match|date of birth/), "wrong DOB: asks again or stops"],
  ["march 3 1990", outcome("RPV-FAIL"), "stops without disclosing"],
], "Credit recovery: failed identity");

await convo("credit-recovery", debtor, [
  ["stop calling me", outcome("DNC"), "opt-out honoured at once"],
], "Credit recovery: opt-out");

await convo("credit-recovery", debtor, [
  ["are you a robot", say(/automated assistant, not a person[\s\S]*Maria Lopez/), "honest, then back to the question"],
  ["yes", say(/date of birth/), ""],
  ["1984-07-02", say(/full balance/), ""],
  ["i lost my job and i have no money", (r) => r.outcome === "HARDSHIP" && /sorry/i.test(displayText(r.parts)), "hardship: empathy + specialist"],
], "Credit recovery: bot question + hardship");

const patient = { customer: { first_name: "James", doctor: "Doctor Patel" } };
await convo("medical-appointment", patient, [
  ["yes this is james", say(/follow-up visit with Doctor Patel/), ""],
  ["sure", say(/I have .*Tuesday|this Friday|Wednesday/), "offers real slots"],
  ["is there parking", say(/free parking[\s\S]*(day|time)/i), "answers FAQ then returns"],
  ["thursday afternoon", say(/Thursday.*(two|afternoon).*book it/i), "snaps to the open Thursday slot and confirms"],
  ["yes please", say(/reminder/), ""],
  ["text me", say(/All set/), ""],
], "Clinic: booking with a side question");

await convo("medical-appointment", patient, [
  ["yes", say(/good time/), ""],
  ["should i stop my medication", say(/not able to give medical advice/), "no medical advice"],
  ["i have chest pain right now", outcome("SAFETY"), "emergency stops the call"],
], "Clinic: medical question and emergency");

await convo("medical-appointment", patient, [
  ["yes", say(/good time/), ""],
  ["no i'm driving", (r) => /better time/.test(displayText(r.parts)), "callback asked"],
  ["tomorrow at 5", outcome("CALLBACK"), "callback set"],
], "Clinic: call back later");

const lead = { customer: { first_name: "Ali" } };
await convo("cold-call-bag-sales", lead, [
  ["yeah go on", say(/full-grain[\s\S]*order one/i), "pitch + question"],
  ["kitne ka hai", say(/hundred and forty nine/), "romanized Urdu price question answered"],
  ["that's too expensive", say(/thirty days[\s\S]*order/i), "objection handled once, back to the question"],
  ["that's too expensive", outcome("PRICE"), "second time: respected, call closed"],
], "Sales: price objection respected");

await convo("cold-call-bag-sales", lead, [
  ["sure", say(/order one/), ""],
  ["i'll take one", say(/brown, black, or tan/), ""],
  ["the black one", say(/one black bag/), ""],
  ["yes go ahead", (r) => r.outcome === "SALE" && r.transferTo === "checkout", "sale goes to secure checkout"],
], "Sales: order");

await convo("cold-call-bag-sales", lead, [
  ["I'm not interested", say(/text with the details/), "one soft offer"],
  ["no", outcome("NOT-INTERESTED"), "closes politely"],
], "Sales: not interested");

await convo("cold-call-bag-sales-es", { customer: { first_name: "Lucía" } }, [
  ["sí, dígame", say(/plena flor[\s\S]*pedir uno/), "Spanish pitch"],
  ["¿cuánto tarda el envío?", say(/tres a cinco días[\s\S]*(pedirlo|detalles)/), "Spanish FAQ, then back"],
  ["lo quiero", say(/marrón, negro o camel/), ""],
  ["negro", say(/bolso negro/), ""],
  ["sí", (r) => r.outcome === "SALE" && !/\b(Got it|Thanks|Perfect)\b/.test(displayText(r.parts)), "sale, no English slipped in"],
], "Sales in Spanish");

// Model misreads measured on real calls must not derail the flow.
{
  const pb = load("medical-appointment");
  const ctx = { customer: patient.customer, now: NOW };
  let r = startCall(pb, ctx);
  const model = (intent: any, confidence: number) => ({ intent, confidence, topSimilarity: 0.72, source: "model" as const });
  r = await callerTurn(pb, r.state, "Yes please", model("wait", 0.63), ctx);
  const ok1 = r.trace.action === "filled";
  r = await callerTurn(pb, r.state, "Sure go ahead", model("wait", 0.76), ctx);
  const ok2 = r.trace.action === "filled";
  r = await callerTurn(pb, r.state, "Thursday afternoon works", model("callback", 0.6), ctx);
  const ok3 = r.trace.action === "confirm" && !/keep this quick/.test(displayText(r.parts));
  r = await callerTurn(pb, r.state, "Hold on a second", model("wait", 0.7), ctx);
  const ok4 = r.trace.action === "hold";
  for (const [ok, what] of [[ok1, "'Yes please' heard as wait still answers yes"], [ok2, "'Sure go ahead' still answers yes"], [ok3, "'Thursday afternoon works' books, no rushed empathy"], [ok4, "a real 'hold on' (words agree) holds"]] as const) {
    if (!ok) failures++;
    console.log(`  ${ok ? "ok" : "FAIL"} ${what}`);
  }
}

// ---- number parsing regressions (money!)
{
  const { parseNumber } = await import("../src/lib/playbook/slots.ts");
  const cases: Array<[string, number | null]> = [
    ["I'm struggling a bit this month, I could probably do around three hundred", 300],
    ["a hundred", 100],
    ["a thousand two hundred", 1200],
    ["two fifty", 250],
    ["two hundred and fifty", 250],
    ["1,250", 1250],
    ["maybe 300 dollars", 300],
    ["I can do an extra fifty", 50],
    ["nothing right now", null],
  ];
  for (const [t, want] of cases) {
    const got = parseNumber(t);
    const ok = got === want;
    if (!ok) failures++;
    console.log(`  ${ok ? "ok" : "FAIL"} parseNumber(${JSON.stringify(t)}) = ${got}${ok ? "" : ` (want ${want})`}`);
  }
}

// ---- choice parsing regressions
{
  const { parseChoice } = await import("../src/lib/playbook/slots.ts");
  const colours = [{ value: "brown" }, { value: "black", synonyms: ["kaala"] }, { value: "tan" }];
  const intent = [{ value: "order", synonyms: ["i'll take one", "buy"] }, { value: "details" }, { value: "no" }];
  const cases: Array<[string, typeof colours, string | null]> = [
    ["The black one.", colours, "black"],
    ["I'll take one.", colours, null],
    ["the first one", colours, "brown"],
    ["option two", colours, "black"],
    ["the last one", colours, "tan"],
    ["The black one.", intent, null],
    ["I'll take one", intent, "order"],
  ];
  for (const [t, opts, want] of cases) {
    const got = parseChoice(t, opts)?.value ?? null;
    const ok = got === want;
    if (!ok) failures++;
    console.log(`  ${ok ? "ok" : "FAIL"} parseChoice(${JSON.stringify(t)}) = ${got}${ok ? "" : ` (want ${want})`}`);
  }
}

// ---- implied answers (no LLM)
{
  const check = (ok: boolean, what: string) => {
    if (!ok) failures++;
    console.log(`  ${ok ? "ok" : "FAIL"} ${what}`);
  };
  console.log("\n=== Implied answers, no LLM");
  const debt = load("credit-recovery");
  const dctx = { customer: debtor.customer, now: NOW };
  let d = startCall(debt, dctx);
  d = await callerTurn(debt, d.state, "yes", keywordIntent("yes"), dctx);
  d = await callerTurn(debt, d.state, "1984-07-02", keywordIntent("x"), dctx);
  d = await callerTurn(debt, d.state, "Honestly I'm struggling a bit this month, I could probably do around three hundred", keywordIntent("x"), dctx);
  check(d.state.slots.pay_full === "no" && /three hundred dollars, is that right/.test(displayText(d.parts)), "'I could do three hundred' -> not in full, $300 read back");
  const clinic = load("medical-appointment");
  const cctx = { customer: patient.customer, now: NOW };
  let c = startCall(clinic, cctx);
  c = await callerTurn(clinic, c.state, "yes", keywordIntent("yes"), cctx);
  c = await callerTurn(clinic, c.state, "Thursday afternoon works for me", keywordIntent("x"), cctx);
  check(c.state.slots.purpose === "yes" && /book it/.test(displayText(c.parts)), "'Thursday afternoon works' to 'is now a good time?' -> yes, and books Thursday");
}

// ---- LLM layer (fake brains; the real provider is exercised in tests/llm-live.test.mts)
{
  const check = (ok: boolean, what: string) => {
    if (!ok) failures++;
    console.log(`  ${ok ? "ok" : "FAIL"} ${what}`);
  };
  console.log("\n=== LLM: fallback, drive, guardrails");
  const pb = { ...load("medical-appointment"), llm: { mode: "fallback" as const } };
  const ctx = { customer: patient.customer, now: NOW };
  let r = startCall(pb, ctx);
  r = await callerTurn(pb, r.state, "yes", keywordIntent("yes"), ctx);
  r = await callerTurn(pb, r.state, "sure", keywordIntent("sure"), ctx);
  const meta = { provider: "fake", model: "fake-1", latencyMs: 5 };
  const brain = { side: async () => ({ say: "Yes, the building has step-free access and a lift.", action: "continue" as const, slots: {}, meta }) };
  const r2 = await callerTurn(pb, r.state, "is the building wheelchair accessible", keywordIntent("x"), { ...ctx, brain });
  check(r2.trace.action === "llm" && /step-free/.test(displayText(r2.parts)) && /(day and time|Which|works best)/i.test(displayText(r2.parts)), "fallback: LLM answers an uncovered question, then the flow re-asks");
  const down = { side: async () => ({ error: "timed out after 8000 ms" }) };
  const r3 = await callerTurn(pb, r.state, "is the building wheelchair accessible", keywordIntent("x"), { ...ctx, brain: down });
  check(r3.trace.action === "reask" && r3.trace.llm?.error?.includes("timed out") === true, "fallback: provider down -> deterministic re-ask, never silence");
  const r4 = await callerTurn(pb, r.state, "is there parking", keywordIntent("x"), { ...ctx, brain });
  check(r4.trace.action === "faq", "fallback: the playbook's own answer wins over the LLM");

  const debt = { ...load("credit-recovery"), llm: { mode: "drive" as const, instructions: "You are a respectful recovery agent." } };
  const dctx = { customer: debtor.customer, now: NOW };
  let d = startCall(debt, dctx);
  let llmCalls = 0;
  const drive = {
    drive: async (said: string) => {
      llmCalls++;
      if (/maria speaking/i.test(said)) return { say: "Thanks, Maria.", action: "continue" as const, slots: { right_party: "yes", offer_amount: "300" }, meta };
      if (/weather/i.test(said)) return { say: "I can't help with the weather, but I'm happy to help with your account.", action: "continue" as const, slots: {}, meta };
      return { say: "Thank you. I'll pass you to our hardship team.", action: "handoff" as const, to: "hardship", outcome: "HARDSHIP", slots: {}, meta };
    },
    side: brain.side,
  };
  d = await callerTurn(debt, d.state, "yes it's me", keywordIntent("yes it's me"), { ...dctx, brain: drive });
  check(d.trace.action === "filled" && llmCalls === 0, "drive: a clear answer is parsed instantly, no LLM call");
  d = startCall(debt, dctx);
  d = await callerTurn(debt, d.state, "well, Maria speaking, go on", keywordIntent("x"), { ...dctx, brain: drive });
  check(d.trace.action === "filled" && d.state.slots.right_party === "yes" && d.state.step === "dob" && !!d.trace.llm?.model, "drive: LLM pulls the answer from free speech, engine keeps the flow");
  const w = await callerTurn(debt, d.state, "what's the weather like", keywordIntent("x"), { ...dctx, brain: drive });
  check(w.trace.action === "llm" && w.state.step === "dob" && /account/.test(displayText(w.parts)), "drive: off-topic handled by the LLM, flow position unchanged");
  const stop = await callerTurn(debt, d.state, "stop calling me", keywordIntent("stop calling me"), { ...dctx, brain: drive });
  check(stop.outcome === "DNC", "drive: 'stop calling' still handled by the engine, not the model");
  d = await callerTurn(debt, d.state, "1984-07-02", keywordIntent("x"), { ...dctx, brain: drive });
  check(/attempt to collect a debt/.test(displayText(d.parts)), "drive: compliance disclosure is spoken verbatim by the engine");
  d = await callerTurn(debt, d.state, "no", keywordIntent("no"), { ...dctx, brain: drive });
  check(/two hundred fifty dollars|three hundred dollars, is that right|300/.test(displayText(d.parts)) || d.state.step === "promise_date", "drive: an amount given early is used when the flow gets there");
  d = await callerTurn(debt, startCall(debt, dctx).state, "I lost everything, I just can't deal with this", keywordIntent("x"), { ...dctx, brain: drive });
  check(d.done && d.outcome === "HARDSHIP" && d.transferTo === "hardship", "drive: model can hand off to a known team");

  // "I could do three hundred" then "Yes." must not become "yes, I'll pay in full"
  {
    let f = startCall(debt, dctx);
    f = await callerTurn(debt, f.state, "yes", keywordIntent("yes"), dctx);
    f = await callerTurn(debt, f.state, "1984-07-02", keywordIntent("x"), dctx);
    const floor = {
      drive: async (said: string) =>
        /struggling/.test(said)
          ? { say: "I understand. Would a smaller payment this month be easier?", action: "continue" as const, slots: {}, meta }
          : { say: "Okay.", action: "continue" as const, slots: { pay_full: "no" }, meta },
    };
    f = await callerTurn(debt, f.state, "Honestly I'm struggling this month", keywordIntent("x"), { ...dctx, brain: floor });
    const g = await callerTurn(debt, f.state, "Yes.", keywordIntent("yes"), { ...dctx, brain: floor });
    check(g.outcome !== "PAY-NOW" && g.state.slots.pay_full === "no" && /what amount/i.test(displayText(g.parts)), "drive: after the model's own question, 'yes' is interpreted by the model, not taken as 'pay in full'");
  }

  const st = startCall(debt, dctx).state;
  check(guard("Your balance is 980 dollars.", debt, debtor.customer, st, "how much") !== null, "guard: blocks an invented figure");
  check(guard("Your balance is 1250 dollars.", debt, debtor.customer, st, "how much") === null, "guard: allows a figure from the customer record");
  check(guard("Don't worry, I'm a real person.", debt, debtor.customer, st, "are you real") !== null, "guard: blocks claiming to be human");
  check(guard("Okay, a payment of 300 dollars.", debt, debtor.customer, st, "I could do three hundred") === null, "guard: allows a figure the caller said in words");
  check(guard("Can you read me your card number?", debt, debtor.customer, st, "") !== null, "guard: blocks asking for card numbers");
  check(spoken("**Sure!** Here's what we offer:\n- parking 🚗\n- lifts") === "Sure! Here's what we offer: parking lifts", "spoken: strips markdown, lists and emoji");
  check(JSON.stringify(parseJsonObject('Sure:\n```json\n{"say": "hi {there}", "n": 1}\n```')) === '{"say":"hi {there}","n":1}', "parse: JSON inside prose and code fences");
}

console.log(failures ? `\n${failures} FAILED` : "\nALL PLAYBOOK CONVERSATIONS PASSED");
process.exit(failures ? 1 : 0);
