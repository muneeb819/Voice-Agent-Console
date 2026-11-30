"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildCarrierSheet = buildCarrierSheet;
exports.compareCarrierWithDialer = compareCarrierWithDialer;
exports.scanDialerSettings = scanDialerSettings;
const ami_client_1 = require("./ami-client");
const campaign_assignment_1 = require("./campaign-assignment");
const settings_builder_1 = require("./settings-builder");
function buildCarrierSheet(state) {
    const text = (0, settings_builder_1.generateViciConfig)(state);
    const lines = text.split('\n');
    const a = lines.findIndex((l) => l.trim() === '[ai-bridge]');
    let accountEntry = '';
    if (a >= 0) {
        let b = a;
        while (b < lines.length && lines[b].trim() !== '')
            b++;
        accountEntry = lines.slice(a, b).join('\n');
    }
    const d = lines.findIndex((l) => /^exten => _[^,]+,1,NoOp\(VICIdial AI Bot SIP/.test(l));
    let dialplanEntry = '';
    if (d >= 0) {
        let e = d;
        while (e < lines.length && !/same => n,Hangup\(\)/.test(lines[e]))
            e++;
        dialplanEntry = lines.slice(d, e + 1).join('\n');
    }
    const v = state.vici;
    const first = state.campaigns[0];
    return {
        carrierId: 'AIBRIDGE',
        protocol: 'SIP',
        registrationString: '',
        serverIp: 'ALL',
        accountEntry,
        dialplanEntry,
        expected: {
            host: v.bridgeHost,
            port: v.sipPort,
            context: 'trunkinbound',
            sampleExten: first ? (0, campaign_assignment_1.campaignExtension)(v.aiExten, first, 0) : `${v.aiExten}1`,
        },
    };
}
const field = (text, name) => {
    const m = text.match(new RegExp(`^\\s*${name}\\s*:\\s*(.*)$`, 'im'));
    return m ? m[1].trim() : '';
};
/** Reads the carrier as Asterisk on the dialer really runs it (AMI), and compares it with this console's settings. */
async function compareCarrierWithDialer(state, ami = new ami_client_1.AsteriskAmiClient(state.vici)) {
    const sheet = buildCarrierSheet(state);
    const exp = sheet.expected;
    const peerRes = await ami.runCommand('sip show peer ai-bridge', 6000);
    if (!peerRes.ok) {
        return {
            readOk: false,
            readError: peerRes.message,
            items: [],
            verdict: 'unknown',
            summary: `Could not read the dialer's carrier: ${peerRes.message}. Fix the AMI settings (port 5038, reachable from this server), then check again.`,
        };
    }
    const peerText = peerRes.output;
    const dpRes = await ami.runCommand(`dialplan show ${exp.sampleExten}@default`, 6000);
    const dpText = dpRes.ok ? dpRes.output : '';
    const items = [];
    const peerExists = /Name\s*:\s*ai-bridge/i.test(peerText);
    items.push({
        key: 'carrier',
        label: 'Carrier AIBRIDGE exists on the dialer',
        console: 'ai-bridge',
        dialer: peerExists ? 'ai-bridge' : 'not found',
        status: peerExists ? 'match' : 'differs',
        hint: peerExists ? undefined : 'Add the carrier in VICIdial: Admin → Carriers → Add New Carrier, using the account entry below.',
    });
    if (peerExists) {
        const addr = field(peerText, 'Addr->IP').replace(/\s*\(.*$/, '');
        const want = `${exp.host}:${exp.port}`;
        items.push({
            key: 'address',
            label: 'Carrier points at this console (host:port)',
            console: want,
            dialer: addr || 'not shown',
            status: !addr ? 'unknown' : addr === want ? 'match' : 'differs',
            hint: addr && addr !== want ? 'Edit the account entry on the dialer (host= and port=) or change Bridge host / SIP port here, so they agree.' : undefined,
        });
        const ctx = field(peerText, 'Context');
        items.push({
            key: 'context',
            label: 'Carrier context',
            console: exp.context,
            dialer: ctx || 'not shown',
            status: !ctx ? 'unknown' : ctx === exp.context ? 'match' : 'differs',
        });
        const st = field(peerText, 'Status');
        items.push({
            key: 'reachable',
            label: 'Dialer can reach this console (qualify)',
            console: 'reachable',
            dialer: st || 'not shown',
            status: !st ? 'unknown' : /^OK/i.test(st) ? 'match' : 'differs',
            hint: st && !/^OK/i.test(st) ? 'The dialer cannot reach the console on the SIP port. Check the firewall / security group for UDP ' + exp.port + ' from the dialer IP.' : undefined,
        });
    }
    if (!dpRes.ok) {
        items.push({ key: 'dialplan', label: `Dialplan route for ${exp.sampleExten}`, console: 'route to ai-bridge', dialer: `could not read: ${dpRes.message}`, status: 'unknown' });
    }
    else {
        const routes = /SIP\/\$\{EXTEN\}@ai-bridge/.test(dpText);
        items.push({
            key: 'dialplan',
            label: `Dialplan route for ${exp.sampleExten} dials ai-bridge`,
            console: 'Dial(SIP/${EXTEN}@ai-bridge…)',
            dialer: routes ? 'Dial(SIP/${EXTEN}@ai-bridge…)' : (dpText ? 'route found but does not dial ai-bridge' : `no route for ${exp.sampleExten}`),
            status: routes ? 'match' : 'differs',
            hint: routes ? undefined : 'Paste the dialplan entry below into the carrier on the dialer.',
        });
        const hdr = /SIPAddHeader\(X-Vici-CallName/.test(dpText);
        items.push({
            key: 'headers',
            label: 'Dialplan passes the caller code to the bot (X-Vici headers)',
            console: 'present',
            dialer: hdr ? 'present' : 'missing',
            status: !dpText ? 'unknown' : hdr ? 'match' : 'differs',
            hint: dpText && !hdr ? 'Without these headers the bot cannot tell VICIdial which call to transfer.' : undefined,
        });
    }
    const differs = items.filter((i) => i.status === 'differs');
    const unknown = items.filter((i) => i.status === 'unknown');
    const verdict = differs.length ? 'bad' : unknown.length ? 'warn' : 'good';
    return {
        readOk: true,
        items,
        verdict,
        summary: differs.length
            ? `Console and dialer differ on ${differs.length} setting${differs.length > 1 ? 's' : ''}: ${differs.map((i) => i.label).join('; ')}.`
            : unknown.length
                ? `No differences found, but ${unknown.length} item${unknown.length > 1 ? 's' : ''} could not be read.`
                : 'Console and dialer agree. The carrier looks good.',
    };
}
const EXTEN_FOR_TRANSFER = (state) => {
    const t = String(state.campaigns.find((c) => /^\d{3,}$/.test(String(c.xferTarget || '')))?.xferTarget || '');
    return t || '8200';
};
/** Reads the dialer's carrier and transfer route over AMI, so the console can copy them. Read-only. */
async function scanDialerSettings(state, ami = new ami_client_1.AsteriskAmiClient(state.vici)) {
    const peer = await ami.runCommand('sip show peer ai-bridge', 6000);
    if (!peer.ok) {
        return { readOk: false, readError: peer.message, changes: [], transferRoute: null, transferRouteNote: '', summary: `Could not read the dialer: ${peer.message}. Check the AMI port (5038) and secret, then try again.` };
    }
    const changes = [];
    const found = /Name\s*:\s*ai-bridge/i.test(peer.output);
    if (!found) {
        return { readOk: true, changes, transferRoute: null, transferRouteNote: '', summary: 'The dialer has no carrier called ai-bridge yet. Use "Paste into VICIdial" to add it first.' };
    }
    const addr = field(peer.output, 'Addr->IP').replace(/\s*\(.*$/, '');
    const m = addr.match(/^(.+):(\d{1,5})$/);
    if (m) {
        changes.push({ key: 'bridgeHost', label: 'Bridge host (where the dialer sends calls)', dialer: m[1], console: state.vici.bridgeHost, differs: m[1] !== state.vici.bridgeHost });
        changes.push({ key: 'sipPort', label: 'SIP port', dialer: m[2], console: String(state.vici.sipPort), differs: Number(m[2]) !== Number(state.vici.sipPort) });
    }
    const exten = EXTEN_FOR_TRANSFER(state);
    const dp = await ami.runCommand(`dialplan show ${exten}@default`, 6000);
    let transferRoute = null;
    let note = '';
    if (!dp.ok)
        note = `Could not read the transfer route ${exten}: ${dp.message}`;
    else {
        const line = dp.output.split(/\r?\n/).find((l) => /Dial\(\s*SIP\//i.test(l)) || '';
        const r = line.match(/Dial\(\s*SIP\/([^:/@)]+):(\d{1,5})\/([^,)\s]+)/i);
        if (r)
            transferRoute = { exten, host: r[1], port: Number(r[2]), number: r[3], line: line.trim().slice(0, 160) };
        else
            note = line ? `Route ${exten} exists but its Dial line is not in the form SIP/host:port/number: ${line.trim().slice(0, 120)}` : `The dialer has no route for extension ${exten}.`;
    }
    const diff = changes.filter((c) => c.differs);
    return {
        readOk: true,
        changes,
        transferRoute,
        transferRouteNote: note,
        summary: diff.length ? `The dialer differs from this console on ${diff.length} setting${diff.length > 1 ? 's' : ''}. Press Apply to copy them.` : 'This console already matches the dialer.',
    };
}
