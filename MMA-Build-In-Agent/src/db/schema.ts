import {
  boolean,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/* ------------------------------------------------------------------ *
 * MMA-Build-In-Agent (formerly PATCHBAY) — inbound AI verification switchboard
 * ------------------------------------------------------------------ */

export const flows = pgTable("flows", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  lineName: text("line_name").notNull(),
  lineNumber: text("line_number").notNull(),
  openingPrompt: text("opening_prompt").notNull(),
  transferIntro: text("transfer_intro").notNull(),
  hangupPrompt: text("hangup_prompt").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const questions = pgTable("questions", {
  id: serial("id").primaryKey(),
  flowId: integer("flow_id")
    .notNull()
    .references(() => flows.id, { onDelete: "cascade" }),
  sortOrder: integer("sort_order").notNull(),
  label: text("label").notNull(),
  kind: text("kind").notNull(), // confirm | name | dob | last4 | otp | text
  prompt: text("prompt").notNull(),
  retryPrompt: text("retry_prompt").notNull(),
  required: boolean("required").notNull().default(true),
  maxAttempts: integer("max_attempts").notNull().default(2),
});

export const destinations = pgTable("destinations", {
  id: serial("id").primaryKey(),
  code: text("code").notNull(),
  jack: text("jack").notNull(),
  name: text("name").notNull(),
  group: text("group").notNull(),
  extension: text("extension").notNull(),
  priority: integer("priority").notNull().default(100),
  enabled: boolean("enabled").notNull().default(true),
});

export const dispositions = pgTable("dispositions", {
  id: serial("id").primaryKey(),
  code: text("code").notNull(),
  label: text("label").notNull(),
  kind: text("kind").notNull(), // transfer | hangup
  destinationId: integer("destination_id").references(
    () => destinations.id,
    { onDelete: "set null" },
  ),
  note: text("note").notNull(),
});

export const members = pgTable("members", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  memberNo: text("member_no").notNull(),
  dob: text("dob").notNull(),
  last4: text("last4").notNull(),
  phone: text("phone").notNull(),
  product: text("product").notNull(),
  branch: text("branch").notNull(),
  riskFlag: text("risk_flag"),
});

export const calls = pgTable("calls", {
  id: serial("id").primaryKey(),
  flowId: integer("flow_id")
    .notNull()
    .references(() => flows.id, { onDelete: "set null" }),
  callerNumber: text("caller_number").notNull(),
  callerName: text("caller_name"),
  memberId: integer("member_id").references(() => members.id, {
    onDelete: "set null",
  }),
  source: text("source").notNull().default("simulator"),
  state: text("state").notNull().default("ringing"), // ringing|verifying|transferred|disposed
  step: integer("step").notNull().default(0),
  attempts: integer("attempts").notNull().default(0),
  otp: text("otp"),
  verdict: text("verdict").notNull().default("pending"), // pending|verified|unverified
  dispositionCode: text("disposition_code"),
  destinationId: integer("destination_id").references(() => destinations.id, {
    onDelete: "set null",
  }),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  endedAt: timestamp("ended_at"),
  durationMs: integer("duration_ms"),
  meta: jsonb("meta").$type<Record<string, unknown>>(),
});

export const callEvents = pgTable("call_events", {
  id: serial("id").primaryKey(),
  callId: integer("call_id")
    .notNull()
    .references(() => calls.id, { onDelete: "cascade" }),
  at: timestamp("at").defaultNow().notNull(),
  role: text("role").notNull(), // system | agent | customer | transfer
  kind: text("kind").notNull(), // ring | answer | tts | stt | eval | transfer | hangup | note
  text: text("text").notNull(),
  meta: jsonb("meta").$type<Record<string, unknown>>(),
});

/* Console settings that people edit from the UI (key -> value), e.g. the agent's display name. */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/* Playbooks: one bot job each (debt recovery, booking, sales, ...), see src/lib/playbook/types.ts. */
export const playbooks = pgTable("playbooks", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  version: integer("version").notNull().default(1),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const playbookSessions = pgTable("playbook_sessions", {
  id: serial("id").primaryKey(),
  playbookId: text("playbook_id")
    .notNull()
    .references(() => playbooks.id, { onDelete: "cascade" }),
  playbookVersion: integer("playbook_version").notNull(),
  customer: jsonb("customer").$type<Record<string, unknown>>().notNull(),
  state: jsonb("state").$type<Record<string, unknown>>().notNull(),
  transcript: jsonb("transcript").$type<Array<Record<string, unknown>>>().notNull(),
  outcome: text("outcome"),
  transferTo: text("transfer_to"),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  endedAt: timestamp("ended_at"),
  /* Call management (src/lib/calls/lifecycle.ts): connecting -> active <-> on_hold -> transferring | ended */
  status: text("status").notNull().default("active"),
  channel: text("channel").notNull().default("api"), // api | web | phone (media gateway)
  connectionId: text("connection_id"), // the gateway connection carrying the audio, if any
  lastActivityAt: timestamp("last_activity_at").defaultNow().notNull(),
  endedReason: text("ended_reason"),
  events: jsonb("events").$type<Array<Record<string, unknown>>>().notNull().default([]),
});

export type Flow = typeof flows.$inferSelect;
export type Question = typeof questions.$inferSelect;
export type Destination = typeof destinations.$inferSelect;
export type Disposition = typeof dispositions.$inferSelect;
export type Member = typeof members.$inferSelect;
export type Call = typeof calls.$inferSelect;
export type CallEvent = typeof callEvents.$inferSelect;
