import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import WebSocket, { WebSocketServer } from 'ws';
import { getConsoleState, getSimulatorCallLog, saveConsoleState } from '../src/db';
import { createServerWithSimulator } from '../src/server';

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const read = (file: string) => fs.readFileSync(path.join(publicDir, file), 'utf8');
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean, label: string, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (predicate()) return; await wait(10); }
  throw new Error(`Timed out waiting for ${label}`);
}

function pcm16(samples: number, amplitude: number, frequency = 440, sampleRate = 24000): Buffer {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * frequency * i / sampleRate) * amplitude), i * 2);
  return buf;
}

async function serverMockSession() {
  const state = getConsoleState();
  const stt = state.providers.find((p) => p.kind === 'stt' && p.type === 'speech_service')!;
  const llm = state.providers.find((p) => p.kind === 'llm' && p.type === 'google')!;
  const tts = state.providers.find((p) => p.kind === 'tts' && p.type === 'speech_service')!;
  state.services = {
    stt: { providerId: stt.id, model: 'large-v3-turbo' },
    llm: { providerId: llm.id, model: 'gemini-2.5-flash' },
    tts: { providerId: tts.id, model: 'af_heart' },
  };
  const agent = state.agents.find((a) => a.id === 'a1') || state.agents[0];
  const campaign = state.campaigns.find((c) => c.agentId === agent.id) || state.campaigns[0];
  campaign.agentId = agent.id;
  campaign.agentIds = [...new Set([agent.id, ...(campaign.agentIds || [])])];
  campaign.complianceRules = 'Reviewed mock audio rules: be truthful, avoid unsupported claims, and honor do-not-call requests immediately.';
  agent.randomGreetingEnabled = false;
  agent.flow = { ...(agent.flow || {}), waitForHello: false } as any; // this fixture tests the speak-after-one-second opening
  agent.injectCampaignDisclosure = false;
  agent.greeting = 'Hi, this is the mock audio agent. How are you today?';
  saveConsoleState(state, 'Isolated mock audio streaming fixture');

  const upstream = http.createServer();
  const wss = new WebSocketServer({ server: upstream, path: '/agent' });
  const receivedPcm: Buffer[] = [];
  const openings: Array<{ text: string; at: number }> = [];
  const userMessages: string[] = [];
  let appliedAt = 0;
  let comfortSilenceBytes = 0;
  let wire: any;
  const openingPcm = pcm16(2400, 7000); // 100 ms at 24 kHz
  const replyPcm = pcm16(1200, 5000, 660); // 50 ms at 24 kHz
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'Welcome' }));
    const speak = (text: string, pcm: Buffer) => {
      ws.send(JSON.stringify({ type: 'AgentStartedSpeaking' }));
      ws.send(JSON.stringify({ type: 'ConversationText', role: 'assistant', content: text }));
      ws.send(pcm, { binary: true });
      ws.send(JSON.stringify({ type: 'AgentAudioDone' }));
    };
    ws.on('message', (raw, binary) => {
      if (binary) {
        const buf = Buffer.from(raw as Buffer);
        receivedPcm.push(buf);
        if (buf.every((byte) => byte === 0)) comfortSilenceBytes += buf.length;
        return;
      }
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'Settings') {
        wire = msg;
        appliedAt = Date.now();
        ws.send(JSON.stringify({ type: 'SettingsApplied' }));
      } else if (msg.type === 'InjectAgentMessage') {
        openings.push({ text: msg.message, at: Date.now() });
        speak(msg.message, openingPcm);
      } else if (msg.type === 'InjectUserMessage') {
        userMessages.push(msg.content);
        ws.send(JSON.stringify({ type: 'UserStartedSpeaking' }));
        ws.send(JSON.stringify({ type: 'ConversationText', role: 'user', content: msg.content }));
        ws.send(JSON.stringify({ type: 'AgentThinking' }));
        speak('Mock reply after the caller turn.', replyPcm);
      }
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const oldUrl = process.env.VOICE_AGENT_URL;
  process.env.VOICE_AGENT_URL = `ws://127.0.0.1:${(upstream.address() as any).port}/agent`;
    const { server } = createServerWithSimulator();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}/ws/simulator`);
  const events: any[] = [];
  const clientPcm: Buffer[] = [];
  client.on('message', (raw, binary) => {
    if (binary) clientPcm.push(Buffer.from(raw as Buffer));
    else events.push(JSON.parse(raw.toString()));
  });
  try {
    await new Promise<void>((resolve, reject) => { client.once('open', () => resolve()); client.once('error', reject); });
    const preSettings = pcm16(160, 3000, 220, 16000);
    const callerTurn = pcm16(320, 4000, 330, 16000);
    client.send(JSON.stringify({ type: 'start', agentId: agent.id, campaignId: campaign.id, upstreamMode: 'own', bandwidth: 'wideband' }));
    client.send(preSettings, { binary: true });
    await until(() => events.some((e) => e.type === 'session_started'), 'mock session_started');
    client.send(callerTurn, { binary: true });
    await until(() => openings.length === 1 && clientPcm.length === 1, 'silent-caller opening and agent PCM');
    assert.equal(wire.agent.greeting, undefined, 'The provider automatic greeting stays disabled');
    assert.equal(openings[0].text, agent.greeting);
    assert.ok(openings[0].at - appliedAt >= 990, 'The opening waits for the one-second listen');
    assert.ok(receivedPcm.some((buf) => buf.equals(preSettings)), 'Pre-settings caller PCM is buffered and forwarded intact');
    assert.ok(receivedPcm.some((buf) => buf.equals(callerTurn)), 'Post-settings caller PCM reaches the mock provider intact');
    assert.ok(clientPcm[0].equals(openingPcm), 'The browser receives the exact provider PCM, not invented audio');
    const states = events.filter((e) => e.type === 'agent_state').map((e) => e.state);
    assert.deepEqual(states, ['listening', 'speaking', 'listening']);
    assert.ok(events.some((e) => e.type === 'transcript' && e.role === 'assistant' && e.content === agent.greeting));
    await until(() => comfortSilenceBytes >= 1600, 'comfort-silence keep-alive PCM');
    await wait(1200);
    assert.equal(events.some((e) => e.type === 'call_ended'), false, 'Silence after the opening must not end the mock session');
    assert.equal(openings.length, 1, 'Silence must not repeat the opening');

    client.send(JSON.stringify({ type: 'inject_user_message', content: 'Hello after the opening' }));
    await until(() => clientPcm.length === 2 && userMessages.length === 1, 'post-opening caller turn and reply');
    assert.ok(clientPcm[1].equals(replyPcm));
    assert.ok(events.some((e) => e.type === 'latency' && e.ttfbMs >= 1));
    client.send(JSON.stringify({ type: 'stop' }));
    await until(() => events.some((e) => e.type === 'call_ended'), 'explicit mock hangup');
    const ended = events.find((e) => e.type === 'call_ended');
    assert.equal(ended.reason, 'user_hangup');
    assert.equal(ended.logSaved, true);
    assert.equal(ended.disposition, null);
    assert.equal(ended.txAudioBytes, preSettings.length + callerTurn.length);
    assert.equal(ended.rxAudioBytes, openingPcm.length + replyPcm.length);
    const log = getSimulatorCallLog(ended.callId)!;
    assert.equal(log.disposition, null);
    assert.ok(log.transcript.some((entry) => entry.role === 'assistant' && entry.content === agent.greeting));
    assert.ok(!log.functionCalls.some((entry) => /dead.?air/i.test(entry.name)));
    console.log('✓ Mock Live Bot WebSocket: exact bidirectional PCM, comfort silence, opening/speaking/listening events, continued silence and explicit hangup');
  } finally {
    client.terminate();
    wss.clients.forEach((ws) => ws.terminate());
    wss.close();
    upstream.closeAllConnections?.();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (oldUrl === undefined) delete process.env.VOICE_AGENT_URL; else process.env.VOICE_AGENT_URL = oldUrl;
  }
}

async function main() {
  assert(process.env.VAC_DATA_DIR, 'Run through the isolated test runner');
  await serverMockSession();
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
