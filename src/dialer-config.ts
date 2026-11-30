import fs from 'fs';
import path from 'path';
import { campaignExtension } from './campaign-assignment';
import { buildCarrierSheet } from './carrier-sync';
import { DATA_DIR } from './data-paths';
import type { BridgeCallLogRecord } from './db';
import { mapLimit, parseRows } from './dialer-reports';
import { parseAgentStatusCsv } from './vici-client';
import type { ConsoleState } from './types';

/**
 * Read-only "everything about the dialer and the call route" report for GET /api/vici/dialer-config.
 * Every section says where its data came from. A section the dialer cannot answer carries ok:false and the
 * real reason: nothing is guessed or filled in. VICIdial's HTTP API has no function that lists the status
 * catalogue, carriers or full in-group settings, so those come from the optional dialer-export snapshot.
 */
export interface Section<T = unknown> {
  ok: boolean;
  source: string;
  data?: T;
  error?: string;
  note?: string;
}

export interface DialerConfigDeps {
  query: (fn: string, params?: Record<string, string>) => Promise<{ ok: boolean; status: number; text: string }>;
  ami: { runCommand: (command: string, timeoutMs?: number) => Promise<{ ok: boolean; output: string; message: string }> };
  logs: BridgeCallLogRecord[];
  /** false = do not contact the dialer at all (console-side sections only). */
  live: boolean;
  snapshotFile?: string;
  now?: () => Date;
}

export const SNAPSHOT_FILE = path.join(DATA_DIR, 'dialer-snapshot.json');
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

const SECRET_KEY = /pass|secret|pwd|api[_-]?key|token/i;
const SECRET_IN_TEXT = /\b(secret|md5secret|password|pass|auth_token)\s*=\s*[^\s,;]+/gi;

/** Removes anything credential-like from strings and secret-named keys before data leaves the server. */
export function redact<T>(value: T): T {
  if (typeof value === 'string') return value.replace(SECRET_IN_TEXT, '$1=***') as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redact(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = SECRET_KEY.test(k) && v ? '***' : redact(v);
    return out as T;
  }
  return value;
}

const last4 = (phone: string): string => {
  const d = String(phone || '').replace(/\D/g, '');
  return d ? `***${d.slice(-4)}` : '';
};

const clip = (text: string, max = 4000): string => (text.length > max ? `${text.slice(0, max)}…[cut]` : text);

const fail = (source: string, error: string, note?: string): Section<never> => ({ ok: false, source, error: error.slice(0, 400), ...(note ? { note } : {}) });

export function summarizeRouting(state: ConsoleState, logs: BridgeCallLogRecord[]) {
  const v = state.vici;
  const transferred = logs.filter((c) => c.transferredTo);
  const byTarget: Record<string, number> = {};
  const byRemoteAgent: Record<string, number> = {};
  for (const c of transferred) {
    byTarget[c.transferredTo as string] = (byTarget[c.transferredTo as string] || 0) + 1;
    if (c.remoteAgentUser) byRemoteAgent[c.remoteAgentUser] = (byRemoteAgent[c.remoteAgentUser] || 0) + 1;
  }
  const failures: Record<string, { count: number; lastAt: string }> = {};
  for (const c of logs) {
    for (const t of c.transcript || []) {
      if (t.role !== 'system') continue;
      const m = /^Transfer failed \((.*?)\)(?:;|\.|$)/.exec(t.content);
      if (!m) continue;
      const key = m[1].replace(/\d+\.\d+\.\d+\.\d+/g, 'x.x.x.x').slice(0, 160);
      const cur = failures[key] || { count: 0, lastAt: '' };
      cur.count += 1;
      if (c.startedAt > cur.lastAt) cur.lastAt = c.startedAt;
      failures[key] = cur;
    }
  }
  const first = state.campaigns[0];
  return {
    expectedPath: [
      { hop: 1, where: 'customer -> dialer', detail: `VICIdial ${v.viciBaseUrl}` },
      { hop: 2, where: 'dialer -> remote agents', detail: `base remote agent user ${v.remoteAgentUser}; in-group ${v.inIngroup || '(none set)'}` },
      { hop: 3, where: 'dialer carrier AIBRIDGE -> console SIP bridge', detail: `${v.bridgeHost}:${v.sipPort} (UDP), AI extension prefix ${v.aiExten}, sample extension ${first ? campaignExtension(v.aiExten, first, 0) : `${v.aiExten}1`}` },
      { hop: 4, where: 'bot conversation', detail: 'speech-to-text -> language model -> text-to-speech on the console' },
      { hop: 5, where: 'bot qualifies -> console asks dialer to transfer', detail: `Agent API ${v.agentApiPath} ra_call_control (stage EXTENSIONTRANSFER for extension targets, INGROUPTRANSFER for in-group targets)`, fallbacks: [`AMI Redirect ${v.amiHost}:${v.amiPort}`, v.sipReferFallback ? 'SIP REFER' : 'SIP REFER (off)'] },
      { hop: 6, where: 'dialer -> closers', detail: 'the dialer dials the closer server from the transfer extension dialplan (read it under carrier.liveFromDialer)' },
    ],
    transferTargets: state.campaigns.map((c) => ({ campaignId: c.id, viciCampaign: c.viciCampaign, type: c.xferType, target: c.xferTarget })),
    observed: {
      callsInLog: logs.length,
      transferred: transferred.length,
      transferredByTarget: byTarget,
      transferredByRemoteAgent: byRemoteAgent,
      failureReasons: Object.entries(failures).map(([reason, f]) => ({ reason, ...f })).sort((a, b) => b.count - a.count).slice(0, 10),
      recentTransfers: transferred.slice(0, 10).map((c) => ({ at: c.startedAt, phone: last4(c.phone), target: c.transferredTo, remoteAgentUser: c.remoteAgentUser, durationSec: Math.round((c.durationMs || 0) / 1000) })),
      note: 'Counted from this console\'s retained call log only. A recorded transfer means the dialer accepted the request; it does not prove a closer answered.',
    },
  };
}

function consoleSection(state: ConsoleState) {
  const v = state.vici;
  return {
    vici: {
      baseUrl: v.viciBaseUrl, nonAgentApiPath: v.nonAgentApiPath, agentApiPath: v.agentApiPath, apiUser: v.apiUser, sourceTag: v.source,
      transport: v.transport, sipConnectionMode: v.sipConnectionMode, sipRegistrarHost: v.sipRegistrarHost, sipRegistrarPort: v.sipRegistrarPort,
      sipUsername: v.sipUsername, bridgeHost: v.bridgeHost, bridgePort: v.bridgePort, sipPort: v.sipPort, aiExten: v.aiExten,
      remoteAgentUser: v.remoteAgentUser, inIngroup: v.inIngroup, amiHost: v.amiHost, amiPort: v.amiPort, amiUser: v.amiUser, sipReferFallback: v.sipReferFallback,
    },
    campaigns: state.campaigns.map((c) => ({
      id: c.id, name: c.name, viciCampaign: c.viciCampaign, lists: c.lists, hours: `${c.start}-${c.end} ${c.tz}`, maxCalls: c.maxCalls,
      maxCallsEnabled: c.maxCallsEnabled !== false, maxCallSec: c.maxCallSec, xferType: c.xferType, xferTarget: c.xferTarget, fallbackDisposition: c.fallback,
      dnc: c.dnc, allowedDispositions: c.dispos, agentId: c.agentId, agentIds: c.agentIds, slot: c.slot, aiExtension: campaignExtension(v.aiExten, c, 0),
    })),
  };
}

function statusesFromLogs(logs: BridgeCallLogRecord[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of logs) out[c.disposition || 'UNSET'] = (out[c.disposition || 'UNSET'] || 0) + 1;
  return out;
}

export function readSnapshot(file: string, nowMs: number): Section {
  const source = 'dialer-export snapshot (ops/dialer-export.pl run on the dialer, file copied here)';
  try {
    if (!fs.existsSync(file)) return fail(source, `No snapshot file at ${file}.`, 'Run ops/dialer-export.pl on the dialer and copy its output here to include statuses, full campaign and in-group settings, carriers and remote agents.');
    const st = fs.statSync(file);
    if (st.size > MAX_SNAPSHOT_BYTES) return fail(source, `Snapshot file is larger than ${MAX_SNAPSHOT_BYTES} bytes.`);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.tables !== 'object') return fail(source, 'Snapshot file is not in the expected format (needs a "tables" object).');
    const generatedAt = String(parsed.generatedAt || '');
    const ageMs = generatedAt ? nowMs - Date.parse(generatedAt) : NaN;
    return {
      ok: true,
      source,
      data: {
        generatedAt,
        ageMinutes: Number.isFinite(ageMs) ? Math.round(ageMs / 60000) : null,
        dialerHost: String(parsed.host || ''),
        rowCounts: Object.fromEntries(Object.entries(parsed.tables as Record<string, unknown[]>).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])),
        errors: parsed.errors || {},
        tables: redact(parsed.tables),
      },
    };
  } catch (err: any) {
    return fail(source, `Could not read the snapshot: ${String(err?.message || err)}`);
  }
}

export async function buildDialerConfig(state: ConsoleState, deps: DialerConfigDeps) {
  const now = (deps.now || (() => new Date()))();
  const v = state.vici;
  const liveOff = <T>(source: string): Section<T> => fail(source, 'Skipped: this request was made with live=0, so the dialer was not contacted.') as Section<T>;
  const viciCampaigns = Array.from(new Set(state.campaigns.map((c) => c.viciCampaign).filter(Boolean)));
  const inGroups = Array.from(new Set([v.inIngroup, ...state.campaigns.filter((c) => c.xferType === 'ingroup').map((c) => c.xferTarget)].map((s) => String(s || '').trim()).filter((s) => /^[A-Za-z0-9_]{1,20}$/.test(s))));

  const rowsSection = async (fn: string, params: Record<string, string>, source: string): Promise<Section> => {
    if (!deps.live) return liveOff(source);
    const r = await deps.query(fn, params);
    if (!r.ok) return fail(source, r.text || `HTTP ${r.status}`);
    return { ok: true, source, data: { rows: parseRows(r.text).slice(0, 200), raw: clip(redact(r.text)) } };
  };

  const dialerSection = async () => {
    const version = deps.live ? await deps.query('version') : null;
    const campaigns = await rowsSection('campaigns_list', {}, 'dialer HTTP API: campaigns_list');
    const loggedIn = await rowsSection('logged_in_agents', { stage: 'csv', header: 'YES' }, 'dialer HTTP API: logged_in_agents');
    const inGroupRows: Section[] = [];
    for (const id of inGroups) inGroupRows.push({ ...(await rowsSection('in_group_status', { in_groups: id, header: 'YES' }, `dialer HTTP API: in_group_status (${id})`)), note: id });
    let lines: Section;
    if (!deps.live) lines = liveOff('dialer HTTP API: agent_status per remote-agent line');
    else {
      const base = Number(v.remoteAgentUser);
      const users = Number.isInteger(base) && base > 0 ? Array.from({ length: 15 }, (_, i) => String(base + i)) : [v.remoteAgentUser];
      const recs = await mapLimit(users, 4, async (u) => {
        const r = await deps.query('agent_status', { agent_user: u, stage: 'csv', header: 'YES' });
        if (!r.ok) return { agentUser: u, ok: false, error: r.text.slice(0, 120) };
        const rec = parseAgentStatusCsv(r.text, u);
        return { agentUser: u, ok: rec.ok, status: rec.status, campaignId: rec.campaignId, onCall: !!rec.callId, phone: last4(rec.phone) };
      });
      lines = { ok: recs.some((r) => r.ok), source: 'dialer HTTP API: agent_status per remote-agent line', data: recs };
    }
    return {
      version: !deps.live ? liveOff('dialer HTTP API: version') : { ok: version!.ok && /VERSION:/i.test(version!.text), source: 'dialer HTTP API: version', data: clip(version!.text, 300), ...(version!.ok ? {} : { error: version!.text.slice(0, 200) }) },
      campaigns, loggedInAgents: loggedIn, inGroups: inGroupRows, remoteAgentLines: lines,
    };
  };

  const carrierSection = async () => {
    const sheet = buildCarrierSheet(state);
    const first = state.campaigns.find((c) => /^\d{3,}$/.test(String(c.xferTarget || '')))?.xferTarget || '8200';
    const live: Section = await (async () => {
      const source = `dialer Asterisk over AMI ${v.amiHost}:${v.amiPort}`;
      if (!deps.live) return liveOff(source);
      const peers = await deps.ami.runCommand('sip show peers', 8000);
      if (!peers.ok) return fail(source, peers.message || 'AMI command failed', 'The AMI port must be reachable from this console (TCP 5038 normally). The carrier settings can still come from the snapshot.');
      const dp = await deps.ami.runCommand(`dialplan show ${first}@default`, 8000);
      const dialLine = (dp.ok ? dp.output.split(/\r?\n/).find((l) => /Dial\(/i.test(l)) : '') || '';
      return { ok: true, source, data: { peers: redact(clip(peers.output.split(/\r?\n/).slice(0, 80).join('\n'))), transferExtension: first, transferDialplan: dp.ok ? redact(clip(dp.output, 1500)) : `could not read: ${dp.message}`, transferDialLine: redact(dialLine.trim().slice(0, 200)) } };
    })();
    return { consoleExpects: redact(sheet), liveFromDialer: live };
  };

  const [dialer, carrier] = await Promise.all([dialerSection(), carrierSection()]);
  const snapshot = readSnapshot(deps.snapshotFile || SNAPSHOT_FILE, now.getTime());
  const tables = snapshot.ok ? ((snapshot.data as any).tables as Record<string, unknown[]>) : {};
  const dayStats = deps.live && viciCampaigns.length
    ? await rowsSection('call_status_stats', { campaigns: viciCampaigns.join('-'), query_date: now.toISOString().slice(0, 10) }, 'dialer HTTP API: call_status_stats (today, UTC)')
    : deps.live ? fail('dialer HTTP API: call_status_stats', 'No dialer campaign is set on any console campaign.') : liveOff('dialer HTTP API: call_status_stats');

  return {
    ok: true,
    generatedAt: now.toISOString(),
    live: deps.live,
    console: consoleSection(state),
    callRouting: summarizeRouting(state, deps.logs),
    dialer,
    statuses: {
      usedByBotsInThisConsole: { ok: true, source: 'console call log', data: statusesFromLogs(deps.logs) },
      statusCountsOnDialerToday: dayStats,
      catalogue: snapshot.ok && (tables.vicidial_statuses || tables.vicidial_campaign_statuses)
        ? { ok: true, source: 'dialer-export snapshot', data: { system: tables.vicidial_statuses || [], perCampaign: tables.vicidial_campaign_statuses || [] } }
        : fail('dialer-export snapshot', 'The status catalogue is not available. VICIdial\'s HTTP API has no function that lists statuses.', 'Run ops/dialer-export.pl on the dialer and copy the file to the console to include it.'),
    },
    carrier,
    snapshot,
  };
}
