"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sipOptions = sipOptions;
exports.runPathProbes = runPathProbes;
const dgram_1 = __importDefault(require("dgram"));
const crypto_1 = __importDefault(require("crypto"));
const vici_client_1 = require("./vici-client");
const ami_client_1 = require("./ami-client");
function sipOptions(host, port, timeoutMs = 4000) {
    return new Promise((resolve) => {
        const sock = dgram_1.default.createSocket('udp4');
        const callId = crypto_1.default.randomBytes(8).toString('hex');
        const branch = 'z9hG4bK' + crypto_1.default.randomBytes(5).toString('hex');
        let done = false;
        const end = (r) => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            try {
                sock.close();
            }
            catch { }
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
/** Tests each hop of the bot -> closer route. Places no call unless `originate` is set. Never throws. */
async function runPathProbes(cfg, opt = {}) {
    const rows = [];
    const add = (id, hop, ok, detail) => {
        const row = { id, hop, ok, detail };
        rows.push(row);
        opt.onRow?.(row);
    };
    const closerHost = opt.closerHost || '142.132.249.30';
    const closerPort = opt.closerPort || 7788;
    const xferExten = opt.exten || '8200';
    const context = opt.context || 'default';
    const api = new vici_client_1.VicidialApiClient(cfg);
    const ami = new ami_client_1.AsteriskAmiClient(cfg);
    try {
        const v = await api.checkVersion();
        add('api', 'Dialer A API login', v.ok, v.ok ? v.versionText.trim().slice(0, 80) : `failed: ${v.versionText.slice(0, 160) || 'no response'} (check VICI_API_PASS, API user permissions and that the dialer allows this server's IP)`);
    }
    catch (e) {
        add('api', 'Dialer A API login', false, String(e?.message || e));
    }
    const base = String(cfg.remoteAgentUser || '9003');
    const baseNum = /^\d+$/.test(base) ? Number(base) : 9003;
    const lines = [];
    for (let n = baseNum; n < baseNum + 8; n++)
        lines.push(String(n));
    let logged = 0;
    const seen = [];
    for (const u of lines) {
        try {
            const st = await api.getAgentStatus(u);
            if (st.ok && st.status) {
                logged++;
                seen.push(`${u}=${st.status}`);
            }
            else
                seen.push(`${u}=no-status`);
        }
        catch {
            seen.push(`${u}=error`);
        }
    }
    add('lines', 'Bot remote-agent lines on dialer A', logged > 0, `${logged}/${lines.length} lines report a status (${seen.join(', ')})`);
    let amiOk = false;
    try {
        const login = await ami.executeAction('Ping');
        amiOk = login.ok;
        add('ami', 'AMI login to dialer A', login.ok, login.ok ? 'logged in' : `${login.response}: ${login.message}${/Timeout|refused|unreach/i.test(login.message) ? ' (port must be TCP 5038 and open to this server)' : ''}`);
        if (login.ok) {
            const dp = await ami.runCommand(`dialplan show ${xferExten}@${context}`, 6000);
            const dial = (dp.output || '').split(/\r?\n/).find((l) => /Dial\(/i.test(l)) || '';
            const hasTarget = dial.includes(closerHost) && dial.includes(String(closerPort));
            add('route', `Dialer A route ${xferExten}@${context}`, hasTarget, hasTarget ? dial.trim().slice(0, 140) : (dial ? `route exists but points elsewhere: ${dial.trim().slice(0, 140)}` : dp.ok ? `no ${xferExten} route found in context "${context}"` : `could not read the dialplan: ${dp.message}`));
        }
        else {
            add('route', `Dialer A route ${xferExten}@${context}`, null, 'skipped (AMI not reachable)');
        }
    }
    catch (e) {
        add('ami', 'AMI login to dialer A', false, String(e?.message || e));
    }
    const sip = await sipOptions(closerHost, closerPort);
    add('closer', 'Closer server answers SIP from this host', sip.ok, sip.detail + ' (tests this server, not dialer A)');
    if (opt.originate) {
        if (!amiOk) {
            add('dial', 'Test dial 8200 -> closers', null, 'skipped (AMI not reachable)');
        }
        else {
            const o = await ami.executeAction('Originate', {
                Channel: `Local/${xferExten}@${context}`,
                Application: 'Wait',
                Data: '15',
                Async: 'true',
                CallerID: 'TransferCheck <0000000000>',
                Timeout: '20000',
            }, 6000);
            if (!o.ok) {
                add('dial', 'Test dial 8200 -> closers', false, `${o.response}: ${o.message}`);
            }
            else {
                let best = '';
                for (let i = 0; i < 6; i++) {
                    await new Promise((r) => setTimeout(r, 2000));
                    const ch = await ami.runCommand('core show channels concise', 5000);
                    const hit = (ch.output || '').split(/\r?\n/).find((l) => l.includes(closerHost) || l.includes('12883898983'));
                    if (hit) {
                        best = hit.trim();
                        if (/!Up!/.test(hit))
                            break;
                    }
                }
                add('dial', 'Test dial 8200 -> closers', !!best, best ? `dialer A opened the leg to the closer server: ${best.slice(0, 160)}` : 'no outgoing leg to the closer server appeared (it refused or did not answer; ask the closer-server admin whether it accepts calls from dialer A)');
            }
        }
    }
    else {
        add('dial', 'Test dial 8200 -> closers', null, 'not run');
    }
    return rows;
}
