import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createDefaultState, normalizeState } from '../src/defaults';
import { probeSpeechService, runDiagnostics, type DiagnosticInputs, type DiagnosticReport } from '../src/diagnostics';
import type { AlertRecord } from '../src/alerts';

const ok = async () => ({ ok: true, detail: 'fine' });
function base(over: Partial<DiagnosticInputs> = {}): DiagnosticInputs {
  const state = normalizeState(createDefaultState());
  state.vici.viciBaseUrl = 'https://dialer.example';
  state.vici.amiHost = 'dialer.example';
  state.vici.amiUser = 'aibridge';
  return {
    state,
    secrets: { GEMINI_API_KEY: { configured: true } },
    bridge: { sipRegistration: { status: 'registered' }, rejectedOverCapacityCount: 0, sipRtpListening: true, audioSocketListening: true },
    botSleep: { sleeping: false },
    alerts: [],
    probes: { speech: ok, gemini: ok, viciApi: ok, ami: ok, disk: async () => ({ writable: true, freeBytes: 50 * 1024 ** 3 }) },
    probeTimeoutMs: 80,
    ...over,
  };
}
const find = (r: DiagnosticReport, id: string) => {
  const f = r.findings.find((x) => x.id === id);
  assert(f, `finding ${id} exists`);
  return f!;
};
function alert(over: Partial<AlertRecord>): AlertRecord {
  return { id: 'a1', kind: 'transfer_failed', severity: 'critical', title: 'Transfer to 8200 failed', detail: 'AMI unreachable', key: 'k', count: 2, firstAt: '', lastAt: '', acknowledged: false, ...over };
}

(async () => {
  // Healthy server: everything that was probed is OK.
  const good = await runDiagnostics(base());
  for (const id of ['engine.own', 'keys.llm', 'keys.llm_live', 'speech.service', 'bots.sleep', 'bridge.running', 'dialer.api', 'dialer.ami', 'transfers.recent', 'server.disk']) {
    assert.equal(find(good, id).status, 'ok', `${id} is ok when healthy`);
  }
  assert(good.findings.every((f) => f.status !== 'ok' || f.suggestion === ''), 'OK rows carry no fix text');
  assert(good.findings.every((f) => (f.status === 'ok' || f.status === 'skipped') || f.suggestion.length > 0), 'every problem row says what to do');
  assert.equal(good.counts.ok + good.counts.warn + good.counts.fail + good.counts.skipped, good.findings.length, 'counts add up');

  // No key: nothing is sent to Google.
  let called = false;
  const noKey = await runDiagnostics(base({ secrets: {}, probes: { ...base().probes, gemini: async () => { called = true; return { ok: true, detail: '' }; } } }));
  assert.equal(find(noKey, 'keys.llm').status, 'fail', 'missing Gemini key is a problem');
  assert(!noKey.findings.some((f) => f.id === 'keys.llm_live'), 'no live check without a key');
  assert(!called, 'Google is not contacted without a key');
  assert.equal(noKey.overall, 'fail', 'overall follows the worst row');

  // A refused key, a down speech service and a throwing probe all come back as readable problems.
  const bad = await runDiagnostics(base({ probes: { ...base().probes, gemini: async () => ({ ok: false, kind: 'auth' as const, detail: 'Google says the key is not valid' }), speech: async () => ({ ok: false, kind: 'unreachable' as const, detail: 'Could not reach the speech service' }), viciApi: async () => { throw new Error('connect ECONNREFUSED 1.2.3.4:443'); } } }));
  assert.equal(find(bad, 'keys.llm_live').status, 'fail');
  assert.equal(find(bad, 'speech.service').status, 'fail');
  assert.equal(find(bad, 'dialer.api').status, 'fail', 'a throwing probe is a problem, not a crash');
  assert(/ECONNREFUSED/.test(find(bad, 'dialer.api').detail), 'the reason is shown');

  // A probe that never answers is cut off.
  const t0 = Date.now();
  const hung = await runDiagnostics(base({ probes: { ...base().probes, ami: () => new Promise(() => {}) } }));
  assert(Date.now() - t0 < 2000, 'a hung probe does not hang the scan');
  assert.equal(find(hung, 'dialer.ami').status, 'warn', 'AMI silence is a warning, since API and REFER still work');

  // Skipped when not configured.
  const st = base().state;
  st.vici.viciBaseUrl = '';
  st.vici.amiUser = '';
  const bare = await runDiagnostics(base({ state: st }));
  assert.equal(find(bare, 'dialer.api').status, 'skipped');
  assert.equal(find(bare, 'dialer.ami').status, 'skipped');

  // Bots, bridge, transfers, capacity.
  assert.equal(find(await runDiagnostics(base({ botSleep: { sleeping: true } })), 'bots.sleep').status, 'warn', 'sleeping bots are flagged');
  assert.equal(find(await runDiagnostics(base({ bridge: null })), 'bridge.running').status, 'fail', 'no bridge is a problem');
  const stReg = base().state;
  stReg.vici.transport = 'sip_trunk';
  stReg.vici.sipConnectionMode = 'registration';
  assert.equal(find(await runDiagnostics(base({ state: stReg, bridge: { sipRegistration: { status: 'failed', lastError: '403 Forbidden' }, sipRtpListening: true } })), 'bridge.sip').status, 'fail', 'failed registration is a problem');
  assert(/403 Forbidden/.test(find(await runDiagnostics(base({ state: stReg, bridge: { sipRegistration: { status: 'failed', lastError: '403 Forbidden' }, sipRtpListening: true } })), 'bridge.sip').detail), 'registration error is shown');
  assert.equal(find(await runDiagnostics(base({ state: stReg })), 'bridge.sip').status, 'ok', 'registered is fine');
  assert.equal(find(await runDiagnostics(base({ bridge: { sipRegistration: { status: 'registered' }, rejectedOverCapacityCount: 3, sipRtpListening: true } })), 'bridge.capacity').status, 'warn', 'turned-away calls are flagged');
  const tf = await runDiagnostics(base({ alerts: [alert({}), alert({ id: 'a2', acknowledged: true, kind: 'transfer_failed' })] }));
  assert.equal(find(tf, 'transfers.recent').status, 'fail', 'unread transfer failures are a problem');
  assert.equal(find(await runDiagnostics(base({ alerts: [alert({ acknowledged: true })] })), 'transfers.recent').status, 'ok', 'acknowledged failures stop counting');
  assert.equal(find(await runDiagnostics(base({ alerts: [alert({ kind: 'llm_overload', title: 'LLM overloaded' })] })), 'alerts.critical').status, 'warn', 'other critical alerts are surfaced');

  // Disk.
  const disk = (writable: boolean, freeBytes: number | null) => runDiagnostics(base({ probes: { ...base().probes, disk: async () => ({ writable, freeBytes }) } }));
  assert.equal(find(await disk(false, null), 'server.disk').status, 'fail', 'unwritable data folder is a problem');
  assert.equal(find(await disk(true, 50 * 1024 ** 2), 'server.disk').status, 'fail', 'almost-full disk is a problem');
  assert.equal(find(await disk(true, 300 * 1024 ** 2), 'server.disk').status, 'warn', 'low disk is a warning');
  assert.equal(find(await disk(true, null), 'server.disk').status, 'ok', 'unknown free space is fine when writable');


  // A bridge object that failed to start must not look healthy.
  const dead = await runDiagnostics(base({ bridge: { sipRtpListening: false, audioSocketListening: false, lastError: 'EADDRINUSE 5060' } }));
  assert.equal(find(dead, 'bridge.running').status, 'fail', 'bridge that is not listening is a problem');
  assert(/EADDRINUSE/.test(find(dead, 'bridge.running').detail), 'the start error is shown');
  const stAudio = base().state;
  stAudio.vici.transport = 'audiosocket';
  assert.equal(find(await runDiagnostics(base({ state: stAudio, bridge: { sipRtpListening: false, audioSocketListening: true } })), 'bridge.running').status, 'ok', 'AudioSocket mode looks at the AudioSocket listener');
  assert.equal(find(await runDiagnostics(base({ state: stAudio, bridge: { sipRtpListening: true, audioSocketListening: false } })), 'bridge.running').status, 'fail', 'and not at the SIP one');

  // Speech service probe: ready, not ready and unreachable are told apart, and the request is cancellable.
  let seenSignal: AbortSignal | undefined;
  const fake = (status: number | Error) => (async (_url: any, init: any) => {
    seenSignal = init?.signal;
    if (status instanceof Error) throw status;
    return { status, ok: status >= 200 && status < 300 } as Response;
  }) as unknown as typeof fetch;
  assert.equal((await probeSpeechService('http://speech.local:8000/', fake(200))).ok, true, '200 means ready');
  assert(seenSignal instanceof AbortSignal, 'the request carries an abort signal so it is cancelled on timeout');
  const notReady = await probeSpeechService('http://speech.local:8000', fake(503));
  assert(!notReady.ok && notReady.kind === 'unreachable' && /503/.test(notReady.detail), 'a not-ready service says so');
  const slow = await probeSpeechService('http://speech.local:8000', fake(Object.assign(new Error('x'), { name: 'TimeoutError' })));
  assert(!slow.ok && /in time/.test(slow.detail), 'a timeout is reported plainly');
  const src = fs.readFileSync(path.join(__dirname, '../src/server.ts'), 'utf8');
  assert(src.includes('probeSpeechService(') && !/deepgram/i.test(src.match(/runDiagnostics\([\s\S]{0,1500}/)?.[0] || ''), 'the scan probes the speech service, not Deepgram');

  // Wiring.
  const server = fs.readFileSync(path.join(__dirname, '../src/server.ts'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert(server.includes("'/api/diagnostics'") && server.includes('runDiagnostics('), 'server exposes the scan');
  assert(app.includes('btn-run-scan') && app.includes('/api/diagnostics'), 'Command deck has the scan button');

  // Voice engine readiness is judged on the speech service and the model.
  {
    const defaults = await runDiagnostics(base());
    assert.equal(find(defaults, 'engine.own').status, 'ok', 'the default install (speech service + Gemini + key) is ready');
    const noLlmKey = await runDiagnostics(base({ secrets: {} }));
    assert.equal(find(noLlmKey, 'engine.own').status, 'fail');
    assert(/GEMINI_API_KEY/.test(find(noLlmKey, 'engine.own').detail), 'it names the missing key');
    assert.equal(find(await runDiagnostics(base({ secrets: {}, ownLlmUrl: true })), 'engine.own').status, 'ok', 'own LLM server needs no key');
    const broken = base();
    broken.state.providers = broken.state.providers.filter((p: any) => !(p.kind === 'stt'));
    assert.equal(find(await runDiagnostics(broken), 'engine.own').status, 'fail', 'no listening provider is not ready');
  }

  console.log('diagnostics-verify: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
