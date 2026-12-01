/* Scripted conversations through the playbook engine (no speech service needed: keyword intents and
 * word matching). Run: node --experimental-strip-types tests/playbook.test.mts */
import { readFileSync } from "node:fs";
import { callerTurn, startCall, type Ctx } from "../src/lib/playbook/engine.ts";
import { keywordIntent } from "../src/lib/intent.ts";
import { displayText } from "../src/lib/conversation/compose.ts";
import { validatePlaybook } from "../src/lib/playbook/validate.ts";
import type { Playbook } from "../src/lib/playbook/types.ts";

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

console.log(failures ? `\n${failures} FAILED` : "\nALL PLAYBOOK CONVERSATIONS PASSED");
process.exit(failures ? 1 : 0);
