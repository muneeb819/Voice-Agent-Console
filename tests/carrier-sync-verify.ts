import assert from 'assert';
import net from 'net';
import { getConsoleState } from '../src/db';
import { AsteriskAmiClient } from '../src/ami-client';
import { buildCarrierSheet, compareCarrierWithDialer } from '../src/carrier-sync';

/** Fake dialer AMI: answers Login, then CLI commands with real-looking multi-line output (including blank lines). */
function fakeAmi(answers: (cmd: string) => string): Promise<{ port: number; close: () => void; commands: string[] }> {
  const commands: string[] = [];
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
          else if (/^Action: Command/m.test(frame)) {
            const cmd = (frame.match(/^Command: (.*)$/m) || [])[1];
            commands.push(cmd);
            sock.write(`Response: Follows\r\nPrivilege: Command\r\n${answers(cmd)}\r\n--END COMMAND--\r\n\r\n`);
          }
        }
      });
      sock.on('error', () => {});
    });
    srv.listen(0, '127.0.0.1', () => resolve({ port: (srv.address() as net.AddressInfo).port, close: () => srv.close(), commands }));
  });
}

const peerOutput = (addr: string, status: string, ctx = 'trunkinbound') =>
  `\n  * Name       : ai-bridge\n  Secret       : <Not set>\n\n  Context      : ${ctx}\n  Addr->IP     : ${addr}\n  Status       : ${status}\n`;
const dpOutput = (good: boolean) =>
  `[ Context 'default' created by 'pbx_config' ]\n  '_8800.' =>       1. NoOp(VICIdial AI Bot SIP)\n                     2. SIPAddHeader(${good ? 'X-Vici-CallName: ${CALLERID(name)}' : 'X-Other: 1'})\n\n                     3. Dial(SIP/\${EXTEN}@ai-bridge,60,tTo)\n`;

(async () => {
  const state = getConsoleState();
  const sheet = buildCarrierSheet(state);
  assert.equal(sheet.carrierId, 'AIBRIDGE');
  assert.ok(sheet.accountEntry.startsWith('[ai-bridge]') && /port=\d+/.test(sheet.accountEntry), 'account entry is extracted from the generated config');
  assert.ok(/Dial\(SIP\/\$\{EXTEN\}@ai-bridge/.test(sheet.dialplanEntry) && /X-Vici-CallName/.test(sheet.dialplanEntry), 'dialplan entry is extracted with headers');
  console.log('✓ carrier sheet: account entry and dialplan entry come straight from the generated config');

  const want = `${sheet.expected.host}:${sheet.expected.port}`;
  const cfgFor = (port: number) => ({ ...state, vici: { ...state.vici, amiHost: '127.0.0.1', amiPort: port } });

  // multi-line CLI output (with blank lines) is read in full
  const a = await fakeAmi((cmd) => (cmd.startsWith('sip show peer') ? peerOutput(want, 'OK (12 ms)') : dpOutput(true)));
  const raw = await new AsteriskAmiClient({ ...state.vici, amiHost: '127.0.0.1', amiPort: a.port }, 'x').runCommand('dialplan show 88001@default');
  assert.ok(raw.ok && raw.output.includes('Dial(SIP/${EXTEN}@ai-bridge') && raw.output.includes('NoOp'), 'runCommand returns output that contains blank lines');
  console.log('✓ AMI runCommand: multi-line output with blank lines is returned in full');

  // 1) dialer agrees
  const good = await compareCarrierWithDialer(cfgFor(a.port), new AsteriskAmiClient({ ...state.vici, amiHost: '127.0.0.1', amiPort: a.port }, 'x'));
  assert.equal(good.verdict, 'good', good.summary);
  assert.ok(good.items.every((i) => i.status === 'match'));
  assert.ok(a.commands.some((c) => c === 'sip show peer ai-bridge'));
  a.close();
  console.log('✓ compare: matching dialer → "good", every item matches');

  // 2) dialer points at a different host and cannot reach us, headers missing
  const b = await fakeAmi((cmd) => (cmd.startsWith('sip show peer') ? peerOutput('9.9.9.9:5060', 'UNREACHABLE', 'default') : dpOutput(false)));
  const bad = await compareCarrierWithDialer(cfgFor(b.port), new AsteriskAmiClient({ ...state.vici, amiHost: '127.0.0.1', amiPort: b.port }, 'x'));
  b.close();
  assert.equal(bad.verdict, 'bad');
  const status = Object.fromEntries(bad.items.map((i) => [i.key, i.status]));
  assert.equal(status.address, 'differs');
  assert.equal(status.context, 'differs');
  assert.equal(status.reachable, 'differs');
  assert.equal(status.headers, 'differs');
  assert.ok(/differ on 4/.test(bad.summary), bad.summary);
  console.log('✓ compare: changed host/context, unreachable carrier and missing headers are each flagged "differs"');

  // 3) carrier missing on the dialer
  const c = await fakeAmi((cmd) => (cmd.startsWith('sip show peer') ? 'Peer \'ai-bridge\' not found.' : 'There is no existence of the extension'));
  const missing = await compareCarrierWithDialer(cfgFor(c.port), new AsteriskAmiClient({ ...state.vici, amiHost: '127.0.0.1', amiPort: c.port }, 'x'));
  c.close();
  assert.equal(missing.verdict, 'bad');
  assert.equal(missing.items[0].status, 'differs');
  console.log('✓ compare: carrier absent on the dialer → "bad" with an add-carrier hint');

  // 4) AMI unreachable → honest "unknown", never a false "good"
  const dead = await compareCarrierWithDialer(cfgFor(1), new AsteriskAmiClient({ ...state.vici, amiHost: '127.0.0.1', amiPort: 1 }, 'x'));
  assert.equal(dead.verdict, 'unknown');
  assert.equal(dead.readOk, false);
  console.log('✓ compare: dialer unreachable → "unknown" (never reported as good)');
  console.log('ALL CARRIER SYNC CHECKS PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
