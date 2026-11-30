/**
 * Transfer path check: tests every hop of the bot -> closer hand-off WITHOUT a real customer call.
 * Run on the console server so it uses the console's saved settings and secrets:
 *
 *   npx tsx tools/transfer-check.ts                 # read-only checks, places no call
 *   npx tsx tools/transfer-check.ts --originate     # also dials ext 8200 once from the dialer (see warning)
 *
 * Hops: 1) dialer API login  2) remote-agent lines  3) AMI login + ext 8200 route
 *       4) SIP reachability of the closer server  5) (optional) a real 8200 -> closer dial.
 */
import dgram from 'dgram';
import crypto from 'crypto';
import { getConsoleState } from '../src/db';
import { VicidialApiClient } from '../src/vici-client';
import { AsteriskAmiClient } from '../src/ami-client';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

type Row = { hop: string; ok: boolean | null; detail: string };
const rows: Row[] = [];
const add = (hop: string, ok: boolean | null, detail: string) => {
  rows.push({ hop, ok, detail });
  console.log(`${ok === null ? '–' : ok ? '✓' : '✗'} ${hop}: ${detail}`);
};

function sipOptions(host: string, port: number, timeoutMs = 4000): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const callId = crypto.randomBytes(8).toString('hex');
    const branch = 'z9hG4bK' + crypto.randomBytes(5).toString('hex');
    let done = false;
    const end = (r: { ok: boolean; detail: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.close(); } catch {}
      resolve(r);
    };
    const timer = setTimeout(() => end({ ok: false, detail: `no SIP reply from ${host}:${port} in ${timeoutMs}ms (blocked, wrong port, or not a SIP server)` }), timeoutMs);
    sock.on('message', (msg) => {
      const first = msg.toString('utf8').split('\r\n')[0];
      end({ ok: /^SIP\/2\.0 (2|4)\d\d/.test(first), detail: `replied "${first}"` });
    });
    sock.on('error', (e) => end({ ok: false, detail: `socket error ${e.message}` }));
    sock.bind(0, () => {
      const local = sock.address().port;
      const msg = [
        `OPTIONS sip:${host}:${port} SIP/2.0`,
        `Via: SIP/2.0/UDP 0.0.0.0:${local};branch=${branch};rport`,
        'Max-Forwards: 70',
        `From: <sip:check@console>;tag=${callId.slice(0, 6)}`,
        `To: <sip:${host}:${port}>`,
        `Call-ID: ${callId}@console`,
        'CSeq: 1 OPTIONS',
        'Content-Length: 0',
        '',
        '',
      ].join('\r\n');
      sock.send(msg, port, host);
    });
  });
}

async function main() {
  const cfg = getConsoleState().vici;
  const api = new VicidialApiClient(cfg);
  const ami = new AsteriskAmiClient(cfg);
  const closerHost = opt('--closer-host', '142.132.249.30');
  const closerPort = Number(opt('--closer-port', '7788'));
  const xferExten = opt('--exten', '8200');
  const context = opt('--context', 'default');

  console.log(`Dialer A API: ${cfg.viciBaseUrl}   AMI: ${cfg.amiHost}:${cfg.amiPort}   closer server: ${closerHost}:${closerPort}\n`);

  // 1) Dialer API
  try {
    const v = await api.checkVersion();
    add('1 Dialer A API login', v.ok, v.ok ? v.versionText.trim().slice(0, 80) : `failed: ${v.versionText.slice(0, 160) || 'no response'} (check VICI_API_PASS, API user permissions and the dialer allowing this server's IP)`);
  } catch (e: any) { add('1 Dialer A API login', false, String(e?.message || e)); }

  // 2) Remote-agent lines
  const base = String(cfg.remoteAgentUser || '9003');
  const baseNum = /^\d+$/.test(base) ? Number(base) : 9003;
  const lines: string[] = [];
  for (let n = baseNum; n < baseNum + 8; n++) lines.push(String(n));
  let live = 0, logged = 0;
  const seen: string[] = [];
  for (const u of lines) {
    try {
      const st = await api.getAgentStatus(u);
      if (st.ok && st.status) { logged++; seen.push(`${u}=${st.status}`); if (/^(INCALL|READY|CLOSER|QUEUE)/i.test(st.status) || st.callId) live++; }
      else seen.push(`${u}=no-status`);
    } catch { seen.push(`${u}=error`); }
  }
  add('2 Bot remote-agent lines on dialer A', logged > 0, `${logged}/${lines.length} lines report a status (${seen.join(', ')})`);

  // 3) AMI + extension route
  const login = await ami.executeAction('Ping');
  add('3a AMI login to dialer A', login.ok, login.ok ? 'logged in' : `${login.response}: ${login.message}${/Timeout|refused|unreach/i.test(login.message) ? ' (port must be TCP 5038 and open to this server)' : ''}`);
  if (login.ok) {
    const dp = await ami.executeAction('Command', { Command: `dialplan show ${xferExten}@${context}` }, 6000);
    const raw = dp.raw || '';
    const dial = raw.split(/\r?\n/).find((l) => /Dial\(/i.test(l)) || '';
    const hasTarget = dial.includes(closerHost) && dial.includes(String(closerPort));
    add(`3b Dialer A route ${xferExten}@${context}`, hasTarget, hasTarget ? dial.trim().slice(0, 140) : (dial ? `route exists but points elsewhere: ${dial.trim().slice(0, 140)}` : `no ${xferExten} route found in context "${context}" (try --context)`));
  } else {
    add(`3b Dialer A route ${xferExten}@${context}`, null, 'skipped (AMI not reachable)');
  }

  // 4) Closer server reachable over SIP
  const sip = await sipOptions(closerHost, closerPort);
  add('4 Closer server answers SIP from this host', sip.ok, sip.detail + ' — note: this tests THIS server, not dialer A; A needs the same reachability');

  // 5) Optional real dial
  if (flag('--originate')) {
    if (!login.ok) {
      add('5 Test dial 8200 -> closers', null, 'skipped (AMI not reachable)');
    } else {
      console.log('\n!! --originate: dialer A will dial the closer in-group once for ~15 seconds. A logged-in closer may see a ring.\n');
      const o = await ami.executeAction('Originate', {
        Channel: `Local/${xferExten}@${context}`,
        Application: 'Wait',
        Data: '15',
        Async: 'true',
        CallerID: 'TransferCheck <0000000000>',
        Timeout: '20000',
      }, 6000);
      if (!o.ok) {
        add('5 Test dial 8200 -> closers', false, `${o.response}: ${o.message}`);
      } else {
        let best = '';
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          const ch = await ami.executeAction('Command', { Command: 'core show channels concise' }, 5000);
          const hit = (ch.raw || '').split(/\r?\n/).find((l) => l.includes(closerHost) || l.includes('12883898983'));
          if (hit) { best = hit.trim(); if (/!Up!/.test(hit)) break; }
        }
        add('5 Test dial 8200 -> closers', !!best, best ? `dialer A opened the leg to the closer server: ${best.slice(0, 160)}` : 'no outgoing leg to the closer server appeared (the closer server refused or did not answer; ask the closer-server admin whether it accepts calls from dialer A on that port)');
      }
    }
  } else {
    add('5 Test dial 8200 -> closers', null, 'not run (add --originate to place one short test dial)');
  }

  const failed = rows.filter((r) => r.ok === false);
  console.log(`\n${failed.length ? `FAILED at: ${failed.map((r) => r.hop).join('; ')}` : 'All checked hops passed.'}`);
  console.log('Passing here does not prove a real customer call transfers; it removes every other cause so a failure points at the in-call step.');
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
