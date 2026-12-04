"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PLAYBOOKS = void 0;
exports.listPlaybooks = listPlaybooks;
/**
 * Built-in playbooks for the CTO Assistant ("skills"). Plain text, read-only knowledge about this console.
 * They describe where to look and what the owner runs; nothing here executes anything.
 */
exports.PLAYBOOKS = {
    'transfer-failure': {
        title: 'Bot answers but the transfer to the closer fails',
        body: `1. Read the newest "transfer" alert: it keeps the real VICIdial error text. 
2. "no live call"/agent not in call: the remote agent (9003-9010) was not on the call when the console asked. The console already retries once with a fresh agent status.
3. Auth/permission error: VICI API user/pass wrong or the API user lacks agent API rights.
4. Ingroup target: AMI Redirect is skipped for in-group targets; only the dialer agent API can do it.
5. If extension 8200 is the target: on dialer A, 8200 must Dial(SIP/<closer-host>:7788/<number>). Check with Import from dialer (Vici Bridge page) -> "transfer route".
6. Closer unreachable: SIP OPTIONS to the closer host:7788 fails in Pre-deployment test hop "closer".
Fix owner-side, then run Pre-deployment test; a real call is the only final proof.`,
    },
    'no-inbound-calls': {
        title: 'Bots do not receive calls',
        body: `Path: customer -> dialer A -> carrier AIBRIDGE (_8800.) -> console SIP bridge (UDP 5062) -> bot.
Check in order: bridge listening (snapshot bridge.sipListening); AWS security group allows UDP 5062 from the dialer IP; BRIDGE_ALLOWED_IPS includes the dialer; dialer carrier entry points at the console public IP:5062 (Vici Bridge page shows the generated carrier sheet; Import from dialer shows differences); the bot's campaign has an agent assigned and is call-ready.`,
    },
    'ami-5038': {
        title: 'AMI / dialer control panel problems',
        body: `The console talks to the dialer's AMI on TCP 5038 (saved port 7788 is wrong for AMI). Needs amiHost, amiPort 5038, amiUser and AMI_SECRET. Firewall on the dialer must allow the console IP. Import from dialer and the path probes fail with a clear hop if AMI login fails.`,
    },
    'audio-quality': {
        title: 'Choppy, delayed or silent audio',
        body: `Bridge audio is G.711 mu-law over RTP (UDP). Suspect: RTP port range blocked by the AWS security group, high latency to the STT/LLM/TTS provider (see telemetry TTFB), CPU saturation on the instance, or provider rate limits. Do not suggest blocking work in the audio path or restarting during live calls.`,
    },
    'daily-vitals': {
        title: 'Day-start vital checks (run when the owner asks)',
        body: `When the owner says "vitals", "day start check" or similar: call get_vitals, then report every line as PASS / FAIL / UNKNOWN with the fix for each FAIL. Order: 1 bridge listening, 2 active calls (do not advise restarts if >0), 3 dialer API + AMI settings (AMI port must be 5038), 4 secrets set (Gemini key, speech service, AMI, VICI API), 5 campaigns call-ready with a transfer target, 6 unacknowledged alerts, 7 recent calls and transfers. UNKNOWN items (dialer reachable, closer reachable on 142.132.249.30:7788) need the owner to press Pre-deployment test on the Vici Bridge page; never mark them PASS yourself. Finish with one line: READY, NOT READY (list blockers), or PARTIAL (unknowns remain).`,
    },
    'console-map': {
        title: 'Whole-system map (call flow, hosts, ports)',
        body: `Hosts: dialer A VICIdial 5.9.21.61 (AMI TCP 5038; bots are remote agents 9003-9010); console 54.79.152.235 (web via Nginx 533 -> app 534; SIP bridge UDP 5062; AudioSocket TCP 9092; systemd voice-agent-bridge; SQLite WAL); closers B 142.132.249.30 (SIP port 7788).
Flow: customer -> A -> carrier AIBRIDGE (_8800.) -> console SIP bridge 5062 -> bot (STT -> LLM -> TTS) -> transfer: console asks A's agent API (ra_call_control EXTENSIONTRANSFER) to send to ext 8200 -> A Dial(SIP/142.132.249.30:7788/<closer number>) -> closer. Fallbacks: AMI Redirect (not for in-group), then SIP REFER. Failed transfer = alert with the real error text.
Console areas: Agents, Plug-ins (providers), Campaigns (xfer targets), Voice Lab, Live Bot, Vici Bridge (Import from dialer, Pre-deployment test, carrier sheet, CDRs), Wallboard, Reports, Export, API Keys, Alerts.`,
    },
    'deploy-checklist': {
        title: 'Safe deployment',
        body: `Owner runs on the server: bash ~/Voice-Agent-Console/deploy/update-vac.sh (never during live calls). Before: confirm active calls = 0 in the snapshot, take a backup of /opt/voice-agent-console data and .env. After: check bridge listening, run Pre-deployment test, place one supervised test call. Rollback = redeploy the previous commit.`,
    },
    'data-retention': {
        title: 'Database and retention',
        body: `SQLite (WAL) stores state, CDRs and simulator logs; retention keeps recent CDRs (200) and simulator logs (100) by default. Back up console.sqlite together with its -wal/-shm files, or use the console Export. Never delete the data directory on a running service.`,
    },
};
function listPlaybooks() {
    return Object.entries(exports.PLAYBOOKS).map(([id, p]) => ({ id, title: p.title }));
}
