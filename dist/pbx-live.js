"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetchPbxLive = fetchPbxLive;
const ami_client_1 = require("./ami-client");
/** "00:01:23" or "1:02:03:04" (Asterisk day-prefixed) to seconds. */
function parseDuration(raw) {
    const text = String(raw || '').trim();
    if (!text)
        return null;
    const parts = text.split(':').map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n)))
        return null;
    return parts.reduce((total, part) => total * 60 + part, 0);
}
/** "OK (12 ms)" / "UNREACHABLE" / "LAGGED (3012 ms)" to a status plus latency. */
function parsePeerStatus(raw) {
    const text = String(raw || '').trim();
    if (!text)
        return { status: 'UNKNOWN', latencyMs: null };
    const msMatch = /\((\d+)\s*ms\)/i.exec(text);
    const label = text.split('(')[0].trim().toUpperCase() || 'UNKNOWN';
    return { status: label, latencyMs: msMatch ? Number(msMatch[1]) : null };
}
function parseFields(raw) {
    const out = {};
    for (const line of String(raw || '').split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx <= 0)
            continue;
        out[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    return out;
}
/**
 * CoreStatus reports CoreStartupDate/CoreStartupTime (UTC on a default
 * install) but no uptime figure, so derive it. Anything implausible — a
 * negative age, or older than five years — is reported as unknown rather than
 * rendered as a misleading number.
 */
function parseUptime(raw) {
    const fields = parseFields(raw);
    const date = fields['corestartupdate'];
    const time = fields['corestartuptime'];
    if (!date || !time)
        return null;
    const startupMs = Date.parse(`${date}T${time}Z`);
    if (!Number.isFinite(startupMs))
        return null;
    const ageSec = Math.round((Date.now() - startupMs) / 1000);
    if (ageSec < 0 || ageSec > 5 * 365 * 24 * 3600)
        return null;
    return ageSec;
}
/** CoreStatus carries no version; CoreSettings returns AsteriskVersion. */
function parseVersion(raw) {
    const settings = parseFields(raw);
    const version = settings['asteriskversion'] || settings['amiversion'];
    return version && version !== '<unknown>' ? version : null;
}
function toChannel(map) {
    const name = map['calleridname'] && map['calleridname'] !== '<unknown>' ? map['calleridname'] : '';
    const num = map['calleridnum'] || '';
    return {
        channel: map['channel'] || '',
        callerId: name && num ? `${name} <${num}>` : name || num || '<unknown>',
        callerIdNum: num,
        state: map['state'] || '',
        application: map['application'] || '',
        data: map['data'] || '',
        durationSec: parseDuration(map['duration'] || ''),
        bridged: Boolean(map['bridgedchannel'] || map['bridgeduniqueid']),
    };
}
function toPeer(map) {
    const { status, latencyMs } = parsePeerStatus(map['status'] || '');
    return {
        name: map['objectname'] || map['peer'] || '',
        host: map['ipaddress'] || '',
        dynamic: String(map['dynamic'] || '').toLowerCase() === 'yes' || String(map['dynamic'] || '') === '1',
        status,
        latencyMs,
        type: map['chanobjecttype'] || '',
    };
}
async function fetchPbxLive(cfg) {
    const host = cfg.amiHost || '127.0.0.1';
    const port = Number(cfg.amiPort || 5038);
    const user = cfg.amiUser || 'cron';
    const client = new ami_client_1.AsteriskAmiClient(cfg);
    const started = Date.now();
    const base = {
        host,
        port,
        user,
        generatedAt: new Date().toISOString(),
        latencyMs: null,
        uptimeSec: null,
        version: null,
        summary: { channels: 0, bridgedChannels: 0, peers: 0, peersOnline: 0 },
        channels: [],
        peers: [],
    };
    const [channelsResult, peersResult, coreResult, settingsResult] = await Promise.all([
        client.collectEvents('CoreShowChannels', {}, { completionEvent: 'CoreShowChannelsComplete' }),
        client.collectEvents('SIPpeers', {}, { completionEvent: 'PeerlistComplete' }),
        client.executeAction('CoreStatus', {}, 4000),
        client.executeAction('CoreSettings', {}, 4000),
    ]);
    const latencyMs = Math.max(1, Date.now() - started);
    if (!channelsResult.ok && !peersResult.ok) {
        return {
            ...base,
            ok: false,
            latencyMs,
            error: channelsResult.message || peersResult.message || 'AMI request failed',
        };
    }
    const channels = channelsResult.events
        .filter((e) => (e['event'] || '').toLowerCase() === 'coreshowchannel')
        .map(toChannel)
        .sort((a, b) => (b.durationSec ?? 0) - (a.durationSec ?? 0));
    const peers = peersResult.events
        .filter((e) => (e['event'] || '').toLowerCase() === 'peerentry')
        .map(toPeer)
        .sort((a, b) => a.name.localeCompare(b.name));
    return {
        ...base,
        ok: true,
        latencyMs,
        uptimeSec: parseUptime(coreResult.raw),
        version: parseVersion(settingsResult.raw),
        summary: {
            channels: channels.length,
            bridgedChannels: channels.filter((c) => c.bridged).length,
            peers: peers.length,
            peersOnline: peers.filter((p) => p.status === 'OK').length,
        },
        channels,
        peers,
    };
}
