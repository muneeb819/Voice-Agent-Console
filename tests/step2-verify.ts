import assert from 'assert';
import http from 'http';
import WebSocket, { WebSocketServer } from 'ws';
import { sanitizeSecretValue } from '../src/env-store';
import { getConsoleState, saveConsoleState } from '../src/db';
import { createServerWithSimulator } from '../src/server';

const LIVE_HTTP = process.env.TEST_URL || 'http://localhost:3000';
const LIVE_WS = LIVE_HTTP.replace(/^http/, 'ws') + '/ws/simulator';

function configureTestServices() {
  const state = getConsoleState();
  const stt = state.providers.find((p) => p.kind === 'stt')!;
  const llm = state.providers.find((p) => p.kind === 'llm' && p.type === 'google')!;
  const tts = state.providers.find((p) => p.kind === 'tts' && p.type === 'speech_service')!;
  state.services = {
    stt: { providerId: stt.id, model: 'large-v3-turbo' },
    llm: { providerId: llm.id, model: 'gemini-2.5-flash' },
    tts: { providerId: tts.id, model: 'af_heart' },
  };
  if (!state.agents.length || !state.campaigns.length) throw new Error('Simulator test fixture requires at least one agent and one campaign.');
  for (const campaign of state.campaigns) {
    if (!state.agents.some((agent) => agent.id === campaign.agentId)) campaign.agentId = state.agents[0].id;
    if (String(campaign.complianceRules || '').trim().length < 20 || /^REVIEW REQUIRED\b/i.test(campaign.complianceRules || '')) {
      campaign.complianceRules = 'Reviewed simulator fixture rules: be truthful, avoid unsupported claims, and honor do-not-call requests immediately.';
    }
  }
  saveConsoleState(state, 'Test setup: ready campaign and services');
  const agent = state.agents[0];
  const campaign = state.campaigns.find((entry) => entry.agentId === agent.id)!;
  return { agentId: agent.id, campaignId: campaign.id };
}

function waitForEvent<T = any>(
  queue: any[],
  waiters: Array<() => boolean>,
  predicate: (msg: any) => boolean,
  timeoutMs = 5000,
  label = 'event'
): Promise<T> {
  return new Promise((resolve, reject) => {
    const checkNow = () => {
      const idx = queue.findIndex(predicate);
      if (idx >= 0) {
        const [found] = queue.splice(idx, 1);
        clearTimeout(timer);
        resolve(found);
        return true;
      }
      return false;
    };

    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${label} (queue has: ${queue.map((x) => x.type || 'bin').join(',')})`));
    }, timeoutMs);

    if (checkNow()) return;
    waiters.push(checkNow);
  });
}

async function run() {
  const fixture = configureTestServices();
  const results: string[] = [];
  const skipped: string[] = [];
  const check = async (name: string, fn: () => Promise<void | 'skip'> | void | 'skip') => {
    if ((await fn()) === 'skip') {
      skipped.push(name);
      console.log(`⏭ SKIPPED ${name} (no live engine)`);
      return;
    }
    results.push(name);
    console.log(`✓ ${name}`);
  };

  await check('1. Live Server Health reports Step 2 & /ws/simulator endpoint', async () => {
    const res = await fetch(`${LIVE_HTTP}/api/health`);
    assert.strictEqual(res.status, 200);
    const data: any = await res.json();
    assert.strictEqual(data.ok, true);
    assert.ok(data.step >= 2, `Expected step >= 2, got ${data.step}`);
    assert.strictEqual(data.websocket, '/ws/simulator');
  });

  await check('2. Voice-agent protocol E2E (Welcome -> Settings -> Audio -> Barge-In -> Functions -> Latency)', async () => {
    // Spin up a spec-compliant mock voice-agent server
    const dgHttp = http.createServer();
    const dgWss = new WebSocketServer({ server: dgHttp, path: '/v1/agent/converse' });

    let receivedAuthHeader = '';
    let settingsBeforeWelcome = false;
    let welcomeSent = false;
    let receivedSettings: any = null;
    const receivedBinaryFrames: Buffer[] = [];
    const receivedFnResponses: any[] = [];

    dgWss.on('connection', (ws, req) => {
      receivedAuthHeader = String(req.headers.authorization || '');

      ws.on('message', (raw, isBinary) => {
        if (!welcomeSent) {
          settingsBeforeWelcome = true;
        }
        if (isBinary) {
          receivedBinaryFrames.push(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer));
          return;
        }
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'Settings') {
          receivedSettings = msg;
          setTimeout(() => {
            ws.send(JSON.stringify({ type: 'SettingsApplied' }));
          }, 25);
        } else if (msg.type === 'InjectUserMessage') {
          // Simulate the full turn lifecycle:
          // 1. UserStartedSpeaking (barge-in)
          ws.send(JSON.stringify({ type: 'UserStartedSpeaking' }));
          // 2. ConversationText (user)
          ws.send(
            JSON.stringify({
              type: 'ConversationText',
              role: 'user',
              content: msg.content,
            })
          );
          // 3. AgentThinking
          setTimeout(() => {
            ws.send(JSON.stringify({ type: 'AgentThinking' }));

            // 4. Test speculative FunctionCallCancelled (must NOT receive FunctionCallResponse)
            ws.send(
              JSON.stringify({
                type: 'FunctionCallCancelled',
                id: 'fc_cancelled_99',
                name: 'transfer_to_live_agent',
              })
            );
            ws.send(
              JSON.stringify({
                type: 'FunctionCallRequest',
                functions: [
                  {
                    id: 'fc_cancelled_99',
                    name: 'transfer_to_live_agent',
                    arguments: '{"reason":"speculative"}',
                    client_side: true,
                  },
                ],
              })
            );

            // 5. Real confirmed FunctionCallRequest: set_disposition + transfer_to_live_agent (with Gemini thought_signature)
            ws.send(
              JSON.stringify({
                type: 'FunctionCallRequest',
                functions: [
                  {
                    id: 'fc_dispo_1',
                    name: 'set_disposition',
                    arguments: JSON.stringify({ code: 'XFER', notes: 'Qualified lead in TX' }),
                    client_side: true,
                  },
                  {
                    id: 'fc_xfer_1',
                    name: 'transfer_to_live_agent',
                    arguments: JSON.stringify({ reason: 'Age 67 in TX, wants quote', confirmed_age: '67' }),
                    client_side: true,
                    thought_signature: 'gemini_sig_abc123',
                  },
                ],
              })
            );
          }, 20);
        } else if (msg.type === 'FunctionCallResponse') {
          receivedFnResponses.push(msg);
          if (msg.id === 'fc_xfer_1') {
            // Emit assistant ConversationText + binary PCM16 TTS audio + end_call + AgentAudioDone
            ws.send(JSON.stringify({ type: 'AgentStartedSpeaking' }));
            ws.send(
              JSON.stringify({
                type: 'ConversationText',
                role: 'assistant',
                content: 'This browser test cannot transfer a real call.',
              })
            );
            const pcmReply = Buffer.alloc(960, 0x12);
            ws.send(pcmReply, { binary: true });

            ws.send(
              JSON.stringify({
                type: 'FunctionCallRequest',
                functions: [
                  {
                    id: 'fc_end_1',
                    name: 'end_call',
                    arguments: '{}',
                    client_side: true,
                  },
                ],
              })
            );
          } else if (msg.id === 'fc_end_1') {
            ws.send(JSON.stringify({ type: 'AgentAudioDone' }));
          }
        }
      });

      // Delay Welcome slightly so we prove backend waits for Welcome before sending Settings
      setTimeout(() => {
        welcomeSent = true;
        ws.send(JSON.stringify({ type: 'Welcome', request_id: 'req_mock_dg_001' }));
      }, 30);
    });

    await new Promise<void>((r) => dgHttp.listen(0, 'localhost', () => r()));
    const dgPort = (dgHttp.address() as any).port;

    const prevKey = process.env.DEEPGRAM_API_KEY;
    const prevUrl = process.env.VOICE_AGENT_URL;
    process.env.DEEPGRAM_API_KEY = 'dg_test_secret_token_999';
    process.env.VOICE_AGENT_URL = `ws://localhost:${dgPort}/v1/agent/converse`;

    const { server: appServer } = createServerWithSimulator();
    await new Promise<void>((r) => appServer.listen(0, 'localhost', () => r()));
    const simPort = (appServer.address() as any).port;

    try {
      const clientEvents: any[] = [];
      const waiters: Array<() => boolean> = [];
      let clientAudioBytes = 0;

      const client = new WebSocket(`ws://localhost:${simPort}/ws/simulator`);
      client.on('message', (data, isBinary) => {
        if (isBinary) {
          const b = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          clientAudioBytes += b.length;
          clientEvents.push({ type: '_binary_audio', length: b.length });
        } else {
          clientEvents.push(JSON.parse(data.toString()));
        }
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i]()) waiters.splice(i, 1);
        }
      });

      await new Promise<void>((r, rej) => {
        client.once('open', () => r());
        client.once('error', rej);
      });

      client.send(
        JSON.stringify({
          type: 'start',
          upstreamMode: 'own',
          agentId: fixture.agentId, campaignId: fixture.campaignId,
          bandwidth: 'telephony',
          lead: {
            lead_id: '99201',
            first_name: 'Amina',
            phone_number: '+12145550199',
            state: 'TX',
            age: '67',
          },
        })
      );

      // Send pre-SettingsApplied binary mic frame to test gating/buffering
      client.send(Buffer.alloc(320, 0x05), { binary: true });

      const startedEvt = await waitForEvent(
        clientEvents,
        waiters,
        (m) => m.type === 'session_started',
        4000,
        'session_started'
      );
      assert.strictEqual(settingsBeforeWelcome, false, 'Backend must wait for Welcome before sending Settings');
      assert.strictEqual(startedEvt.sampleRateIn, 8000);
      assert.strictEqual(startedEvt.sampleRateOut, 8000);
      assert.ok(
        receivedSettings.agent.think.prompt.includes('Amina') &&
          receivedSettings.agent.think.prompt.includes('99201'),
        'Prompt must include hydrated VICIdial lead fields'
      );

      // Stream post-SettingsApplied mic frame + InjectUserMessage
      client.send(Buffer.alloc(320, 0x07), { binary: true });
      client.send(
        JSON.stringify({
          type: 'inject_user_message',
          content: "Yes, I'm 67 in Texas and I'd like a quote.",
        })
      );

      await waitForEvent(clientEvents, waiters, (m) => m.type === 'barge_in', 4000, 'barge_in');
      const latencyEvt = await waitForEvent(clientEvents, waiters, (m) => m.type === 'latency', 4000, 'latency');
      assert.ok(latencyEvt.ttfbMs >= 1 && latencyEvt.avgTtfbMs >= 1);

      const endedEvt = await waitForEvent(clientEvents, waiters, (m) => m.type === 'call_ended', 4000, 'call_ended');
      // A qualified transfer in the browser test ends the test as a simulated transfer (no real call is moved).
      assert.strictEqual(endedEvt.reason, 'transfer_simulated');
      assert.strictEqual(endedEvt.disposition, null);
      assert.strictEqual(endedEvt.transferredTo, null);
      assert.strictEqual(clientAudioBytes, 960, 'Expected 960 bytes of binary TTS PCM16 audio');
      assert.strictEqual(receivedBinaryFrames.filter((frame) => frame.some((byte) => byte !== 0)).length, 2,
        'Expected both pre- and post-SettingsApplied mic frames in addition to comfort silence');

      // Ensure cancelled speculative function was NOT answered
      assert.ok(
        !receivedFnResponses.some((r) => r.id === 'fc_cancelled_99'),
        'Must NOT send FunctionCallResponse for FunctionCallCancelled id'
      );
      // Ensure thought_signature was echoed back for Gemini compatibility
      const xferResp = receivedFnResponses.find((r) => r.id === 'fc_xfer_1');
      assert.ok(xferResp, 'Expected FunctionCallResponse for transfer_to_live_agent');
      assert.strictEqual(xferResp.thought_signature, 'gemini_sig_abc123');
      const xferResult = JSON.parse(xferResp.content);
      const dispoResult = JSON.parse(receivedFnResponses.find((r) => r.id === 'fc_dispo_1').content);
      assert.strictEqual(xferResult.ok, true);
      assert.strictEqual(xferResult.simulated, true);
      assert.strictEqual(xferResult.real_transfer_made, false);
      assert.match(xferResult.note, /Browser test/i);
      assert.strictEqual(dispoResult.ok, false);
      assert.strictEqual(dispoResult.simulated, true);
      assert.match(dispoResult.error, /no disposition.*changed/i);
      assert.ok(receivedSettings.agent.think.functions.every((fn: any) => fn.defer_until_eot === true));
      assert.match(receivedSettings.agent.think.prompt, /not a live VICIdial call/i);
    } finally {
      process.env.DEEPGRAM_API_KEY = prevKey || '';
      if (prevUrl === undefined) delete process.env.VOICE_AGENT_URL;
      else process.env.VOICE_AGENT_URL = prevUrl;
      appServer.close();
      dgHttp.close();
    }
  });

  await check('3. Unsupported scripted and local-speech modes fail closed without fake audio or transcripts', async () => {
    for (const [mode, expected] of [
      ['sandbox', 'SANDBOX_UNAVAILABLE'],
      ['speech_service', 'UNSUPPORTED_MODE'],
      ['deepgram', 'UNSUPPORTED_MODE'],
    ]) {
      const events: any[] = [];
      const ws = new WebSocket(LIVE_WS);
      let rxAudio = 0;
      ws.on('message', (data, isBinary) => {
        if (isBinary) rxAudio += (data as Buffer).length;
        else events.push(JSON.parse(data.toString()));
      });
      await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
      ws.send(JSON.stringify({ type: 'start', upstreamMode: mode, agentId: fixture.agentId, campaignId: fixture.campaignId, bandwidth: 'wideband' }));
      await new Promise<void>((resolve) => ws.once('close', () => resolve()));
      assert.ok(events.some((e) => e.type === 'error' && e.code === expected), `Expected ${expected}`);
      assert.ok(!events.some((e) => e.type === 'session_started' || e.type === 'transcript'));
      assert.strictEqual(rxAudio, 0);
    }
  });

  await check('4. Secret sanitization; the optional Deepgram key is managed and masked', async () => {
    assert.strictEqual(sanitizeSecretValue('  "Token abc123"  '), 'abc123');
    assert.strictEqual(sanitizeSecretValue("'Bearer xyz987'"), 'xyz987');
    assert.strictEqual(sanitizeSecretValue('raw_key\r\n'), 'raw_key');

    const res = await fetch(`${LIVE_HTTP}/api/secrets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ DEEPGRAM_API_KEY: 'Token managed_deepgram_key_000' }),
    });
    const data: any = await res.json();
    const status = data.secrets?.DEEPGRAM_API_KEY;
    assert.ok(status && status.configured, 'Deepgram is a managed optional key again');
    assert.ok(!String(status.masked || '').includes('managed_deepgram_key_000'), 'the key is masked, never echoed');
  });

  await check('5. Speaker+Text / Iframe-Blocked-Mic Comfort-Silence PCM Streamer (Prevents ASR_DRIVER_TIMEOUT)', async () => {
    const dgHttp = http.createServer();
    const dgWss = new WebSocketServer({ server: dgHttp, path: '/v1/agent/converse' });
    const receivedFrames: Buffer[] = [];

    dgWss.on('connection', (ws) => {
      ws.on('message', (raw, isBinary) => {
        if (isBinary) {
          receivedFrames.push(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer));
          return;
        }
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'Settings') {
          // Verify end_call omits empty required: [] array
          const endFn = msg.agent.think.functions.find((f: any) => f.name === 'end_call');
          assert.ok(endFn && !('required' in endFn.parameters), 'end_call must omit empty required array');
          ws.send(JSON.stringify({ type: 'SettingsApplied' }));
        }
      });
      ws.send(JSON.stringify({ type: 'Welcome', request_id: 'req_silence_01' }));
    });

    await new Promise<void>((r) => dgHttp.listen(0, 'localhost', () => r()));
    const dgPort = (dgHttp.address() as any).port;

    const prevKey = process.env.DEEPGRAM_API_KEY;
    const prevUrl = process.env.VOICE_AGENT_URL;
    process.env.DEEPGRAM_API_KEY = 'dg_test_silence_token';
    process.env.VOICE_AGENT_URL = `ws://localhost:${dgPort}/v1/agent/converse`;

    const { server: appServer } = createServerWithSimulator();
    await new Promise<void>((r) => appServer.listen(0, 'localhost', () => r()));
    const simPort = (appServer.address() as any).port;

    try {
      const events: any[] = [];
      const waiters: Array<() => boolean> = [];
      const client = new WebSocket(`ws://localhost:${simPort}/ws/simulator`);
      client.on('message', (d, isBin) => {
        if (!isBin) events.push(JSON.parse(d.toString()));
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i]()) waiters.splice(i, 1);
        }
      });
      await new Promise<void>((r) => client.once('open', () => r()));
      client.send(JSON.stringify({ type: 'start', upstreamMode: 'own', agentId: fixture.agentId, campaignId: fixture.campaignId, bandwidth: 'wideband' }));
      await waitForEvent(events, waiters, (m) => m.type === 'session_started', 3000, 'session_started');

      // Send ZERO browser mic frames for 450ms -> comfort-silence pump must inject 50ms PCM16 frames (1600 bytes @ 16kHz)
      await new Promise((r) => setTimeout(r, 450));
      assert.ok(
        receivedFrames.length >= 2 && receivedFrames[0].length === 1600,
        `Expected comfort-silence 1600B PCM frames in no-mic mode, got ${receivedFrames.length}`
      );
      client.send(JSON.stringify({ type: 'stop' }));
      await waitForEvent(events, waiters, (m) => m.type === 'call_ended', 3000, 'call_ended');
    } finally {
      process.env.DEEPGRAM_API_KEY = prevKey || '';
      if (prevUrl === undefined) delete process.env.VOICE_AGENT_URL;
      else process.env.VOICE_AGENT_URL = prevUrl;
      appServer.close();
      dgHttp.close();
    }
  });

  await check('6. Upstream HTTP 401 Handshake Rejection Surfaces Detailed Error & Preserves fatalError', async () => {
    const rejectHttp = http.createServer((_req, res) => {
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'dg-error': 'Invalid credentials.',
      });
      res.end(JSON.stringify({ err_code: 'INVALID_AUTH', err_msg: 'Invalid credentials.' }));
    });
    await new Promise<void>((r) => rejectHttp.listen(0, 'localhost', () => r()));
    const rPort = (rejectHttp.address() as any).port;

    const prevKey = process.env.DEEPGRAM_API_KEY;
    const prevUrl = process.env.VOICE_AGENT_URL;
    process.env.DEEPGRAM_API_KEY = 'dg_bad_key';
    process.env.VOICE_AGENT_URL = `ws://localhost:${rPort}/v1/agent/converse`;

    const { server: appServer } = createServerWithSimulator();
    await new Promise<void>((r) => appServer.listen(0, 'localhost', () => r()));
    const simPort = (appServer.address() as any).port;

    try {
      const events: any[] = [];
      const waiters: Array<() => boolean> = [];
      const client = new WebSocket(`ws://localhost:${simPort}/ws/simulator`);
      client.on('message', (d, isBin) => {
        if (!isBin) events.push(JSON.parse(d.toString()));
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i]()) waiters.splice(i, 1);
        }
      });
      await new Promise<void>((r) => client.once('open', () => r()));
      client.send(JSON.stringify({ type: 'start', upstreamMode: 'own', agentId: fixture.agentId, campaignId: fixture.campaignId }));

      const errEvt = await waitForEvent(events, waiters, (m) => m.type === 'error', 3000, 'HTTP 401 error event');
      assert.strictEqual(errEvt.code, 'VOICE_ENGINE_HTTP_401');
      assert.ok(errEvt.error.includes('INVALID_AUTH'), 'Must surface the voice engine HTTP 401 body');

      const endedEvt = await waitForEvent(events, waiters, (m) => m.type === 'call_ended', 3000, 'HTTP 401 call_ended');
      assert.ok(endedEvt.fatalError && endedEvt.fatalError.includes('VOICE_ENGINE_HTTP_401'), 'Must preserve fatalError');
    } finally {
      process.env.DEEPGRAM_API_KEY = prevKey || '';
      if (prevUrl === undefined) delete process.env.VOICE_AGENT_URL;
      else process.env.VOICE_AGENT_URL = prevUrl;
      appServer.close();
      rejectHttp.close();
    }
  });

  await check('7. Browser simulator requires an explicit campaign and rejects missing/stale IDs', async () => {
    async function startAndCaptureError(campaignId?: string) {
      const events: any[] = [];
      const waiters: Array<() => boolean> = [];
      const client = new WebSocket(LIVE_WS);
      client.on('message', (data, isBinary) => {
        if (!isBinary) events.push(JSON.parse(data.toString()));
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i]()) waiters.splice(i, 1);
        }
      });
      try {
        await new Promise<void>((resolve, reject) => {
          client.once('open', resolve);
          client.once('error', reject);
        });
        client.send(JSON.stringify({
          type: 'start', upstreamMode: 'own', agentId: fixture.agentId,
          ...(campaignId === undefined ? {} : { campaignId }),
        }));
        return await waitForEvent(events, waiters, (message) => message.type === 'error', 3000, 'campaign selection error');
      } finally {
        try { client.close(); } catch {}
      }
    }

    const missing = await startAndCaptureError();
    assert.strictEqual(missing.code, 'CAMPAIGN_REQUIRED');
    const stale = await startAndCaptureError('campaign-no-longer-exists');
    assert.strictEqual(stale.code, 'CAMPAIGN_ASSIGNMENT_MISMATCH');
  });

  await check('8. Deepgram universal-key status reports all three stages', async () => {
    const res = await fetch(`${LIVE_HTTP}/api/deepgram/services`);
    assert.strictEqual(res.status, 200);
    const data: any = await res.json();
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.universalKey.variable, 'DEEPGRAM_API_KEY');
    assert.deepStrictEqual(data.services.map((row: any) => row.service), ['stt', 'llm', 'tts']);
    assert.deepStrictEqual(data.services.map((row: any) => row.stage), ['Listen', 'Think', 'Speak']);
    for (const row of data.services) {
      assert.strictEqual(typeof row.routedViaDeepgram, 'boolean');
      assert.ok(row.endpoint, `${row.service} reports an endpoint`);
    }
  });

  console.log(`\nSTEP 2: ${results.length} passed, ${skipped.length} skipped.`);
}

run().catch((err) => {
  console.error('STEP 2 TEST FAILED:', err);
  process.exit(1);
});
