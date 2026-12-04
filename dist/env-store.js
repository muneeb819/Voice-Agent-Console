"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PROVIDER_PLACEHOLDER_KEYS = exports.MANAGED_SECRET_KEYS = void 0;
exports.sanitizeSecretValue = sanitizeSecretValue;
exports.loadEnv = loadEnv;
exports.getSecret = getSecret;
exports.maskSecret = maskSecret;
exports.resolveProviderPlaceholder = resolveProviderPlaceholder;
exports.interpolateProviderPlaceholders = interpolateProviderPlaceholders;
exports.getSecretsStatus = getSecretsStatus;
exports.updateSecrets = updateSecrets;
exports.verifyGeminiKey = verifyGeminiKey;
exports.geminiKeyAdvice = geminiKeyAdvice;
exports.verifyDeepgramConnection = verifyDeepgramConnection;
const dns_1 = __importDefault(require("dns"));
const fs_1 = __importDefault(require("fs"));
const net_1 = __importDefault(require("net"));
const path_1 = __importDefault(require("path"));
const dotenv_1 = __importDefault(require("dotenv"));
const ws_1 = __importDefault(require("ws"));
dns_1.default.setDefaultResultOrder('ipv4first');
if (typeof net_1.default.setDefaultAutoSelectFamily === 'function') {
    net_1.default.setDefaultAutoSelectFamily(false);
}
// Tests and isolated installations can point secret writes at a dedicated file.
const ENV_PATH = process.env.VAC_ENV_FILE
    ? path_1.default.resolve(process.env.VAC_ENV_FILE)
    : path_1.default.resolve(__dirname, '..', '.env');
exports.MANAGED_SECRET_KEYS = [
    'SPEECH_SERVICE_URL',
    'SPEECH_SERVICE_API_KEY',
    'ELEVENLABS_API_KEY',
    'CARTESIA_API_KEY',
    'OPENAI_API_KEY',
    'GROQ_API_KEY',
    'GEMINI_API_KEY',
    // Optional legacy/alternate engine: one Deepgram key covers Voice Agent listen,
    // think and speak. The default engine is the self-hosted speech service + Gemini.
    'DEEPGRAM_API_KEY',
    'VICI_API_PASS',
    'VICI_SIP_PASSWORD',
    'AMI_SECRET',
    'CUSTOM_WEBHOOK_SECRET',
    'ADMIN_PASSWORD',
    'BRIDGE_ALLOWED_IPS',
    'BRIDGE_LOG_RETENTION',
    'RDS_MSSQL_ENABLED',
    'RDS_MSSQL_HOST',
    'RDS_MSSQL_PORT',
    'RDS_MSSQL_DATABASE',
    'RDS_MSSQL_USER',
    'RDS_MSSQL_PASSWORD',
    'RDS_MSSQL_ENCRYPT',
    'RDS_MSSQL_TRUST_SERVER_CERT',
    'RDS_MSSQL_TABLE_PREFIX',
];
function sanitizeSecretValue(raw) {
    let clean = String(raw ?? '').trim();
    // Strip surrounding single/double quotes if pasted from .env or docs
    if ((clean.startsWith('"') && clean.endsWith('"')) ||
        (clean.startsWith("'") && clean.endsWith("'"))) {
        clean = clean.slice(1, -1).trim();
    }
    // Strip accidental "Token " or "Bearer " prefix if user copied header value
    clean = clean.replace(/^(Token|Bearer)\s+/i, '').trim();
    return clean;
}
function loadEnv() {
    if (fs_1.default.existsSync(ENV_PATH)) {
        dotenv_1.default.config({ path: ENV_PATH });
    }
}
function getSecret(key) {
    return sanitizeSecretValue(process.env[key] || '');
}
function maskSecret(val) {
    const clean = sanitizeSecretValue(val || '');
    if (!clean)
        return '';
    // Never reveal any characters of a stored secret. Some console views are
    // readable by viewer/operator accounts, so a partial mask would leak the
    // first and last four characters of ADMIN_PASSWORD and every provider key.
    return '••••••••';
}
/**
 * Secrets that may be interpolated into provider configuration (custom STT/TTS
 * endpoint, headers and extra JSON). Administrative and PBX credentials are
 * deliberately excluded: an authenticated operator can edit agent/provider
 * configuration, so allowing {{ADMIN_PASSWORD}}, {{VICI_API_PASS}} or
 * {{AMI_SECRET}} here would let them exfiltrate those secrets to a provider.
 */
exports.PROVIDER_PLACEHOLDER_KEYS = [
    'SPEECH_SERVICE_URL',
    'SPEECH_SERVICE_API_KEY',
    'ELEVENLABS_API_KEY',
    'CARTESIA_API_KEY',
    'OPENAI_API_KEY',
    'GROQ_API_KEY',
    'GEMINI_API_KEY',
];
const PROVIDER_PLACEHOLDER_ALIASES = {
    ELEVEN_KEY: 'ELEVENLABS_API_KEY',
    ELEVEN_LABS_API_KEY: 'ELEVENLABS_API_KEY',
    GROQ_KEY: 'GROQ_API_KEY',
    GOOGLE_API_KEY: 'GEMINI_API_KEY',
    CARTESIA_KEY: 'CARTESIA_API_KEY',
};
function resolveProviderPlaceholder(name) {
    const key = PROVIDER_PLACEHOLDER_ALIASES[name] || name;
    if (!exports.PROVIDER_PLACEHOLDER_KEYS.includes(key))
        return '';
    return getSecret(key);
}
/** Recursively resolves only provider-scoped {{PLACEHOLDER}} values. */
function interpolateProviderPlaceholders(value) {
    if (typeof value === 'string') {
        return value.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (_match, name) => resolveProviderPlaceholder(name));
    }
    if (Array.isArray(value))
        return value.map((entry) => interpolateProviderPlaceholders(entry));
    if (value && typeof value === 'object') {
        const out = {};
        for (const [key, entry] of Object.entries(value)) {
            out[key] = interpolateProviderPlaceholders(entry);
        }
        return out;
    }
    return value;
}
function getSecretsStatus() {
    loadEnv();
    const out = {};
    for (const key of exports.MANAGED_SECRET_KEYS) {
        const val = getSecret(key);
        out[key] = {
            configured: val.length > 0,
            masked: maskSecret(val),
        };
    }
    return out;
}
function updateSecrets(updates) {
    const content = fs_1.default.existsSync(ENV_PATH) ? fs_1.default.readFileSync(ENV_PATH, 'utf8') : '';
    const lines = content.split(/\r?\n/);
    const normalized = {};
    const formattedLines = {};
    // Validate the whole update before changing either the file or process.env.
    for (const key of exports.MANAGED_SECRET_KEYS) {
        if (updates[key] === undefined)
            continue;
        const raw = String(updates[key] ?? '');
        if (/[\r\n\0]/.test(raw))
            throw new Error(`${key} must not contain newlines or NUL characters`);
        const value = sanitizeSecretValue(raw);
        normalized[key] = value;
        // Select a form that the actual dotenv parser round-trips exactly. Quotes,
        // backslashes and # interact in non-obvious ways; reject combinations that
        // cannot be represented instead of silently saving a different secret.
        const candidates = value ? ["'", '`', '"'].map((q) => `${key}=${q}${value}${q}`) : [`${key}=`];
        const formatted = candidates.find((line) => dotenv_1.default.parse(line)[key] === value);
        if (!formatted)
            throw new Error(`${key} contains characters that cannot be stored safely`);
        formattedLines[key] = formatted;
    }
    for (const key of exports.MANAGED_SECRET_KEYS) {
        const formatted = formattedLines[key];
        if (formatted === undefined)
            continue;
        const regex = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
        const indexes = lines.map((line, index) => regex.test(line) ? index : -1).filter((index) => index >= 0);
        if (indexes.length) {
            lines[indexes[0]] = formatted;
            // A later duplicate would otherwise override the new value on restart.
            for (const index of indexes.slice(1).reverse())
                lines.splice(index, 1);
        }
        else
            lines.push(formatted);
    }
    // Do not expose newly written credentials to other local users, and do not
    // leave a partially written .env if the process is interrupted.
    const tmpPath = `${ENV_PATH}.tmp-${process.pid}-${Date.now()}`;
    try {
        fs_1.default.writeFileSync(tmpPath, lines.join('\n').replace(/\n+$/, '\n'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        fs_1.default.renameSync(tmpPath, ENV_PATH);
        fs_1.default.chmodSync(ENV_PATH, 0o600);
    }
    finally {
        try {
            fs_1.default.unlinkSync(tmpPath);
        }
        catch { }
    }
    for (const key of exports.MANAGED_SECRET_KEYS) {
        if (normalized[key] !== undefined)
            process.env[key] = normalized[key];
    }
}
/**
 * Asks Google whether a Gemini key is accepted (lists models, which costs nothing). A key Google refuses (400/401/403)
 * is reported at once, so a wrong paste is caught when it is saved instead of on the first call.
 */
async function verifyGeminiKey(explicitKey) {
    const apiKey = sanitizeSecretValue(explicitKey ?? getSecret('GEMINI_API_KEY'));
    if (!apiKey)
        return { ok: false, reached: false, error: 'GEMINI_API_KEY is empty' };
    try {
        const res = await fetch('https://generativelanguage.googleapis.com/v1beta/openai/models', {
            headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(10000),
        });
        if (res.ok)
            return { ok: true, reached: true, status: res.status };
        if ([400, 401, 403].includes(res.status)) {
            return { ok: false, reached: true, status: res.status, error: geminiKeyAdvice(apiKey) };
        }
        return { ok: false, reached: true, status: res.status, error: `Google answered HTTP ${res.status}.` };
    }
    catch (err) {
        return { ok: false, reached: false, error: `Could not reach Google to check the key: ${err?.message || 'network error'}` };
    }
}
/** Plain-words explanation for a Gemini key Google refused. */
function geminiKeyAdvice(apiKey) {
    const key = sanitizeSecretValue(apiKey);
    if (key && !/^AIza[0-9A-Za-z_-]{30,}$/.test(key)) {
        return 'Google rejected this Gemini key, and it does not look like one (Gemini keys start with "AIza" and have no spaces). Copy the key again from aistudio.google.com/apikey.';
    }
    return 'Google rejected this Gemini key. Check it is the key from aistudio.google.com/apikey, that it is not deleted or restricted, and that the Gemini API is enabled for its project.';
}
/**
 * Verifies DEEPGRAM_API_KEY against:
 * 1) Authenticated REST `/v1/projects` (catches 401 invalid keys immediately; accepts 403 scoped keys)
 * 2) Live TTS `/v2/speak` synthesis
 * 3) Live Voice Agent WebSocket `wss://agent.deepgram.com/v1/agent/converse` (`Welcome` -> `Settings` -> `SettingsApplied`)
 */
async function verifyDeepgramConnection(explicitKey) {
    const apiKey = sanitizeSecretValue(explicitKey ?? getSecret('DEEPGRAM_API_KEY'));
    if (!apiKey) {
        const skipped = { ok: false, error: 'Skipped (no key)' };
        return {
            ok: false,
            restAuth: { ok: false, error: 'DEEPGRAM_API_KEY is empty' },
            ttsSpeak: skipped,
            voiceAgentWs: skipped,
            agentWebSocket: skipped,
        };
    }
    const result = {
        ok: false,
        restAuth: { ok: false },
        ttsSpeak: { ok: false },
        voiceAgentWs: { ok: false },
        agentWebSocket: { ok: false },
    };
    // 1. Authenticated REST check (/v1/projects)
    try {
        const res = await fetch('https://api.deepgram.com/v1/projects', {
            headers: { Authorization: `Token ${apiKey}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(10000),
        });
        if (res.status === 401) {
            const txt = await res.text();
            result.restAuth = {
                ok: false,
                status: 401,
                error: `HTTP 401: ${txt.slice(0, 180)}`,
            };
            return result;
        }
        else if (res.status === 403) {
            // Valid key with restricted scopes (e.g. Usage/Voice Agent without projects:read)
            result.restAuth = { ok: true, status: 200, projectName: 'Scoped Key (Valid Auth)' };
        }
        else if (!res.ok) {
            const txt = await res.text();
            result.restAuth = {
                ok: false,
                status: res.status,
                error: `HTTP ${res.status}: ${txt.slice(0, 180)}`,
            };
            return result;
        }
        else {
            const data = await res.json();
            const firstProj = Array.isArray(data?.projects) ? data.projects[0]?.name : undefined;
            result.restAuth = { ok: true, status: 200, projectName: firstProj || 'Verified' };
        }
    }
    catch (err) {
        result.restAuth = { ok: false, error: err?.message || 'Network error reaching api.deepgram.com' };
        return result;
    }
    // 2. TTS synthesis check (/v2/speak)
    try {
        const ttsRes = await fetch('https://api.deepgram.com/v2/speak?model=flux-haley-en&encoding=mp3', {
            method: 'POST',
            headers: {
                Authorization: `Token ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ text: 'Connection verified.' }),
            signal: AbortSignal.timeout(10000),
        });
        if (!ttsRes.ok) {
            const txt = await ttsRes.text();
            result.ttsSpeak = { ok: false, status: ttsRes.status, error: `HTTP ${ttsRes.status}: ${txt.slice(0, 180)}` };
        }
        else {
            const buf = await ttsRes.arrayBuffer();
            result.ttsSpeak = { ok: true, status: 200, bytes: buf.byteLength };
        }
    }
    catch (err) {
        result.ttsSpeak = { ok: false, error: err?.message || 'TTS request failed' };
    }
    // 3. Voice Agent WebSocket handshake check
    const agentUrl = (process.env.DEEPGRAM_AGENT_URL || '').trim() || 'wss://agent.deepgram.com/v1/agent/converse';
    const wsStartedAt = Date.now();
    const wsCheck = await new Promise((resolve) => {
        let settled = false;
        let requestId = '';
        const done = (val) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            try {
                ws.close(1000, 'diagnostic_done');
            }
            catch { }
            resolve(val);
        };
        const ws = new ws_1.default(agentUrl, {
            headers: { Authorization: `Token ${apiKey}` },
            family: 4,
        });
        const timer = setTimeout(() => {
            done({ ok: false, error: 'Timed out waiting for Welcome / SettingsApplied from agent.deepgram.com' });
        }, 9000);
        ws.on('unexpected-response', (_req, res) => {
            let body = '';
            res.on('data', (chunk) => {
                body += chunk.toString();
            });
            res.on('end', () => {
                const dgErr = res.headers['dg-error'] ? ` (${res.headers['dg-error']})` : '';
                done({
                    ok: false,
                    error: `HTTP ${res.statusCode}${dgErr}: ${body.slice(0, 200) || 'WebSocket upgrade rejected'}`,
                });
            });
        });
        ws.on('message', (raw, isBinary) => {
            if (isBinary)
                return;
            try {
                const msg = JSON.parse(raw.toString());
                if (msg.type === 'Welcome') {
                    requestId = msg.request_id || '';
                    ws.send(JSON.stringify({
                        type: 'Settings',
                        audio: {
                            input: { encoding: 'linear16', sample_rate: 16000 },
                            output: { encoding: 'linear16', sample_rate: 24000, container: 'none' },
                        },
                        agent: {
                            listen: { provider: { type: 'deepgram', model: 'nova-3' } },
                            think: {
                                provider: { type: 'open_ai', model: 'gpt-4o-mini', temperature: 0.7 },
                                prompt: 'Diagnostic ping.',
                            },
                            speak: { provider: { type: 'deepgram', version: 'v2', model: 'flux-kit-en' } },
                        },
                    }));
                }
                else if (msg.type === 'SettingsApplied') {
                    done({ ok: true, latencyMs: Math.max(1, Date.now() - wsStartedAt), requestId });
                }
                else if (msg.type === 'Error') {
                    done({ ok: false, error: `${msg.code || 'Error'}: ${msg.description || JSON.stringify(msg)}` });
                }
            }
            catch { }
        });
        ws.on('error', (err) => {
            done({ ok: false, error: err.message });
        });
        ws.on('close', (code, reason) => {
            if (!settled) {
                done({ ok: false, error: `WebSocket closed early (${code} ${reason.toString()})` });
            }
        });
    });
    result.voiceAgentWs = wsCheck;
    result.agentWebSocket = wsCheck;
    result.ok = result.restAuth.ok && result.ttsSpeak.ok && result.voiceAgentWs.ok;
    return result;
}
