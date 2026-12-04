import type { ConvMemory } from "@/lib/conversation/empathy";

/* A playbook is everything one bot needs to do one job on the phone, with NO language model:
 *
 *   persona   who it is and how it sounds (name, company, voice, language, speed)
 *   steps     the conversation, as a small state machine of things to say and things to ask
 *   faq       the bot's own knowledge: questions callers ask (many phrasings, any language) -> answers
 *   objections  "too expensive", "I already have one", "I can't pay": what to say, then what to do
 *   facts     values the lines can use: {facts.price}, {facts.office_hours}
 *   messages  the fixed lines for the moments every call has (AI disclosure, opt-out, handoff, ...)
 *
 * Swapping the playbook changes the job: debt recovery, booking appointments, selling a product,
 * surveys, verification. The engine (engine.ts) stays the same, and its safety rules (honest about
 * being an AI, honour "stop calling" at once, hand off on request or distress) cannot be turned off.
 *
 * Lines are plain text written the way they should be SAID. Placeholders: {agent} {company}
 * {customer.first_name} {customer.<any field passed at call start>} {slots.<step id>} {facts.<key>}.
 * Money/dates/digits in placeholders are spoken naturally by the voice layer.
 */

export type SlotType =
  | "yesno" // value: "yes" | "no"
  | "date" // ISO yyyy-mm-dd ("next Friday", "the 14th of March", "tomorrow")
  | "datetime" // weekday/date + time ("Tuesday at 3", "tomorrow morning"); value "yyyy-mm-ddThh:mm" or "yyyy-mm-dd morning"
  | "digits" // exactly `length` digits (or minLength..maxLength) spoken or typed
  | "number" // integer or decimal, words or figures ("two hundred fifty")
  | "money" // amount in the playbook currency ("two fifty", "$300", "300 dollars")
  | "choice" // one of `options` (each with synonyms)
  | "name" // a person's name (free text, cleaned)
  | "free"; // anything non-empty (a reason, a note)

export interface ChoiceOption {
  value: string;
  say?: string; // how to say it back; default = value
  synonyms?: string[]; // other ways callers say it, any language
}

export interface Branch {
  /** Match when the slot value equals one of these ("yes", "no", an option value). */
  in?: string[];
  /** Match when the value equals this (placeholders allowed): {"eq": "{customer.dob}"}. */
  eq?: string;
  /** For number/money: compare against a number or a {placeholder} that resolves to one. */
  gte?: number | string;
  lt?: number | string;
  goto: string;
}

export interface Step {
  id: string;
  /** say: speak `say`, then continue to `next` in the same turn.
   *  ask: speak `ask`, wait for an answer, fill the slot, then branch / next.
   *  handoff: speak `say` and transfer to `to` (a team name the dialer understands).
   *  end: speak `say` and finish the call with `outcome`. */
  type: "say" | "ask" | "handoff" | "end";
  say?: string;
  ask?: string;
  /** Short re-ask used after a no-match or after answering a side question ("And your date of birth?"). */
  reask?: string;
  slot?: SlotType;
  options?: ChoiceOption[];
  length?: number;
  minLength?: number;
  maxLength?: number;
  /** For datetime: allowed slots, e.g. ["Tuesday 10:00", "Wednesday 14:30"]; nearest match is offered. */
  availability?: string[];
  /** Read the value back and ask "is that right?" before moving on (dates, amounts, numbers). */
  confirm?: string; // e.g. "So that's {value}, is that right?"
  branches?: Branch[];
  next?: string;
  /** Attempts before giving up on this step (default 3), then `onFail` (default: handoff). */
  maxAttempts?: number;
  onFail?: string;
  optional?: boolean;
  /** Spoken more slowly and steadily, with no fillers (legal disclosures). */
  compliance?: boolean;
  to?: string; // handoff target
  outcome?: string; // end disposition, e.g. "PTP", "BOOKED", "SALE", "NOT-INTERESTED"
}

export interface FaqEntry {
  id: string;
  /** Several phrasings, in every language callers use (romanized Urdu/Hindi too). More = better. */
  q: string[];
  a: string;
  /** Optional: after answering, jump here instead of returning to the current question. */
  goto?: string;
  /** Only answer once these steps have been answered (e.g. identity confirmed); otherwise say
   *  messages.locked. Keeps account details away from the wrong person. */
  requires?: string[];
}

export interface Objection {
  id: string;
  when: string[];
  say: string;
  /** continue: back to the current question. goto: a step. end: polite close with outcome. */
  then?: "continue" | "end" | { goto: string };
  outcome?: string;
  /** Use at most this many times per call (default 1); after that the close happens. Respect "no". */
  max?: number;
}

export interface Persona {
  agent: string; // the name the bot uses on every call
  company: string;
  role?: string; // "a payment specialist", "the booking assistant"
  /** TTS voice: a stock voice id (af_heart, am_michael, ef_dora, hf_alpha...) or "clone:<id>". */
  voice?: string;
  /** BCP-47 language of the lines and of STT, e.g. "en", "es", "hi". */
  language?: string;
  speed?: number; // 0.85..1.15, default 1
  /** One line about manner, for people reading the playbook (the engine follows the lines as written). */
  style?: string;
}

export interface Messages {
  disclosure: string; // answer to "are you a robot?"  (must say it is an automated assistant)
  optOut: string; // after "stop calling"
  handoff: string; // before connecting a person
  noHandoff?: string; // when no person is available: take a message / callback
  repeatPrefix?: string; // "Sure."
  notHeard: string; // empty audio / nothing usable
  hold: string; // "Of course, take your time."
  callback: string; // when they ask to be called later
  distress: string; // caller in danger or crisis: stop business, point to help
  goodbye: string;
  bridge?: string[]; // after answering a side question, before returning: "Now,", "Coming back to that,"
  locked?: string; // FAQ needs identity first: "I can go through that once I've confirmed who I'm speaking with."
}

/** Built-in phrases, so a playbook in any language never falls back to English mid-call. */
export interface Phrases {
  acks?: string[]; // after a good answer: "Got it." "Thanks."
  notUnderstood?: string[]; // first and second miss
  mistake?: string; // read-back was wrong: "Okay, my mistake."
  cutOff?: string; // the caller interrupted the question and didn't answer it: "Sorry, let me ask that again."
  respectNo?: string; // second time an objection comes up: "No problem at all, I understand."
  youCanSay?: string; // "You can say"  (+ options)
  orWord?: string; // "or"
  offerSlots?: string; // "I have {list}. Which works best?"
  /** Empathy lines per feeling; when the playbook is not English and this is missing, none are used. */
  empathy?: Partial<Record<"grieving" | "worried" | "upset" | "frustrated" | "confused" | "rushed", string[]>>;
}

export interface Playbook {
  id: string; // slug
  name: string;
  version?: number;
  persona: Persona;
  /** Optional fixed opening said before the first step (who, why, permission). */
  opening?: string;
  start: string; // first step id
  steps: Step[];
  faq?: FaqEntry[];
  objections?: Objection[];
  facts?: Record<string, string | number>;
  messages: Messages;
  phrases?: Phrases;
  /** Currency for money slots, default "USD". */
  currency?: string;
  /** Similarity needed for an FAQ/objection match (0..1, default 0.55). Higher = stricter. */
  matchThreshold?: number;
  /** Whether a person can take the call (request_human). Default true. */
  humanAvailable?: boolean;
  /** Optional LLM (any provider, see src/lib/llm). Default: off, the playbook runs on its data alone. */
  llm?: PlaybookLlm;
}

export interface PlaybookLlm {
  /** off: no LLM. fallback: the LLM answers only what the playbook's data can't, then the flow
   *  continues. drive: the LLM leads the conversation from `instructions`, with the steps as the
   *  information to collect; the safety rules, call control and read-backs stay deterministic. */
  mode: "off" | "fallback" | "drive";
  /** Profile name from LLM_PROFILES (default: "default"). */
  profile?: string;
  /** Override the profile's model for this playbook. */
  model?: string;
  /** Your prompt: role, goals, do's and don'ts ("You are a credit recovery agent... Never..."). */
  instructions?: string;
  temperature?: number;
}

export interface Turn {
  role: "agent" | "caller";
  text: string;
  at: string;
  meta?: Record<string, unknown>;
}

export interface SessionState {
  step: string;
  slots: Record<string, string>;
  attempts: Record<string, number>;
  objectionsUsed: Record<string, number>;
  pendingConfirm?: { step: string; value: string };
  lastAsk?: string;
  done: boolean;
  outcome?: string;
  transferTo?: string;
  /** Feelings, acknowledgements used, struggle: the same memory the verification agent uses. */
  mem: ConvMemory;
  turns: number;
  silences: number;
  /** Recent conversation (both sides), for the LLM. Bounded. */
  history?: Array<{ role: "agent" | "caller"; text: string }>;
  /** The model asked its own question last turn (drive mode): it interprets the next yes/no. */
  llmFloor?: boolean;
  /** Answers the caller gave before they were asked (drive mode); used when the flow gets there. */
  prefilled?: Record<string, string>;
  /** The caller cut the agent off on its last turn (barge-in); cleared after the next turn. */
  interrupted?: boolean;
}
