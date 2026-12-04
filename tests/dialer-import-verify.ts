import assert from 'assert';
import net from 'net';
import { createServerWithSimulator } from '../src/server';
import { getConsoleState, saveConsoleState } from '../src/db';

/** Fake dialer AMI that answers the CLI commands the import reads. */
function fakeAmi(answers: (cmd: string) => string): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const srv = net.createServer((sock) => {
      sock.write('Asterisk Call Manager/5.0.1\r\n');
      let buf = '';
      sock.on('data', (d) => {
        buf += d.toString();
        let i: number;
        while ((i = buf.indexOf('\r\n\r\n')) !== -1) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 4);
          if (/^Action: Login/m.test(frame)) sock.write('Response: Success\r\nMessage: Authentication accepted\r\n\r\n');
          else if (/^Action: Ping/m.test(frame)) sock.write('Response: Success\r\nPing: Pong\r\n\r\n');
          else if (/^Action: Command/m.test(frame)) sock.write(`Response: Follows\r\nPrivilege: Command\r\n${answers((frame.match(/^Command: (.*)$/m) || [])[1])}\r\n--END COMMAND--\r\n\r\n`);
        }
      });
      sock.on('error', () => {});
    });
    srv.listen(0, '127.0.0.1', () => resolve({ port: (srv.address() as net.AddressInfo).port, close: () => srv.close() }));
  });
}

(async () => {
  process.env.AMI_SECRET = 'test-secret';
  process.env.BRIDGE_ALLOWED_IPS = '*';
  const ami = await fakeAmi((cmd) => {
    if (cmd.startsWith('sip show peer')) return "\n  * Name       : ai-bridge\n  Addr->IP     : 54.79.152.235:5062\n  Status       : OK (9 ms)\n";
    if (cmd.startsWith('dialplan show')) return "[ Context 'default' created by 'pbx_config' ]\n  '8200' =>  1. Dial(SIP/142.132.249.30:7788/12883898983)\n";
    return '';
  });
  const st0 = getConsoleState();
  const seeded = JSON.parse(JSON.stringify(st0));
  seeded.vici.amiHost = '127.0.0.1';
  seeded.vici.amiPort = ami.port;
  seeded.vici.bridgeHost = '10.0.0.5';
  seeded.vici.sipPort = 5090;
  // a call-ready campaign, as the bridge tests set up
  const stt = seeded.providers.find((p: any) => p.kind === 'stt');
  const llm = seeded.providers.find((p: any) => p.kind === 'llm' && p.type === 'google');
  const tts = seeded.providers.find((p: any) => p.kind === 'tts' && p.type === 'speech_service');
  seeded.services = { stt: { providerId: stt.id, model: 'large-v3-turbo' }, llm: { providerId: llm.id, model: 'gemini-2.5-flash' }, tts: { providerId: tts.id, model: 'af_heart' } };
  for (const c of seeded.campaigns) {
    if (!seeded.agents.some((a: any) => a.id === c.agentId)) c.agentId = seeded.agents[0].id;
    c.complianceRules = 'Reviewed bridge test rules: be truthful, avoid unsupported claims, and honor do-not-call requests immediately.';
  }
  saveConsoleState(seeded);

  const { server, viciBridge } = createServerWithSimulator({ enableBridge: true, host: 'localhost', audioSocketPort: 0, sipPort: 0 });
  await viciBridge!.start();
  await new Promise<void>((r) => server.listen(0, 'localhost', () => r()));
  const base = `http://localhost:${(server.address() as net.AddressInfo).port}`;
  const post = async (path: string, body: any = {}) => (await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json() as any;
  try {
    // scan only: reports, changes nothing
    const scan = await post('/api/vici/dialer-import', {});
    assert.ok(scan.ok && scan.scan.readOk, JSON.stringify(scan.scan));
    const byKey = Object.fromEntries(scan.scan.changes.map((c: any) => [c.key, c]));
    assert.equal(byKey.bridgeHost.dialer, '54.79.152.235');
    assert.equal(byKey.sipPort.dialer, '5062');
    assert.ok(byKey.bridgeHost.differs && byKey.sipPort.differs);
    assert.deepEqual(scan.scan.transferRoute && [scan.scan.transferRoute.host, scan.scan.transferRoute.port, scan.scan.transferRoute.number], ['142.132.249.30', 7788, '12883898983']);
    assert.equal(getConsoleState().vici.bridgeHost, '10.0.0.5', 'a scan alone must not change settings');
    console.log('✓ import (scan): reads host, port and the transfer route from the dialer without changing anything');

    // apply: copies into the console
    const applied = await post('/api/vici/dialer-import', { apply: true });
    assert.equal(applied.applied.length, 2);
    const v = getConsoleState().vici;
    assert.equal(v.bridgeHost, '54.79.152.235');
    assert.equal(v.sipPort, 5062);
    const again = await post('/api/vici/dialer-import', {});
    assert.ok(again.scan.changes.every((c: any) => !c.differs), 'after applying, console matches the dialer');
    console.log('✓ import (apply): dialer host/port copied into the console; a second scan shows no differences');

    // pre-deployment test: simulated transfer + live hops (live hops fail honestly here: no dialer API)
    const pre = await post('/api/vici/predeploy-test');
    assert.ok(pre.ok && Array.isArray(pre.rows));
    const sim = pre.rows.find((r: any) => r.id === 'sim');
    assert.ok(sim && sim.ok === true, `simulated transfer should pass: ${JSON.stringify(sim)}`);
    assert.ok(/kept the caller connected/.test(sim.detail), sim.detail);
    const api = pre.rows.find((r: any) => r.id === 'api');
    assert.equal(api.ok, false, 'no real dialer API in this test, so that hop must report failure, not pass');
    const route = pre.rows.find((r: any) => r.id === 'route');
    assert.equal(route.ok, true, `route hop reads 8200 -> closer from the fake dialer: ${route.detail}`);
    console.log('✓ pre-deployment test: simulated qualified call transfers and keeps the caller; real hops report truthfully');
    console.log('ALL DIALER IMPORT CHECKS PASSED');
  } finally {
    ami.close();
    await viciBridge!.stop?.();
    server.closeAllConnections?.();
    server.close();
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
