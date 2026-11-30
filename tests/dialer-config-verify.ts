import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildDialerConfig, readSnapshot, redact, summarizeRouting } from '../src/dialer-config';
import { getConsoleState } from '../src/db';
import type { BridgeCallLogRecord } from '../src/db';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dialer-config-'));
const NOW = new Date('2026-12-01T10:00:00Z');

const log = (over: Partial<BridgeCallLogRecord>): BridgeCallLogRecord => ({
  id: 'c', transport: 'sip_rtp', exten: '8801', callerCode: 'Y1', leadId: '1', phone: '(615) 551-1863', campaignId: 'c1', viciCampaign: 'wavebot', agentId: 'a', agentName: 'a',
  remoteAgentUser: '9004', startedAt: '2026-12-01T09:00:00.000Z', endedAt: '2026-12-01T09:01:00.000Z', durationMs: 60000, turns: 3, avgTtfbMs: 1000, disposition: 'XFER',
  transferredTo: 'extension:8200', dncAdded: false, transcript: [], functionCalls: [], ...over,
} as BridgeCallLogRecord);

const logs: BridgeCallLogRecord[] = [
  log({ id: '1' }),
  log({ id: '2', remoteAgentUser: '9006', startedAt: '2026-12-01T09:05:00.000Z' }),
  log({ id: '3', disposition: 'CALLBK', transferredTo: null, startedAt: '2026-12-01T09:10:00.000Z', transcript: [{ ts: 't', role: 'system', content: 'Transfer failed (AMI TCP error (5.9.21.61:5038): connect EHOSTUNREACH 5.9.21.61:5038); fallback disposition CALLBK was accepted.' }] }),
  log({ id: '4', disposition: null, transferredTo: null, startedAt: '2026-12-01T09:20:00.000Z', transcript: [{ ts: 't', role: 'system', content: 'Transfer failed (AMI TCP error (5.9.21.61:5038): connect EHOSTUNREACH 5.9.21.61:5038)' }] }),
];

(async () => {
  const st = getConsoleState();

  // Redaction: secret-named keys and key=value secrets in text never leave.
  const red: any = redact({ account_entry: 'type=peer\nsecret=hunter2\nhost=1.2.3.4', api_password: 'x', nested: [{ md5secret: 'y', keep: 'ok' }] });
  assert.ok(!JSON.stringify(red).includes('hunter2') && !JSON.stringify(red).includes('"x"'), 'secrets are masked');
  assert.equal(red.nested[0].keep, 'ok');
  console.log('✓ dialer config: secrets are masked in text and in secret-named fields');

  // Routing summary comes only from the console log and masks phone numbers.
  const route = summarizeRouting(st, logs);
  assert.equal(route.observed.transferred, 2);
  assert.deepEqual(route.observed.transferredByTarget, { 'extension:8200': 2 });
  assert.deepEqual(route.observed.transferredByRemoteAgent, { '9004': 1, '9006': 1 });
  assert.equal(route.observed.failureReasons.length, 1, 'the same failure reason is grouped');
  assert.equal(route.observed.failureReasons[0].count, 2);
  assert.ok(!/5\.9\.21\.61/.test(route.observed.failureReasons[0].reason), 'addresses are not repeated in grouped reasons');
  assert.equal(route.observed.recentTransfers[0].phone, '***1863', 'only the last 4 digits are shown');
  assert.ok(route.expectedPath.length === 6 && route.expectedPath[4].where.includes('transfer'));
  console.log('✓ dialer config: call routing lists the 6 hops and counts transfers, targets and failure reasons from the call log');

  // live=0: nothing at all is sent to the dialer.
  let queries = 0;
  let amiCalls = 0;
  const deps = (over: any = {}) => ({
    query: async (fn: string, params: Record<string, string> = {}) => {
      queries += 1;
      if (fn === 'version') return { ok: true, status: 200, text: 'VERSION: 2.14-189|BUILD: 240703-1657' };
      if (fn === 'campaigns_list') return { ok: true, status: 200, text: 'campaign_id|campaign_name|active\nwavebot|Wave Bot|Y' };
      if (fn === 'logged_in_agents') return { ok: true, status: 200, text: 'user|campaign_id\n9004|wavebot' };
      if (fn === 'in_group_status') return { ok: true, status: 200, text: `in_group|calls\n${params.in_groups}|2` };
      if (fn === 'call_status_stats') return { ok: true, status: 200, text: 'status|count\nXFER|5' };
      if (fn === 'agent_status') return { ok: true, status: 200, text: `status,callerid,lead_id,campaign_id,calls_today,full_name,user_group,user_level,pause_code,real_time_sub_status,phone_number,vendor_lead_code,session_id\nREADY,,0,wavebot,2,${params.agent_user},Wave_Main,8,,,,,88003` };
      return { ok: false, status: 404, text: 'ERROR: unknown function' };
    },
    ami: { runCommand: async (cmd: string) => { amiCalls += 1; return cmd.startsWith('sip show peers') ? { ok: true, output: 'Name/username  Host\nwavebot-user/ 142.132.249.30  secret=abc', message: '' } : { ok: true, output: ' [ 1] Dial(SIP/142.132.249.30:7788/12883898983,60)', message: '' }; } },
    logs,
    live: true,
    snapshotFile: path.join(tmp, 'none.json'),
    now: () => NOW,
    ...over,
  });

  const off: any = await buildDialerConfig(st, deps({ live: false }));
  assert.equal(queries, 0);
  assert.equal(amiCalls, 0);
  assert.equal(off.dialer.campaigns.ok, false);
  assert.ok(/live=0/.test(off.dialer.campaigns.error));
  assert.equal(off.console.vici.apiUser, st.vici.apiUser);
  assert.ok(!JSON.stringify(off).match(/"pass(word)?"/i), 'no password field in the console section');
  console.log('✓ dialer config: live=0 never contacts the dialer (0 HTTP calls, 0 AMI calls) and still returns the console-side settings');

  // live=1: every dialer section is filled from the dialer's own replies.
  const live: any = await buildDialerConfig(st, deps());
  assert.ok(live.dialer.version.ok && /2\.14/.test(live.dialer.version.data));
  assert.equal(live.dialer.campaigns.data.rows[1][0], 'wavebot');
  assert.ok(live.dialer.inGroups.length >= 1 && live.dialer.inGroups.every((g: any) => g.ok));
  assert.ok(live.dialer.remoteAgentLines.ok && live.dialer.remoteAgentLines.data.length === 15);
  assert.equal(live.dialer.remoteAgentLines.data[0].status, 'READY');
  assert.equal(live.statuses.statusCountsOnDialerToday.data.rows[1][0], 'XFER');
  assert.equal(live.statuses.usedByBotsInThisConsole.data.XFER, 2);
  assert.equal(live.statuses.usedByBotsInThisConsole.data.UNSET, 1);
  assert.ok(live.carrier.liveFromDialer.ok);
  assert.ok(/142\.132\.249\.30:7788/.test(live.carrier.liveFromDialer.data.transferDialLine));
  assert.ok(!JSON.stringify(live).includes('secret=abc'), 'secrets read from the dialer are masked');
  assert.ok(live.carrier.consoleExpects.carrierId === 'AIBRIDGE');
  console.log('✓ dialer config: with the dialer reachable, version, campaigns, in-groups, remote-agent lines, status counts and carrier/transfer dialplan are all filled and secrets masked');

  // Dialer errors are reported as errors, never replaced with guesses.
  const bad: any = await buildDialerConfig(st, deps({
    query: async () => ({ ok: false, status: 0, text: 'ERROR: fetch failed' }),
    ami: { runCommand: async () => ({ ok: false, output: '', message: 'AMI TCP error (5.9.21.61:5038): connect EHOSTUNREACH 5.9.21.61:5038' }) },
  }));
  assert.equal(bad.dialer.campaigns.ok, false);
  assert.ok(/fetch failed/.test(bad.dialer.campaigns.error));
  assert.equal(bad.dialer.remoteAgentLines.ok, false);
  assert.equal(bad.carrier.liveFromDialer.ok, false);
  assert.ok(/EHOSTUNREACH/.test(bad.carrier.liveFromDialer.error));
  assert.equal(bad.statuses.catalogue.ok, false, 'no status catalogue without the snapshot');
  assert.ok(/no function that lists statuses/.test(bad.statuses.catalogue.error));
  console.log('✓ dialer config: when the dialer or AMI cannot be reached each section carries the real error and nothing is invented');

  // Snapshot: absent, malformed, and valid (statuses/carriers/in-groups come from it, secrets masked).
  assert.equal(readSnapshot(path.join(tmp, 'missing.json'), NOW.getTime()).ok, false);
  const badFile = path.join(tmp, 'bad.json');
  fs.writeFileSync(badFile, '{"nope":1}');
  assert.ok(/expected format/.test(readSnapshot(badFile, NOW.getTime()).error || ''));
  fs.writeFileSync(badFile, 'not json');
  assert.equal(readSnapshot(badFile, NOW.getTime()).ok, false);
  const snap = path.join(tmp, 'snap.json');
  fs.writeFileSync(snap, JSON.stringify({
    generatedAt: '2026-12-01T09:30:00Z', host: 'dialer',
    tables: {
      vicidial_statuses: [{ status: 'XFER', status_name: 'Transferred' }, { status: 'NI', status_name: 'Not Interested' }],
      vicidial_campaign_statuses: [{ status: 'AA', campaign_id: 'wavebot' }],
      vicidial_inbound_groups: [{ group_id: 'AI_INBOUND', group_name: 'AI in' }],
      vicidial_server_carriers: [{ carrier_id: 'SIPTOSIP', account_entry: '[wavebot-user]\ntype=peer\nhost=142.132.249.30\nport=7788\nsecret=topsecret' }],
    },
    errors: {},
  }));
  const withSnap: any = await buildDialerConfig(st, deps({ snapshotFile: snap }));
  assert.ok(withSnap.statuses.catalogue.ok);
  assert.equal(withSnap.statuses.catalogue.data.system.length, 2);
  assert.equal(withSnap.snapshot.data.ageMinutes, 30);
  assert.equal(withSnap.snapshot.data.rowCounts.vicidial_inbound_groups, 1);
  assert.ok(/host=142\.132\.249\.30/.test(JSON.stringify(withSnap.snapshot.data.tables.vicidial_server_carriers)), 'carrier peer address is kept');
  assert.ok(!JSON.stringify(withSnap).includes('topsecret'), 'carrier secrets are masked');
  console.log('✓ dialer config: the dialer-export snapshot supplies statuses, in-groups, carriers (secrets masked) and shows its age');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ALL DIALER CONFIG CHECKS PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
