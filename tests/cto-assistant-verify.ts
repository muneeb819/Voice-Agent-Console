import assert from 'assert';
import http from 'http';
import net from 'net';
import { createServerWithSimulator } from '../src/server';
import { raiseAlert } from '../src/alerts';
import { cleanTurns, synthesizeSpeech, synthesizeViaSpeechService, transcribeAudio, transcribeViaSpeechService, runAssistantTool, askAssistant, getVitals } from '../src/cto-assistant';
import { getConsoleState } from '../src/db';

(async () => {
  const seen: any[] = [];
  const llm = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'CURRENT STATUS: ' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'two alerts are open.' } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));
  process.env.OWN_LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as net.AddressInfo).port}`;
  process.env.OPENAI_API_KEY = 'sk-SECRET-VALUE-DO-NOT-LEAK';
  process.env.AMI_SECRET = 'ami-SECRET-VALUE-DO-NOT-LEAK';
  delete process.env.DEEPGRAM_API_KEY;
  process.env.BRIDGE_ALLOWED_IPS = '*';
  raiseAlert({ kind: 'transfer_failed', severity: 'critical', title: 'Transfer failed', detail: 'VICIdial: ERROR: no live call (marker-9f3a)', key: 'k1' } as any);

  // turn cleaning
  const turns = cleanTurns([{ role: 'assistant', content: 'stray' }, { role: 'user', content: 'x'.repeat(9000) }, { role: 'bogus', content: 'no' }, { role: 'user', content: '  hi  ' }]);
  assert.equal(turns[0].role, 'user');
  assert.equal(turns[0].content.length, 4000, 'long turns are capped');
  assert.equal(turns.length, 2);
  console.log('✓ assistant: turns are cleaned (starts with the user, junk dropped, long text capped)');

  const { server, viciBridge } = createServerWithSimulator({ enableBridge: true, host: 'localhost', audioSocketPort: 0, sipPort: 0 });
  await viciBridge!.start();
  await new Promise<void>((r) => server.listen(0, 'localhost', () => r()));
  const base = `http://localhost:${(server.address() as net.AddressInfo).port}`;
  const post = async (p: string, body: any) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const r = await post('/api/assistant/chat', { messages: [{ role: 'user', content: 'Why did the last transfer fail?' }] });
    const j: any = await r.json();
    assert.ok(j.ok, JSON.stringify(j));
    assert.equal(j.reply, 'CURRENT STATUS: two alerts are open.');
    const sent = JSON.stringify(seen[0]);
    assert.ok(/read-only/i.test(seen[0].messages[0].content) && /READ-ONLY/.test(seen[0].messages[0].content), 'system prompt states it is read-only');
    assert.ok(sent.includes('LIVE SNAPSHOT') && sent.includes('marker-9f3a'), 'the live alert text reaches the assistant');
    assert.ok(!sent.includes('SECRET-VALUE-DO-NOT-LEAK'), 'no secret value is ever sent to the model');
    assert.ok(/"AMI_SECRET": true/.test(seen[0].messages[0].content), 'only whether a secret is set is shared');
    assert.ok(!/LISTENING by voice/.test(sent), 'text mode does not ask for spoken-length answers');
    console.log('✓ assistant chat: answers from the console LLM with live alerts in view, read-only rule in the prompt, no secrets sent');

    const v = await post('/api/assistant/chat', { voice: true, messages: [{ role: 'user', content: 'status?' }] });
    assert.ok((await v.json() as any).ok);
    assert.ok(/LISTENING by voice/.test(JSON.stringify(seen[1])), 'voice mode asks for 1-3 short sentences');
    console.log('✓ assistant chat (voice): replies are told to stay short enough to speak');

    const empty = await post('/api/assistant/chat', { messages: [] });
    assert.equal(empty.status, 502);
    assert.ok(/Send a message/.test(((await empty.json()) as any).error));
    console.log('✓ assistant chat: an empty request is refused with a clear message');

    const stt = await fetch(base + '/api/assistant/stt', { method: 'POST', headers: { 'Content-Type': 'audio/webm' }, body: Buffer.from([1, 2, 3]) });
    assert.equal(stt.status, 502);
    assert.ok(/DEEPGRAM_API_KEY is missing/.test(((await stt.json()) as any).error));
    console.log('✓ assistant voice: without a Deepgram key the endpoints say exactly what is missing');
  } finally {
    server.closeAllConnections?.();
    server.close();
    llm.close();
    await viciBridge!.stop?.();
  }


  // Tools: the model asks for a playbook, gets it, then answers using it. Tools are read-only.
  {
    const rounds: any[] = [];
    const toolLlm = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const m = JSON.parse(body).messages;
        rounds.push(m);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const last = m[m.length - 1];
        if (last.role !== 'tool') {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'get_playbook', arguments: '{"id":"transfer-failure"}' } }, { index: 1, id: 'c2', function: { name: 'get_alerts', arguments: '{"limit":3}' } }] } }] })}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Used tools: ' + m.filter((x: any) => x.role === 'tool').length } }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((r) => toolLlm.listen(0, '127.0.0.1', () => r()));
    const reply = await askAssistant({
      state: getConsoleState(), bridgeStatus: null, turns: [{ role: 'user', content: 'transfer failed' }],
      env: { OWN_LLM_BASE_URL: `http://127.0.0.1:${(toolLlm.address() as net.AddressInfo).port}` },
    });
    assert.equal(reply, 'Used tools: 2');
    const toolMsgs = rounds[1].filter((x: any) => x.role === 'tool');
    assert.ok(/ra_call_control|remote agent|8200/i.test(toolMsgs[0].content), 'the playbook text reaches the model');
    assert.ok(rounds[0].length >= 2 && rounds[0][0].role === 'system');
    assert.ok(/Unknown tool/.test(runAssistantTool('restart_service', '{}', getConsoleState(), null)), 'there is no tool that can act');
    assert.ok(/Unknown playbook/.test(runAssistantTool('get_playbook', '{"id":"nope"}', getConsoleState(), null)));
    toolLlm.close();
    console.log('✓ assistant tools: read-only tools and playbooks are called through the model loop; no action tool exists');
  }

  // Day-start vitals are deterministic and never mark unproven items as pass.
  {
    const st = getConsoleState();
    const base = getVitals(st, null, {});
    assert.equal(base.find((c) => c.id === 'bridge')!.status, 'unknown');
    assert.equal(base.find((c) => c.id === 'dialer_reach')!.status, 'unknown', 'reachability is never claimed');
    const bad = getVitals({ ...st, vici: { ...st.vici, amiPort: 7788, amiHost: '5.9.21.61' } } as any, { sipRtpListening: true, audioSocketListening: true, activeCallsCount: 2 }, {});
    assert.equal(bad.find((c) => c.id === 'ami')!.status, 'fail');
    assert.ok(/5038/.test(bad.find((c) => c.id === 'ami')!.detail));
    assert.equal(bad.find((c) => c.id === 'bridge')!.status, 'pass');
    assert.ok(/2 active/.test(bad.find((c) => c.id === 'active_calls')!.detail));
    const good = getVitals({ ...st, vici: { ...st.vici, amiPort: 5038, amiHost: '5.9.21.61' } } as any, { sipRtpListening: true }, {});
    assert.equal(good.find((c) => c.id === 'ami')!.status, 'pass');
    assert.equal(base.find((c) => c.id === 'voice_engine')!.status, 'fail', 'Deepgram mode is flagged');
    const ownV = getVitals(st, null, { VOICE_ENGINE: 'own', SPEECH_SERVICE_URL: 'http://127.0.0.1:8000' });
    assert.equal(ownV.find((c) => c.id === 'voice_engine')!.status, 'pass');
    assert.equal(ownV.find((c) => c.id === 'speech_service')!.status, 'unknown', 'reachability is never claimed');
    assert.ok(!/DEEPGRAM/.test(ownV.find((c) => c.id === 'secrets')!.detail), 'no Deepgram key needed in own mode');
    assert.ok(JSON.parse(runAssistantTool('get_vitals', '{}', st, null)).length >= 9);
    assert.ok(/5\.9\.21\.61/.test(runAssistantTool('get_playbook', '{"id":"console-map"}', st, null)), 'call-flow map is available to the assistant');
    assert.ok(/PASS \/ FAIL \/ UNKNOWN/.test(runAssistantTool('get_playbook', '{"id":"daily-vitals"}', st, null)));
    console.log('✓ assistant vitals: deterministic PASS/FAIL/UNKNOWN checks; AMI port 7788 fails; reachability stays unknown; call-flow map and checklist playbooks present');
  }

  // Deepgram calls with an injected fetch (no network)
  let call: any;
  const fakeFetch = (async (url: string, init: any) => {
    call = { url, init };
    if (String(url).includes('/listen')) return new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: ' hello there ' }] }] } }), { status: 200 });
    return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
  }) as any;
  assert.equal(await transcribeAudio(Buffer.from([1]), 'audio/webm', 'dg-key', fakeFetch), 'hello there');
  assert.equal(call.init.headers.Authorization, 'Token dg-key');
  const mp3 = await synthesizeSpeech('**Status** `ok` # done', 'dg-key', fakeFetch);
  assert.equal(mp3.length, 3);
  assert.ok(!/[*`#]/.test(JSON.parse(call.init.body).text), 'markdown symbols are not spoken');
  await assert.rejects(() => transcribeAudio(Buffer.alloc(0), 'audio/webm', 'k', fakeFetch), /No audio/);
  // Own speech service path (mock fetch only: no real service is contacted).
  const svcSeen: Array<{ url: string; auth: string; body: any }> = [];
  const svcFetch: any = async (url: string, init: any) => {
    svcSeen.push({ url, auth: String(init?.headers?.Authorization || ''), body: init?.body });
    if (url.endsWith('/v1/audio/transcriptions')) return new Response(JSON.stringify({ text: ' own words ' }), { status: 200 });
    if (url.endsWith('/v1/audio/speech')) return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
    return new Response('no', { status: 404 });
  };
  assert.equal(await transcribeViaSpeechService(Buffer.from([1, 2]), 'audio/webm', 'http://svc:8000', { Authorization: 'Bearer k' }, svcFetch), 'own words');
  assert.equal(svcSeen[0].url, 'http://svc:8000/v1/audio/transcriptions');
  assert.equal(svcSeen[0].auth, 'Bearer k');
  assert.ok(svcSeen[0].body instanceof FormData && svcSeen[0].body.get('file'), 'audio is sent as a multipart file');
  const wav = await synthesizeViaSpeechService('**Hi** `there`', 'http://svc:8000', { Authorization: 'Bearer k' }, svcFetch);
  assert.deepEqual([...wav], [9, 8, 7]);
  const spoken = JSON.parse(svcSeen[1].body);
  assert.equal(spoken.input, 'Hi there');
  assert.equal(spoken.response_format, 'mp3');
  assert.ok(!svcSeen.some((c) => /deepgram/i.test(c.url)), 'own mode never calls Deepgram');
  await assert.rejects(() => transcribeViaSpeechService(Buffer.alloc(0), 'audio/webm', 'http://svc', {}, svcFetch), /No audio/);
  await assert.rejects(() => synthesizeViaSpeechService('  ', 'http://svc', {}, svcFetch), /Nothing to speak/);
  await assert.rejects(() => transcribeViaSpeechService(Buffer.from([1]), 'audio/webm', 'http://svc', {}, (async () => new Response('x', { status: 503 })) as any), /answered 503/);
  console.log('✓ assistant voice: speech-to-text and text-to-speech requests are built correctly (mocked Deepgram; not run against the real service)');
  console.log('ALL CTO ASSISTANT CHECKS PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
