import fs from 'fs';
import path from 'path';
import { clearAllRecordings, removeBridgeRecording } from './call-recorder';
import { removeSimulatorRecording } from './simulator-recordings';
import { ConsoleState } from './types';
import { createDefaultState, normalizeState } from './defaults';
import { diffStates } from './settings-builder';
import { DATA_DIR } from './data-paths';
import { GreetingRecord, loadBundledGreetings } from './greetings';
import { composeOpening, greetingLineList } from './opening';
import { reconcileCampaignSlots } from './campaign-assignment';
import { enqueueRdsBridgeCallSync } from './rds-mssql';

interface SqliteStatementLike {
  get: (...params: any[]) => any;
  all: (...params: any[]) => any[];
  run: (...params: any[]) => { lastInsertRowid: number | bigint; changes?: number };
}

interface SqliteDbLike {
  close?: () => void;
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatementLike;
  transaction: <T>(fn: () => T) => () => T;
  // Acquire the SQLite write lock before reading a rotation cursor, so
  // multiple bridge processes cannot choose the same unused entry.
  transactionImmediate: <T>(fn: () => T) => () => T;
}

function openSqliteEngine(dbPath: string): SqliteDbLike {
  const normArgs = (args: any[]) => args.map((v) => (v === undefined ? null : v));

  // 1) Primary engine: better-sqlite3 (fast C++ native binding with prebuilds for Node 20..25)
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const BetterSqlite3 = require('better-sqlite3');
    const raw = new BetterSqlite3(dbPath);
    raw.pragma('journal_mode = WAL');
    raw.pragma('busy_timeout = 5000');
    return {
      close: () => raw.close(),
      exec: (sql: string) => raw.exec(sql),
      prepare: (sql: string) => {
        const stmt = raw.prepare(sql);
        return {
          get: (...p: any[]) => stmt.get(...normArgs(p)),
          all: (...p: any[]) => stmt.all(...normArgs(p)),
          run: (...p: any[]) => stmt.run(...normArgs(p)),
        };
      },
      transaction: <T>(fn: () => T) => raw.transaction(fn),
      transactionImmediate: <T>(fn: () => T) => raw.transaction(fn).immediate,
    };
  } catch {
    // 2) Built-in fallback for Node 22.5+ / 23 / 24 / 25+ when native C++ addon isn't built
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { DatabaseSync } = require('node:sqlite');
    const raw = new DatabaseSync(dbPath);
    raw.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000');
    const transaction = <T>(fn: () => T) => () => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        try {
          raw.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    };
    return {
      close: () => raw.close(),
      exec: (sql: string) => raw.exec(sql),
      prepare: (sql: string) => {
        const stmt = raw.prepare(sql);
        return {
          get: (...p: any[]) => stmt.get(...normArgs(p)),
          all: (...p: any[]) => stmt.all(...normArgs(p)),
          run: (...p: any[]) => stmt.run(...normArgs(p)),
        };
      },
      transaction,
      transactionImmediate: transaction,
    };
  }
}

const DB_PATH = path.join(DATA_DIR, 'console.sqlite');
const JSON_MIRROR_PATH = path.join(DATA_DIR, 'console-state.json');

export interface SimulatorCallLogRecord {
  id: string;
  agentId: string;
  agentName: string;
  campaignId: string | null;
  greetingId?: string | null; // Selected for this session, not proof that audio was heard.
  upstreamMode: 'own' | 'deepgram' | 'sandbox' | 'speech_service'; // 'deepgram' only appears on call logs saved by older versions
  sampleRateIn: number;
  sampleRateOut: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  turns: number;
  avgTtfbMs: number | null;
  disposition: string | null;
  transferredTo: string | null;
  recordingRequested?: boolean;
  recordingStatus?: 'not_requested' | 'pending' | 'available' | 'deleted';
  recordingFile?: string | null;
  recordingMime?: string | null;
  recordingBytes?: number;
  recordingTruncated?: boolean;
  transcript: Array<{ ts: string; role: 'user' | 'assistant' | 'system'; content: string }>;
  functionCalls: Array<{
    ts: string;
    id: string;
    name: string;
    args: Record<string, any>;
    status: 'completed' | 'cancelled' | 'server_side' | 'simulated' | 'failed';
    response?: Record<string, any>;
  }>;
}

export const DEFAULT_BRIDGE_LOG_RETENTION = 5000;
export const MIN_BRIDGE_LOG_RETENTION = 50;
export const MAX_BRIDGE_LOG_RETENTION = 50000;

/**
 * Configurable via BRIDGE_LOG_RETENTION in .env (default 5,000, clamped 50–50,000).
 * Controls how many newest local bridge calls + recordings are retained in SQLite.
 */
export function getBridgeLogRetention(): number {
  const raw = String(process.env.BRIDGE_LOG_RETENTION || '').trim();
  if (!raw) return DEFAULT_BRIDGE_LOG_RETENTION;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_BRIDGE_LOG_RETENTION;
  return Math.max(MIN_BRIDGE_LOG_RETENTION, Math.min(MAX_BRIDGE_LOG_RETENTION, Math.floor(parsed)));
}

/** How many of the newest calls are kept (and their recordings). Reports can only cover this many. */
export const BRIDGE_LOG_RETENTION = getBridgeLogRetention();

export interface BridgeCallLogRecord {
  id: string;
  transport: 'audiosocket' | 'sip_rtp';
  exten: string;
  callerCode: string;
  leadId: string | null;
  phone: string;
  campaignId: string | null;
  viciCampaign: string | null;
  agentId: string;
  agentName: string;
  greetingId?: string | null; // Selected for this session, not proof that audio was heard.
  remoteAgentUser: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  turns: number;
  avgTtfbMs: number | null;
  disposition: string | null;
  transferredTo: string | null;
  dncAdded: boolean;
  recordingFile?: string | null;
  recordingBytes?: number | null;
  transcript: Array<{ ts: string; role: 'user' | 'assistant' | 'system'; content: string }>;
  functionCalls: Array<{
    ts: string;
    id: string;
    name: string;
    args: Record<string, any>;
    status: string;
    response?: Record<string, any>;
  }>;
  viciApiAudit: Array<{
    ts: string;
    api: string;
    fn: string;
    urlOrAction: string;
    ok: boolean;
    responseText: string;
  }>;
}

let db: SqliteDbLike | null = null;

export function closeDb(): void {
  if (db) {
    try { db.close?.(); } catch {}
    db = null;
  }
}


/**
 * The SQL Server mirror was removed. Drop its change-capture triggers and
 * tables from installs that had it, so nothing keeps queueing changes.
 */
function removeRetiredSqlServerMirror(d: SqliteDbLike): void {
  try {
    const triggers = d.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'mirror\\_%' ESCAPE '\\'`).all() as Array<{ name: string }>;
    for (const t of triggers) if (/^mirror_[A-Za-z0-9_]+$/.test(t.name)) d.exec(`DROP TRIGGER IF EXISTS "${t.name}"`);
    d.exec('DROP TABLE IF EXISTS mirror_outbox; DROP TABLE IF EXISTS mirror_settings;');
  } catch (err) {
    console.error('[db] could not remove retired SQL Server mirror objects:', err instanceof Error ? err.message : err);
  }
}

export function getDb(): SqliteDbLike {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = openSqliteEngine(DB_PATH);
  removeRetiredSqlServerMirror(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS console_store (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS state_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      saved_at TEXT NOT NULL,
      summary TEXT NOT NULL,
      snapshot TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS voice_clone_consents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      provider TEXT NOT NULL,
      voice_id TEXT NOT NULL,
      voice_name TEXT NOT NULL,
      speaker_name TEXT NOT NULL,
      consent_statement TEXT NOT NULL,
      recorded_by TEXT NOT NULL,
      sample_sha256 TEXT NOT NULL,
      sample_bytes INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS greeting_library (
      greeting_id TEXT PRIMARY KEY,
      persona TEXT NOT NULL,
      context TEXT NOT NULL,
      greeting_text TEXT NOT NULL,
      tone TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS greeting_rotation_used (
      agent_id TEXT NOT NULL,
      greeting_id TEXT NOT NULL,
      PRIMARY KEY (agent_id, greeting_id)
    );
    CREATE TABLE IF NOT EXISTS greeting_rotation_state (
      agent_id TEXT PRIMARY KEY,
      last_greeting_id TEXT NOT NULL
    );
    -- Lines already spoken from each bot's own greeting list (a shuffle bag:
    -- every line is used once before any repeats).
    CREATE TABLE IF NOT EXISTS greeting_line_used (
      agent_id TEXT NOT NULL,
      line_key TEXT NOT NULL,
      used_at INTEGER NOT NULL,
      PRIMARY KEY (agent_id, line_key)
    );
    CREATE TABLE IF NOT EXISTS simulator_calls (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      campaign_id TEXT,
      greeting_id TEXT,
      upstream_mode TEXT NOT NULL,
      sample_rate_in INTEGER NOT NULL,
      sample_rate_out INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      turns INTEGER NOT NULL,
      avg_ttfb_ms INTEGER,
      disposition TEXT,
      transferred_to TEXT,
      recording_requested INTEGER NOT NULL DEFAULT 0,
      recording_status TEXT NOT NULL DEFAULT 'not_requested',
      recording_file TEXT,
      recording_mime TEXT,
      recording_bytes INTEGER NOT NULL DEFAULT 0,
      recording_truncated INTEGER NOT NULL DEFAULT 0,
      transcript_json TEXT NOT NULL,
      functions_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bridge_calls (
      id TEXT PRIMARY KEY,
      transport TEXT NOT NULL,
      exten TEXT NOT NULL,
      caller_code TEXT NOT NULL,
      lead_id TEXT,
      phone TEXT NOT NULL,
      campaign_id TEXT,
      vici_campaign TEXT,
      agent_id TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      greeting_id TEXT,
      remote_agent_user TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      turns INTEGER NOT NULL,
      avg_ttfb_ms INTEGER,
      disposition TEXT,
      transferred_to TEXT,
      dnc_added INTEGER NOT NULL DEFAULT 0,
      recording_file TEXT,
      recording_bytes INTEGER NOT NULL DEFAULT 0,
      transcript_json TEXT NOT NULL,
      functions_json TEXT NOT NULL,
      vici_api_audit_json TEXT NOT NULL
    );
  `);

  // Add optional browser recording metadata without changing old test logs.
  const simCols = new Set((db.prepare('PRAGMA table_info(simulator_calls)').all() as Array<{ name: string }>).map((c) => c.name));
  for (const [name, definition] of [
    ['recording_requested', 'INTEGER NOT NULL DEFAULT 0'],
    ['recording_status', "TEXT NOT NULL DEFAULT 'not_requested'"],
    ['recording_file', 'TEXT'],
    ['recording_mime', 'TEXT'],
    ['recording_bytes', 'INTEGER NOT NULL DEFAULT 0'],
    ['recording_truncated', 'INTEGER NOT NULL DEFAULT 0'],
    ['greeting_id', 'TEXT'],
  ]) {
    if (!simCols.has(name)) db.exec(`ALTER TABLE simulator_calls ADD COLUMN ${name} ${definition}`);
  }

  // Safe Step 4 schema migration for existing SQLite databases
  const bridgeCols = db.prepare('PRAGMA table_info(bridge_calls)').all() as Array<{ name: string }>;
  const colNames = new Set(bridgeCols.map((c) => c.name));
  if (!colNames.has('recording_file')) {
    db.exec('ALTER TABLE bridge_calls ADD COLUMN recording_file TEXT');
  }
  if (!colNames.has('recording_bytes')) {
    db.exec('ALTER TABLE bridge_calls ADD COLUMN recording_bytes INTEGER NOT NULL DEFAULT 0');
  }
  if (!colNames.has('greeting_id')) {
    db.exec('ALTER TABLE bridge_calls ADD COLUMN greeting_id TEXT');
  }

  // The CSV-derived catalog is an idempotent seed, not console state or a
  // secret. Keep any already-imported database rows/edits on subsequent starts.
  try {
    const rows = loadBundledGreetings();
    const insert = db.prepare(`INSERT OR IGNORE INTO greeting_library
      (greeting_id, persona, context, greeting_text, tone) VALUES (?, ?, ?, ?, ?)`);
    db.transactionImmediate(() => {
      for (const row of rows) insert.run(row.greeting_id, row.persona, row.context, row.greeting_text, row.tone);
    })();
  } catch (err) {
    // A missing/corrupt seed must not prevent calls from using the saved greeting.
    console.error('[greetings] Could not seed the bundled greeting library:', err instanceof Error ? err.message : err);
  }

  return db;
}


export function listGreetingLibrary(): GreetingRecord[] {
  return getDb().prepare(`SELECT greeting_id, persona, context, greeting_text, tone
    FROM greeting_library ORDER BY CAST(greeting_id AS INTEGER), greeting_id`).all() as GreetingRecord[];
}

/**
 * Randomly choose an unused library row under a cross-process SQLite lock.
 * When the saved opening is available, prefer a row that produces different
 * wording from the previous draw. IDs still complete their entire cycle; if
 * every remaining row produces the same wording, an occasional repeat is
 * unavoidable without discarding rows or changing the operator's script.
 */
export function selectGreetingForAgent(agentId: string, savedOpening = ''): GreetingRecord | null {
  if (!agentId) return null;
  const conn = getDb();
  return conn.transactionImmediate(() => {
    const findUnused = conn.prepare(`SELECT g.greeting_id, g.persona, g.context, g.greeting_text, g.tone
      FROM greeting_library g WHERE NOT EXISTS (
        SELECT 1 FROM greeting_rotation_used u WHERE u.agent_id = ? AND u.greeting_id = g.greeting_id
      ) ORDER BY RANDOM()`);
    const last = conn.prepare(`SELECT g.greeting_id, g.greeting_text FROM greeting_rotation_state s
      LEFT JOIN greeting_library g ON g.greeting_id = s.last_greeting_id WHERE s.agent_id = ?`).get(agentId) as
      | { greeting_id: string | null; greeting_text: string | null }
      | undefined;
    let candidates = findUnused.all(agentId) as GreetingRecord[];
    if (!candidates.length) {
      const total = conn.prepare('SELECT COUNT(*) AS count FROM greeting_library').get() as { count: number };
      if (!Number(total.count)) return null;
      conn.prepare('DELETE FROM greeting_rotation_used WHERE agent_id = ?').run(agentId);
      candidates = findUnused.all(agentId) as GreetingRecord[];
      if (candidates.length > 1 && last?.greeting_id) {
        candidates = candidates.filter((row) => row.greeting_id !== last.greeting_id);
      }
    }
    const prior = savedOpening && last?.greeting_text
      ? composeOpening(savedOpening, last.greeting_text, false, '') : '';
    const row = (prior && candidates.find((candidate) =>
      composeOpening(savedOpening, candidate.greeting_text, false, '') !== prior)) || candidates[0];
    if (!row) return null;
    conn.prepare('INSERT INTO greeting_rotation_used (agent_id, greeting_id) VALUES (?, ?)').run(agentId, row.greeting_id);
    conn.prepare(`INSERT INTO greeting_rotation_state (agent_id, last_greeting_id) VALUES (?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET last_greeting_id = excluded.last_greeting_id`).run(agentId, row.greeting_id);
    return row;
  })();
}

function lineKey(line: string): string {
  let h = 2166136261;
  for (let i = 0; i < line.length; i++) { h ^= line.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36) + ':' + line.length;
}

/**
 * Pick the opening greeting for one call from the bot's own greeting list:
 * random, every line used once before any repeats, never the same line twice
 * in a row. Returns null when the bot has no usable lines.
 */
export function selectGreetingLine(agentId: string, linesText: string, maxWords: number): string | null {
  const lines = greetingLineList(linesText, maxWords);
  if (!agentId || !lines.length) return null;
  const conn = getDb();
  return conn.transactionImmediate(() => {
    const used = new Set((conn.prepare('SELECT line_key FROM greeting_line_used WHERE agent_id = ?').all(agentId) as Array<{ line_key: string }>).map((r) => r.line_key));
    const last = conn.prepare('SELECT line_key FROM greeting_line_used WHERE agent_id = ? ORDER BY used_at DESC LIMIT 1').get(agentId) as { line_key: string } | undefined;
    let fresh = lines.filter((line) => !used.has(lineKey(line)));
    if (!fresh.length) {
      conn.prepare('DELETE FROM greeting_line_used WHERE agent_id = ?').run(agentId);
      fresh = lines.length > 1 && last ? lines.filter((line) => lineKey(line) !== last.line_key) : lines;
    }
    const line = fresh[Math.floor(Math.random() * fresh.length)];
    // Strictly increasing timestamp: two picks in the same millisecond must not tie,
    // or "the last line used" becomes ambiguous and a line could repeat.
    const prev = conn.prepare('SELECT MAX(used_at) AS m FROM greeting_line_used WHERE agent_id = ?').get(agentId) as { m: number | null } | undefined;
    const usedAt = Math.max(Date.now(), Number(prev?.m || 0) + 1);
    conn.prepare(`INSERT INTO greeting_line_used (agent_id, line_key, used_at) VALUES (?, ?, ?)
      ON CONFLICT(agent_id, line_key) DO UPDATE SET used_at = excluded.used_at`).run(agentId, lineKey(line), usedAt);
    return line;
  })();
}

/**
 * The greeting for the next call. With greeting lines on the bot, one short
 * line from that list (spoken alone). With an empty list, the shared library
 * row that varies the saved opening, as before. Never throws.
 */
export function chooseOpeningLine(agent: { id: string; randomGreetingEnabled?: boolean; greeting?: string; flow?: { greetingLines?: string; greetingMaxWords?: number } }): { line: string; row: GreetingRecord | null } | null {
  if (agent.randomGreetingEnabled === false) return null;
  try {
    const own = selectGreetingLine(agent.id, String(agent.flow?.greetingLines || ''), Number(agent.flow?.greetingMaxWords) || 20);
    if (own) return { line: own, row: null };
    const row = selectGreetingForAgent(agent.id, String(agent.greeting || ''));
    return row ? { line: '', row } : null;
  } catch (err) {
    console.error('[greetings] Could not pick a greeting; using the saved opening:', err instanceof Error ? err.message : err);
    return null;
  }
}

function writeJsonMirror(state: ConsoleState): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpPath = `${JSON_MIRROR_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, JSON_MIRROR_PATH);
}

export function getConsoleState(): ConsoleState {
  const conn = getDb();
  const row = conn.prepare('SELECT value FROM console_store WHERE key = ?').get('active_state') as
    | { value: string }
    | undefined;

  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value);
      const normalized = normalizeState(parsed);
      const beforeComparable = JSON.stringify({ ...parsed, updatedAt: '' });
      const afterComparable = JSON.stringify({ ...normalized, updatedAt: '' });
      if (beforeComparable !== afterComparable) {
        const json = JSON.stringify(normalized, null, 2);
        conn
          .prepare('INSERT OR REPLACE INTO console_store (key, value, updated_at) VALUES (?, ?, ?)')
          .run('active_state', json, normalized.updatedAt);
        try {
          fs.writeFileSync(JSON_MIRROR_PATH, json, 'utf8');
        } catch {
          // Ignore mirror write error
        }
      }
      return normalized;
    } catch {
      // Fallback below
    }
  }

  if (fs.existsSync(JSON_MIRROR_PATH)) {
    try {
      const mirrored = normalizeState(JSON.parse(fs.readFileSync(JSON_MIRROR_PATH, 'utf8')));
      saveConsoleState(mirrored, 'Restored from JSON mirror');
      return mirrored;
    } catch {
      // Fallback to default
    }
  }

  const initial = createDefaultState();
  saveConsoleState(initial, 'Initial default state created');
  return initial;
}

export function saveConsoleState(
  rawState: unknown,
  explicitSummary?: string
): { state: ConsoleState; changes: string[]; revisionId: number } {
  const conn = getDb();
  const nextState = normalizeState(rawState);
  nextState.updatedAt = new Date().toISOString();
  let serialized = '';
  let changes: string[] = [];
  let summary = explicitSummary || '';

  const tx = conn.transactionImmediate(() => {
    // Read the previous revision under the same write lock as the update so
    // concurrent console processes cannot lose a revision or diff stale state.
    const prevRow = conn.prepare('SELECT value FROM console_store WHERE key = ?').get('active_state') as { value: string } | undefined;
    const prevState = prevRow?.value ? normalizeState(JSON.parse(prevRow.value)) : null;
    // Retired campaign extensions are never re-issued (stable telephone routing).
    reconcileCampaignSlots(prevState, nextState);
    serialized = JSON.stringify(nextState);
    changes = prevState ? diffStates(prevState, nextState) : ['Initial console configuration created'];
    summary = explicitSummary || (changes.length ? changes.join('; ') : 'Saved with verification check');
    conn
      .prepare(
        `INSERT INTO console_store (key, value, updated_at)
         VALUES ('active_state', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(serialized, nextState.updatedAt);

    const info = conn
      .prepare('INSERT INTO state_revisions (saved_at, summary, snapshot) VALUES (?, ?, ?)')
      .run(nextState.updatedAt, summary, serialized);

    conn.prepare(`
      DELETE FROM state_revisions
      WHERE id NOT IN (SELECT id FROM state_revisions ORDER BY id DESC LIMIT 50)
    `).run();

    return Number(info.lastInsertRowid);
  });

  const revisionId = tx();
  try { writeJsonMirror(nextState); } catch (err) {
    console.error('[state] SQLite save succeeded but JSON mirror write failed:', err instanceof Error ? err.message : err);
  }

  return { state: nextState, changes, revisionId };
}

/** Recent saved snapshots (newest first), for "what did my last save change?". */
export function recentRevisionSnapshots(limit = 50): Array<{ id: number; saved_at: string; state: any }> {
  const conn = getDb();
  const rows = conn
    .prepare('SELECT id, saved_at, snapshot FROM state_revisions ORDER BY id DESC LIMIT ?')
    .all(limit) as Array<{ id: number; saved_at: string; snapshot: string }>;
  const out: Array<{ id: number; saved_at: string; state: any }> = [];
  for (const row of rows) {
    try { out.push({ id: row.id, saved_at: row.saved_at, state: JSON.parse(row.snapshot) }); } catch { /* skip unreadable */ }
  }
  return out;
}

export interface VoiceCloneConsent {
  id: number; created_at: string; provider: string; voice_id: string; voice_name: string;
  speaker_name: string; consent_statement: string; recorded_by: string; sample_sha256: string; sample_bytes: number;
}

/** Consent record kept for every cloned voice (who, whose voice, how permission was given, which sample). */
export function recordVoiceCloneConsent(entry: Omit<VoiceCloneConsent, 'id' | 'created_at'>): number {
  const info = getDb()
    .prepare(`INSERT INTO voice_clone_consents (created_at, provider, voice_id, voice_name, speaker_name, consent_statement, recorded_by, sample_sha256, sample_bytes)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(new Date().toISOString(), entry.provider, entry.voice_id, entry.voice_name, entry.speaker_name, entry.consent_statement, entry.recorded_by, entry.sample_sha256, entry.sample_bytes);
  return Number(info.lastInsertRowid);
}

export function listVoiceCloneConsents(limit = 200): VoiceCloneConsent[] {
  return getDb().prepare('SELECT * FROM voice_clone_consents ORDER BY id DESC LIMIT ?').all(limit) as unknown as VoiceCloneConsent[];
}

export function listRevisions(limit = 15): Array<{ id: number; saved_at: string; summary: string }> {
  const conn = getDb();
  return conn
    .prepare('SELECT id, saved_at, summary FROM state_revisions ORDER BY id DESC LIMIT ?')
    .all(limit) as Array<{ id: number; saved_at: string; summary: string }>;
}

export function saveSimulatorCallLog(record: SimulatorCallLogRecord): void {
  const conn = getDb();
  // The recording belongs to its history row. Prune files before deleting rows
  // so a failed unlink cannot silently leave untracked private audio behind.
  conn.transaction(() => {
    const previous = conn.prepare('SELECT recording_file FROM simulator_calls WHERE id = ?').get(record.id) as any;
    if (previous?.recording_file && previous.recording_file !== record.recordingFile) {
      removeSimulatorRecording(previous.recording_file);
    }
    conn.prepare(
      `INSERT OR REPLACE INTO simulator_calls (
        id, agent_id, agent_name, campaign_id, greeting_id, upstream_mode,
        sample_rate_in, sample_rate_out, started_at, ended_at,
        duration_ms, turns, avg_ttfb_ms, disposition, transferred_to,
        recording_requested, recording_status, recording_file, recording_mime,
        recording_bytes, recording_truncated, transcript_json, functions_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.agentId, record.agentName, record.campaignId, record.greetingId || null, record.upstreamMode,
      record.sampleRateIn, record.sampleRateOut, record.startedAt, record.endedAt,
      record.durationMs, record.turns, record.avgTtfbMs, record.disposition, record.transferredTo,
      record.recordingRequested ? 1 : 0,
      record.recordingStatus || (record.recordingRequested ? 'pending' : 'not_requested'),
      record.recordingFile || null, record.recordingMime || null, record.recordingBytes || 0,
      record.recordingTruncated ? 1 : 0,
      JSON.stringify(record.transcript), JSON.stringify(record.functionCalls)
    );
    const stale = conn.prepare('SELECT recording_file FROM simulator_calls ORDER BY started_at DESC, rowid DESC LIMIT -1 OFFSET 100').all() as any[];
    for (const row of stale) removeSimulatorRecording(row.recording_file);
    conn.prepare(`
      DELETE FROM simulator_calls
      WHERE id NOT IN (SELECT id FROM simulator_calls ORDER BY started_at DESC, rowid DESC LIMIT 100)
    `).run();
  })();
}

function simulatorLogFromRow(r: any): SimulatorCallLogRecord {
  return {
    id: r.id,
    agentId: r.agent_id,
    agentName: r.agent_name,
    campaignId: r.campaign_id,
    greetingId: r.greeting_id || null,
    upstreamMode: r.upstream_mode,
    sampleRateIn: r.sample_rate_in,
    sampleRateOut: r.sample_rate_out,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    durationMs: r.duration_ms,
    turns: r.turns,
    avgTtfbMs: r.avg_ttfb_ms,
    disposition: r.disposition,
    transferredTo: r.transferred_to,
    recordingRequested: Boolean(r.recording_requested),
    recordingStatus: r.recording_status || 'not_requested',
    recordingFile: r.recording_file || null,
    recordingMime: r.recording_mime || null,
    recordingBytes: Number(r.recording_bytes || 0),
    recordingTruncated: Boolean(r.recording_truncated),
    transcript: JSON.parse(r.transcript_json || '[]'),
    functionCalls: JSON.parse(r.functions_json || '[]'),
  };
}

export function listSimulatorCallLogs(agentId?: string, limit = 20): SimulatorCallLogRecord[] {
  const conn = getDb();
  const rows = (
    agentId
      ? conn.prepare('SELECT * FROM simulator_calls WHERE agent_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?').all(agentId, limit)
      : conn.prepare('SELECT * FROM simulator_calls ORDER BY started_at DESC, rowid DESC LIMIT ?').all(limit)
  ) as any[];
  return rows.map(simulatorLogFromRow);
}

export function getSimulatorCallLog(id: string): SimulatorCallLogRecord | null {
  const row = getDb().prepare('SELECT * FROM simulator_calls WHERE id = ?').get(id);
  return row ? simulatorLogFromRow(row) : null;
}

export function attachSimulatorRecording(id: string, file: string, mime: string, bytes: number, truncated: boolean): boolean {
  const result = getDb().prepare(`UPDATE simulator_calls
    SET recording_status = 'available', recording_file = ?, recording_mime = ?, recording_bytes = ?, recording_truncated = ?
    WHERE id = ? AND recording_requested = 1 AND recording_status = 'pending' AND recording_file IS NULL`)
    .run(file, mime, bytes, truncated ? 1 : 0, id);
  return Number(result.changes || 0) === 1;
}

export function deleteSimulatorRecording(id: string): boolean {
  const conn = getDb();
  return conn.transaction(() => {
    const row = conn.prepare('SELECT recording_file, recording_status FROM simulator_calls WHERE id = ?').get(id) as any;
    if (!row) return false;
    removeSimulatorRecording(row.recording_file);
    conn.prepare(`UPDATE simulator_calls SET recording_status = 'deleted', recording_file = NULL,
      recording_mime = NULL, recording_bytes = 0, recording_truncated = 0 WHERE id = ?`).run(id);
    return true;
  })();
}

export function clearSimulatorCallLogs(agentId?: string): void {
  const conn = getDb();
  conn.transaction(() => {
    const rows = (agentId
      ? conn.prepare('SELECT recording_file FROM simulator_calls WHERE agent_id = ?').all(agentId)
      : conn.prepare('SELECT recording_file FROM simulator_calls').all()) as any[];
    for (const row of rows) removeSimulatorRecording(row.recording_file);
    if (agentId) conn.prepare('DELETE FROM simulator_calls WHERE agent_id = ?').run(agentId);
    else conn.prepare('DELETE FROM simulator_calls').run();
  })();
}

export function saveBridgeCallLog(record: BridgeCallLogRecord): void {
  const conn = getDb();
  conn.transactionImmediate(() => {
  conn
    .prepare(
      `INSERT OR REPLACE INTO bridge_calls (
        id, transport, exten, caller_code, lead_id, phone,
        campaign_id, vici_campaign, agent_id, agent_name, greeting_id, remote_agent_user,
        started_at, ended_at, duration_ms, turns, avg_ttfb_ms,
        disposition, transferred_to, dnc_added,
        recording_file, recording_bytes,
        transcript_json, functions_json, vici_api_audit_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      record.id,
      record.transport,
      record.exten,
      record.callerCode,
      record.leadId,
      record.phone,
      record.campaignId,
      record.viciCampaign,
      record.agentId,
      record.agentName,
      record.greetingId || null,
      record.remoteAgentUser,
      record.startedAt,
      record.endedAt,
      record.durationMs,
      record.turns,
      record.avgTtfbMs,
      record.disposition,
      record.transferredTo,
      record.dncAdded ? 1 : 0,
      record.recordingFile || null,
      record.recordingBytes || 0,
      JSON.stringify(record.transcript),
      JSON.stringify(record.functionCalls),
      JSON.stringify(record.viciApiAudit)
    );

  const retention = getBridgeLogRetention();
  const stale = conn.prepare(`SELECT recording_file FROM bridge_calls WHERE id NOT IN (SELECT id FROM bridge_calls ORDER BY started_at DESC LIMIT ?)`).all(retention) as Array<{ recording_file: string | null }>;
  for (const row of stale) removeBridgeRecording(row.recording_file);
  conn.prepare(`
    DELETE FROM bridge_calls
    WHERE id NOT IN (SELECT id FROM bridge_calls ORDER BY started_at DESC LIMIT ?)
  `).run(retention);
  })();
  enqueueRdsBridgeCallSync(record);
}

export function listBridgeCallLogs(limit = 25): BridgeCallLogRecord[] {
  const conn = getDb();
  const rows = conn
    .prepare('SELECT * FROM bridge_calls ORDER BY started_at DESC LIMIT ?')
    .all(limit) as any[];

  return rows.map((r) => ({
    id: r.id,
    transport: r.transport,
    exten: r.exten,
    callerCode: r.caller_code,
    leadId: r.lead_id,
    phone: r.phone,
    campaignId: r.campaign_id,
    viciCampaign: r.vici_campaign,
    agentId: r.agent_id,
    agentName: r.agent_name,
    greetingId: r.greeting_id || null,
    remoteAgentUser: r.remote_agent_user,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    durationMs: r.duration_ms,
    turns: r.turns,
    avgTtfbMs: r.avg_ttfb_ms,
    disposition: r.disposition,
    transferredTo: r.transferred_to,
    dncAdded: Boolean(r.dnc_added),
    recordingFile: r.recording_file || null,
    recordingBytes: Number(r.recording_bytes || 0),
    transcript: JSON.parse(r.transcript_json || '[]'),
    functionCalls: JSON.parse(r.functions_json || '[]'),
    viciApiAudit: JSON.parse(r.vici_api_audit_json || '[]'),
  }));
}

export function clearBridgeCallLogs(): void {
  const conn = getDb();
  conn.transactionImmediate(() => {
    clearAllRecordings();
    conn.prepare('DELETE FROM bridge_calls').run();
  })();
}

export function getBridgeAnalyticsSummary() {
  const retention = getBridgeLogRetention();
  const logs = listBridgeCallLogs(retention);
  const simLogs = listSimulatorCallLogs(undefined, 100);

  const totalCalls = logs.length;
  const xferCount = logs.filter((l) => Boolean(l.transferredTo)).length;
  const dncCount = logs.filter((l) => l.dncAdded || l.disposition === 'DNC' || l.disposition === 'DNCL').length;
  const recordedCount = logs.filter((l) => Boolean(l.recordingFile)).length;

  const ttfbList = logs
    .map((l) => l.avgTtfbMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);

  const avgTtfbMs = ttfbList.length
    ? Math.round(ttfbList.reduce((a, b) => a + b, 0) / ttfbList.length)
    : null;
  const p95TtfbMs = ttfbList.length
    ? ttfbList[Math.min(ttfbList.length - 1, Math.floor(ttfbList.length * 0.95))]
    : null;

  const avgDurationSec = totalCalls
    ? Number((logs.reduce((s, l) => s + (l.durationMs || 0), 0) / totalCalls / 1000).toFixed(1))
    : 0;

  const dispositions: Record<string, number> = {};
  const byTransport: Record<string, number> = { sip_rtp: 0, audiosocket: 0 };
  const byCampaign: Record<
    string,
    { campaign: string; total: number; transfers: number; dncs: number; avgDurationSec: number }
  > = {};

  for (const l of logs) {
    const d = l.disposition || 'UNSET';
    dispositions[d] = (dispositions[d] || 0) + 1;
    byTransport[l.transport] = (byTransport[l.transport] || 0) + 1;

    const cKey = l.viciCampaign || 'UNASSIGNED';
    if (!byCampaign[cKey]) {
      byCampaign[cKey] = { campaign: cKey, total: 0, transfers: 0, dncs: 0, avgDurationSec: 0 };
    }
    byCampaign[cKey].total += 1;
    if (l.transferredTo) byCampaign[cKey].transfers += 1;
    if (l.dncAdded || l.disposition === 'DNC') byCampaign[cKey].dncs += 1;
    byCampaign[cKey].avgDurationSec += (l.durationMs || 0) / 1000;
  }

  for (const c of Object.values(byCampaign)) {
    c.avgDurationSec = c.total ? Number((c.avgDurationSec / c.total).toFixed(1)) : 0;
  }

  return {
    // Counts and rates cover retained logs only, not lifetime call volume.
    retentionLimits: { bridgeCalls: retention, simulatorCalls: 100 },
    totalBridgeCalls: totalCalls,
    totalSimulatorCalls: simLogs.length,
    transfersCount: xferCount,
    transferRatePct: totalCalls ? Number(((xferCount / totalCalls) * 100).toFixed(1)) : 0,
    dncCount,
    dncRatePct: totalCalls ? Number(((dncCount / totalCalls) * 100).toFixed(1)) : 0,
    recordedCount,
    avgTtfbMs,
    p95TtfbMs,
    avgDurationSec,
    dispositions,
    byTransport,
    campaigns: Object.values(byCampaign),
  };
}

function csvCell(val: unknown): string {
  let s = val === null || val === undefined ? '' : String(val);
  if (/^[\s]*[=+@-]/.test(s) || /^[\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportBridgeLogsCsv(limit = getBridgeLogRetention()): string {
  const logs = listBridgeCallLogs(limit);
  const headers = [
    'call_id',
    'started_at',
    'ended_at',
    'duration_sec',
    'transport',
    'vici_campaign',
    'exten',
    'caller_code',
    'lead_id',
    'phone',
    'agent_name',
    'greeting_id',
    'remote_agent_user',
    'turns',
    'avg_ttfb_ms',
    'disposition',
    'transferred_to',
    'dnc_added',
    'recording_file',
    'vici_api_calls',
    'transcript_summary',
  ];

  const rows = [headers.join(',')];
  for (const l of logs) {
    const transcriptSummary = (l.transcript || [])
      .filter((t) => t.role !== 'system')
      .map((t) => `${t.role}: ${t.content}`)
      .join(' | ');
    const apiSummary = (l.viciApiAudit || []).map((a) => `${a.fn}:${a.ok ? 'OK' : 'ERR'}`).join(';');
    rows.push(
      [
        l.id,
        l.startedAt,
        l.endedAt,
        ((l.durationMs || 0) / 1000).toFixed(1),
        l.transport,
        l.viciCampaign || '',
        l.exten,
        l.callerCode,
        l.leadId || '',
        l.phone,
        l.agentName,
        l.greetingId || '',
        l.remoteAgentUser,
        l.turns,
        l.avgTtfbMs ?? '',
        l.disposition || '',
        l.transferredTo || '',
        l.dncAdded ? 'YES' : 'NO',
        l.recordingFile || '',
        apiSummary,
        transcriptSummary,
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return rows.join('\r\n') + '\r\n';
}
