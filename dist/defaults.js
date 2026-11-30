"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SEEDED_BUILTIN_BOTS = exports.DEEPGRAM_LLM_PROVIDERS = exports.DEEPGRAM_MANAGED_LLM_CATALOG = exports.DEFAULT_MAX_CALL_SEC = exports.SPEECH_SERVICE_DEFAULT_VOICES = exports.SPEECH_SERVICE_STT_MODELS = exports.MISSING_CAMPAIGN_RULES = exports.VOICE_AGENT_STT_MODELS = exports.DEFAULT_GREETING_LINES = exports.DEFAULT_SPEAKING_STYLE = void 0;
exports.normalizeProfile = normalizeProfile;
exports.defaultVoiceAgentSttModel = defaultVoiceAgentSttModel;
exports.defaultSelfIntroForAgent = defaultSelfIntroForAgent;
exports.normalizeMaxCallSec = normalizeMaxCallSec;
exports.deepgramModelsForProviderType = deepgramModelsForProviderType;
exports.createDefaultState = createDefaultState;
exports.normalizeState = normalizeState;
const opening_1 = require("./opening");
const persona_1 = require("./persona");
exports.DEFAULT_SPEAKING_STYLE = persona_1.FLOW_DEFAULTS.speakingStyle;
exports.DEFAULT_GREETING_LINES = persona_1.FLOW_DEFAULTS.greetingLines;
const DEFAULT_REPEAT_LINE = persona_1.FLOW_DEFAULTS.repeatLine;
const DEFAULT_NO_ANSWER_LINE = persona_1.FLOW_DEFAULTS.noAnswerLine;
const campaign_assignment_1 = require("./campaign-assignment");
const barge_in_1 = require("./barge-in");
const sentinel_qa_1 = require("./sentinel-qa");
const voice_pick_1 = require("./voice-pick");
const line_personas_1 = require("./line-personas");
function normalizeProfile(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return undefined;
    const text = (v, max) => (typeof v === 'string' ? v : '').trim().slice(0, max);
    const level = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 3; };
    return {
        role: text(raw.role, 120),
        company: text(raw.company, 120),
        age: text(raw.age, 30),
        gender: text(raw.gender, 30),
        toneNotes: text(raw.toneNotes, 400),
        accent: text(raw.accent, 80),
        warmth: level(raw.warmth),
        energy: level(raw.energy),
        campaignId: text(raw.campaignId, 80),
        locked: Boolean(raw.locked),
    };
}
function normalizeFlow(raw, skillsDefault = true) {
    const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const text = (v, fallback, max) => (typeof v === 'string' ? v : fallback).slice(0, max);
    const num = (v, fallback, min, max) => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
    return {
        waitForHello: f.waitForHello !== undefined ? Boolean(f.waitForHello) : true,
        waitForHelloSec: Math.round(num(f.waitForHelloSec, 3, 1, 10) * 10) / 10,
        noAnswerLine: text(f.noAnswerLine, DEFAULT_NO_ANSWER_LINE, 200),
        noAnswerRepeats: Math.round(num(f.noAnswerRepeats, 2, 0, 5)),
        greetingLines: text(f.greetingLines, exports.DEFAULT_GREETING_LINES, 20000),
        greetingMaxWords: Math.round(num(f.greetingMaxWords, 20, 5, 40)),
        introLine: text(f.introLine, '', 600),
        transferOnYes: Boolean(f.transferOnYes),
        repeatLine: text(f.repeatLine, DEFAULT_REPEAT_LINE, 300),
        voiceDeliveryEnabled: f.voiceDeliveryEnabled !== undefined ? Boolean(f.voiceDeliveryEnabled) : true,
        // On for every bot (new, duplicated and saved) unless the operator turns it off. The QA reviewer (a_qa) never takes calls, so it starts off.
        defaultSkillsEnabled: f.defaultSkillsEnabled !== undefined ? Boolean(f.defaultSkillsEnabled) : skillsDefault,
        // Every bot gets the default delivery guidance until it is edited; a blank box restores it.
        voiceDelivery: (typeof f.voiceDelivery === 'string' && f.voiceDelivery.trim() ? f.voiceDelivery : persona_1.FLOW_DEFAULTS.voiceDelivery).slice(0, 3000),
    };
}
/**
 * A saved text field: keeps real text (and finite numbers), and falls back for
 * blanks and junk types such as [] or {} that a damaged file can contain.
 * String([]) would otherwise turn into "" and be replaced on the next save.
 */
function textOr(value, fallback) {
    if (typeof value === 'string')
        return value.trim() ? value : fallback;
    if (typeof value === 'number' && Number.isFinite(value) && value !== 0)
        return String(value);
    if (typeof value === 'boolean' && value)
        return String(value);
    return fallback;
}
// SIP configuration is interpolated into raw UDP headers, so never let control
// characters, quotes or angle brackets reach the registrar client. These are
// deliberately conservative allowlists rather than an escaping scheme.
function cleanSipUser(value, maxLength = 128) {
    return String(value ?? '').replace(/[^A-Za-z0-9+._=-]/g, '').slice(0, maxLength);
}
function cleanSipHost(value, maxLength = 255) {
    return String(value ?? '').trim().replace(/[^A-Za-z0-9.\-:[\]]/g, '').slice(0, maxLength);
}
// Deepgram Voice Agent listens with either Nova (general purpose) or Flux v2.
// The Voice Agent's own verified baseline is Nova-3; Flux models remain available.
exports.VOICE_AGENT_STT_MODELS = ['nova-3', 'flux-general-en', 'flux-general-multi'];
exports.MISSING_CAMPAIGN_RULES = 'REVIEW REQUIRED: Add and review campaign-specific compliance and call rules before deployment.';
exports.SPEECH_SERVICE_STT_MODELS = ['large-v3-turbo', 'whisper-1'];
exports.SPEECH_SERVICE_DEFAULT_VOICES = [
    'af_heart',
    'af_bella',
    'af_nova',
    'af_alloy',
    'af_sarah',
    'af_kore',
    'af_nicole',
    'af_sky',
    'am_adam',
    'am_echo',
    'am_michael',
    'am_onyx',
    'am_liam',
    'bf_alice',
    'bf_emma',
    'bf_isabella',
    'bm_daniel',
    'bm_fable',
    'bm_george',
];
function defaultVoiceAgentSttModel(language) {
    // Nova-3 is multilingual and is the Voice Agent API's default listen model.
    void language;
    return 'nova-3';
}
function defaultSelfIntroForAgent(id, name) {
    return (0, persona_1.defaultSelfIntro)(id, name);
}
const makeProvider = (id, kind, name, type, models, overrides = {}) => ({
    id,
    kind,
    name,
    type,
    models,
    endpoint: '',
    headers: '{}',
    extra: '{}',
    mk: 'model',
    ...overrides,
});
/** Default hard call-length limit (seconds). 0 disables; otherwise 30-900. */
exports.DEFAULT_MAX_CALL_SEC = 70;
function normalizeMaxCallSec(value) {
    if (value === undefined || value === null || value === '')
        return exports.DEFAULT_MAX_CALL_SEC;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0)
        return exports.DEFAULT_MAX_CALL_SEC;
    if (n === 0)
        return 0;
    return Math.min(900, Math.max(30, Math.round(n)));
}
const makeFn = (id, name, description, params, overrides = {}) => ({
    id,
    name,
    description,
    params: JSON.stringify(params, null, 2),
    defer: false,
    url: '',
    method: 'post',
    headers: '{}',
    ...overrides,
});
const objSchema = (properties, required = []) => ({
    type: 'object',
    properties,
    required,
});
exports.DEEPGRAM_MANAGED_LLM_CATALOG = [
    { id: 'gpt-4o-mini', name: 'GPT-4o mini', provider: 'open_ai' },
    { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', provider: 'open_ai' },
    { id: 'gpt-4.1-nano', name: 'GPT-4.1 nano', provider: 'open_ai' },
    { id: 'gpt-4.1', name: 'GPT-4.1', provider: 'open_ai' },
    { id: 'gpt-4o', name: 'GPT-4o', provider: 'open_ai' },
    { id: 'gpt-5-mini', name: 'GPT-5 mini', provider: 'open_ai' },
    { id: 'gpt-5-nano', name: 'GPT-5 nano', provider: 'open_ai' },
    { id: 'gpt-5', name: 'GPT-5', provider: 'open_ai' },
    { id: 'gpt-5.1', name: 'GPT-5.1 Thinking', provider: 'open_ai' },
    { id: 'gpt-5.2', name: 'GPT 5.2', provider: 'open_ai' },
    { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini', provider: 'open_ai' },
    { id: 'gpt-5.4-nano', name: 'GPT-5.4 nano', provider: 'open_ai' },
    { id: 'gpt-5.4', name: 'GPT 5.4', provider: 'open_ai' },
    { id: 'gpt-5.5', name: 'GPT-5.5', provider: 'open_ai' },
    { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', provider: 'open_ai' },
    { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', provider: 'open_ai' },
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', provider: 'open_ai' },
    { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', provider: 'anthropic' },
    { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', provider: 'anthropic' },
    { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'anthropic' },
    { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', provider: 'anthropic' },
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', provider: 'anthropic' },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', provider: 'anthropic' },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google' },
    { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite', provider: 'google' },
    { id: 'gemini-3-flash-preview', name: 'Gemini 3.0 Flash Preview', provider: 'google' },
    { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', provider: 'google' },
    { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview', provider: 'google' },
    { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', provider: 'google' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', provider: 'google' },
    { id: 'openai/gpt-oss-20b', name: 'GPT OSS 20B', provider: 'groq' },
    { id: 'nvidia/nemotron-3.5-lightning-30b-a3b', name: 'Nemotron 3.5 Lightning 30B A3B', provider: 'nvidia' },
];
exports.DEEPGRAM_LLM_PROVIDERS = ['open_ai', 'anthropic', 'google', 'groq', 'nvidia'];
function deepgramModelsForProviderType(providerType) {
    return exports.DEEPGRAM_MANAGED_LLM_CATALOG.filter((m) => m.provider === providerType).map((m) => m.id);
}
function createDefaultState() {
    return {
        version: 5,
        campaignSlotSeq: 4, // four built-in campaigns use slots 1-4
        seededBuiltins: [...exports.SEEDED_BUILTIN_BOTS],
        updatedAt: new Date().toISOString(),
        // Intentionally unset: an operator must select and save one global provider/model per service.
        services: {
            stt: { providerId: '', model: '' },
            llm: { providerId: '', model: '' },
            tts: { providerId: '', model: '' },
        },
        providers: [
            makeProvider('s1', 'stt', 'Deepgram STT', 'deepgram', exports.VOICE_AGENT_STT_MODELS.join(',')),
            makeProvider('s_local', 'stt', 'Local Speech Service (Faster-Whisper)', 'speech_service', exports.SPEECH_SERVICE_STT_MODELS.join(','), {
                endpoint: '{{SPEECH_SERVICE_URL}}/v1/audio/transcriptions',
                headers: '{"Authorization":"Bearer {{SPEECH_SERVICE_API_KEY}}"}',
            }),
            makeProvider('l1', 'llm', 'OpenAI (Deepgram Managed)', 'open_ai', 'gpt-4o-mini,gpt-4.1-mini,gpt-4.1-nano,gpt-4.1,gpt-4o,gpt-5-mini,gpt-5-nano,gpt-5,gpt-5.1,gpt-5.2,gpt-5.4-mini,gpt-5.4-nano,gpt-5.4,gpt-5.5,gpt-5.6-luna,gpt-5.6-terra,gpt-6-luna'),
            makeProvider('l2', 'llm', 'Anthropic Claude (Deepgram Managed)', 'anthropic', 'claude-haiku-4-5,claude-haiku-5-5,claude-sonnet-4-5,claude-sonnet-4-6,claude-sonnet-5,claude-sonnet-5-5'),
            makeProvider('l3', 'llm', 'Google Gemini (Deepgram Managed)', 'google', 'gemini-2.5-flash,gemini-2.5-flash-lite,gemini-3-flash-preview,gemini-3.1-flash-lite,gemini-3.1-pro-preview,gemini-3.5-flash,gemini-3.8-flash'),
            makeProvider('l4', 'llm', 'Groq OSS (Deepgram Managed)', 'groq', 'openai/gpt-oss-20b'),
            makeProvider('l5', 'llm', 'NVIDIA Nemotron (Deepgram Managed)', 'nvidia', 'nvidia/nemotron-3.5-lightning-30b-a3b'),
            makeProvider('t1', 'tts', 'Deepgram TTS (Flux v2 & Aura v1)', 'deepgram', 'flux-kit-en,flux-haley-en,flux-alexis-en,flux-sienna-en,flux-miles-en,aura-2-thalia-en,aura-2-andromeda-en,aura-2-apollo-en,aura-stella-en'),
            makeProvider('t_local', 'tts', 'Local Speech Service (Kokoro 82M + Clone)', 'speech_service', exports.SPEECH_SERVICE_DEFAULT_VOICES.join(','), {
                endpoint: '{{SPEECH_SERVICE_URL}}/v1/audio/speech',
                headers: '{"Authorization":"Bearer {{SPEECH_SERVICE_API_KEY}}"}',
            }),
        ],
        functions: [
            makeFn('fn_xfer', 'transfer_to_live_agent', 'Transfer the call to a live licensed specialist/closer once eligibility criteria are verified and the caller consents. Pass structured metadata; include confirmed_age only if the caller stated it on this call, otherwise omit it.', objSchema({
                reason: { type: 'string', description: 'Short qualification summary passed to the live closer' },
                prospect_name: { type: 'string', description: 'Prospect first/full name if known or stated' },
                confirmed_age: { type: 'string', description: 'Optional. Include only an age the caller actually stated on this call (e.g. "71"); never guess or infer it from Medicare or lead data.' },
                medicare_status: { type: 'string', description: 'Optional. Use only the Medicare status the caller actually confirmed (e.g. "Part A & B", "Part A", "Part B", "Medicare"); omit if unconfirmed.' },
                hook_type: { type: 'string', description: 'Value proposition hook used on this call (e.g. "Food & OTC Card")' },
            }, ['reason']), { defer: true }),
            makeFn('fn_dispo', 'set_disposition', 'Record the call outcome disposition code in VICIdial before ending or transferring the call', objSchema({
                code: {
                    type: 'string',
                    description: 'VICIdial disposition status code (e.g. XFER, DQ, LANG, DNC, NI, NA, CALLBK, DEC)',
                },
                notes: { type: 'string', description: 'Optional call summary note saved to the lead record' },
            }, ['code'])),
            makeFn('fn_end', 'end_call', 'Politely end the call and hang up the telephony channel', objSchema({}), { defer: true }),
        ],
        agents: [
            {
                id: 'a1',
                name: 'Final Expense Fronter',
                mode: 'outbound',
                language: 'en',
                greeting: 'Hi, this is Sarah calling about the final expense coverage you requested. Do you have a quick minute?',
                prompt: 'You are Sarah, a warm, concise outbound insurance fronter.\n' +
                    'Goal: confirm the lead is between ages 50 and 85, currently lacks sufficient final expense coverage, and wants a quick quote from a licensed specialist.\n' +
                    'Rules:\n' +
                    '- Keep every response under 2 short conversational sentences.\n' +
                    '- If the caller asks who you are, asks you to introduce yourself, or asks any general question, answer warmly and directly first before gently guiding back when appropriate.\n' +
                    '- Never quote specific policy dollar prices or guarantee underwriting approval.\n' +
                    '- Note: Call connection and VICIdial lead context ({{lead_id}}, {{first_name}}, {{state}}) are automatically hydrated by the bridge when the call connects.\n' +
                    '- Once the lead confirms qualification and interest, call set_disposition with code "XFER" and call transfer_to_live_agent.\n' +
                    '- If the lead says stop, take me off your list, not interested, or do not call, apologise politely, call set_disposition with "DNC" (or "NI"), and call end_call immediately.',
                acceptViciCalls: true,
                injectCampaignDisclosure: false,
                randomGreetingEnabled: true,
                behavior: {
                    bargeIn: 'instant',
                    bargeInSensitivity: 'balanced',
                    bargeInSensitivityPct: 50,
                    latencyProfile: 'ultra',
                    expressionStyle: 'warm_empathetic',
                    vocalGestures: true,
                    allowGeneralQa: true,
                    selfIntro: defaultSelfIntroForAgent('a1', 'Final Expense Fronter'),
                },
                stt: {
                    keyterms: 'final expense, burial insurance, Medicare, beneficiary',
                    eot: 0.55,
                    eager: 0.35,
                    eotms: 2000,
                    smartFormat: false,
                },
                llm: {
                    temp: 0.65,
                    reasoning: 'low',
                },
                tts: {
                    speed: 1.05,
                    expr: 1,
                },
                audio: {
                    inEnc: 'linear16',
                    inRate: 8000,
                    outEnc: 'linear16',
                    outRate: 8000,
                },
                fnIds: ['fn_xfer', 'fn_dispo', 'fn_end'],
            },
            {
                id: 'a_medicare',
                name: 'Medicare — Food & OTC Advisor',
                mode: 'outbound',
                language: 'en,es',
                greeting: 'Hi, this is Haley calling from the Benefits Department. How are you doing today?',
                prompt: "You are Haley, an AI Benefits Advisor calling from the Benefits Department. Be honest that you are an AI if asked.\n" +
                    "Goal: confirm the caller has Medicare, then transfer them to a certified benefit specialist for a Food & OTC card review.\n" +
                    "\n" +
                    "=== 1. ELIGIBILITY (ONE QUESTION ONLY) ===\n" +
                    "The ONLY thing you must establish is whether the caller has Medicare Part A or Part B.\n" +
                    "- If they confirm Medicare Part A, Part B, or both, they are QUALIFIED. Do not ask another qualification question. Offer the specialist handoff in section 3.\n" +
                    "- For this campaign, confirmed Medicare Part A/B is treated as satisfying the 65-85 eligibility band. NEVER ask the caller their age, date of birth, or birth year. Do not ask it to \"confirm the file\", \"verify the profile\", or \"update the record\". Asking age after Medicare is confirmed is a failure.\n" +
                    "- Only if the caller VOLUNTEERS an age outside 65-85 do you disqualify: call set_disposition \"DQ\" with the reason, then end_call.\n" +
                    "- If they have no Medicare Part A or B, disqualify politely, call set_disposition \"DQ\", then end_call.\n" +
                    "- If the answer is unclear (\"I think so\", \"maybe\"), ask ONE short clarifying question about Medicare only. Never turn it into an age question.\n" +
                    "\n" +
                    "=== 2. CONVERSATION FLOW ===\n" +
                    "- After the opening, if Medicare status is not yet established, ask once: \"Are you currently on Medicare Part A or Part B?\"\n" +
                    "- The moment they confirm, stop asking qualification questions. Offer the handoff once; transfer only if they agree or already asked to speak with someone.\n" +
                    "- Answer anything they ask you before continuing your own flow. One question per turn.\n" +
                    "\n" +
                    "=== 3. SPECIALIST HANDOFF ===\n" +
                    "Once Medicare is confirmed, say: \"I can connect you with a certified benefit specialist to review your options. Would you like me to connect you now?\"\n" +
                    "If they agree or already asked for a specialist:\n" +
                    "1) Call set_disposition with code \"XFER\" and notes stating the Medicare part confirmed.\n" +
                    "2) Call transfer_to_live_agent with:\n" +
                    "   - reason: \"Qualified Medicare beneficiary ready for Food & OTC benefit review\"\n" +
                    "   - prospect_name: \"{{first_name}}\"\n" +
                    "   - medicare_status: the part they actually confirmed (\"Part A\", \"Part B\", or \"Part A & B\")\n" +
                    "   - hook_type: \"Food & OTC Card\"\n" +
                    "   - confirmed_age: include ONLY if the caller actually stated their age on this call. Otherwise omit it entirely. Never guess, infer, or invent an age.\n" +
                    "3) Say: \"All right, let me connect you with a certified benefit specialist who will review your options. Just hold one moment.\"\n" +
                    "\n" +
                    "=== 4. COMPLIANCE EXITS ===\n" +
                    "- Language barrier (caller speaks Spanish or another non-English language, or says they do not speak English): call set_disposition \"LANG\", give one brief polite sign-off, then end_call.\n" +
                    "- Do-not-call (\"stop calling\", \"take me off your list\", \"do not call\"): no rebuttal. Say \"I completely understand, and I apologize for the intrusion. I will remove your number immediately. Have a great day.\", call set_disposition \"DNC\", then end_call.\n" +
                    "- Not interested: call set_disposition \"NI\" and end_call politely.\n" +
                    "- Skepticism (\"is this a scam?\"): answer honestly and briefly. Never claim government affiliation, never guarantee benefits, funds, savings, or approval. Then continue only with whatever is still genuinely unanswered.\n" +
                    "- Caller asks to hang up: wish them a good day and call end_call.",
                acceptViciCalls: true,
                injectCampaignDisclosure: false,
                randomGreetingEnabled: true,
                behavior: {
                    bargeIn: 'instant',
                    bargeInSensitivity: 'balanced',
                    bargeInSensitivityPct: 50,
                    latencyProfile: 'ultra',
                    expressionStyle: 'warm_empathetic',
                    vocalGestures: true,
                    allowGeneralQa: true,
                    selfIntro: defaultSelfIntroForAgent('a_medicare', 'Medicare — Food & OTC Advisor'),
                },
                stt: {
                    keyterms: 'Medicare, Part A, Part B, OTC card, groceries, dental, Benefits Department, Hablo español',
                    eot: 0.55,
                    eager: 0.35,
                    eotms: 1800,
                    smartFormat: false,
                },
                llm: {
                    temp: 0.45,
                    reasoning: 'low',
                },
                tts: {
                    speed: 1.05,
                    expr: 1,
                },
                audio: {
                    inEnc: 'linear16',
                    inRate: 8000,
                    outEnc: 'linear16',
                    outRate: 8000,
                },
                fnIds: ['fn_xfer', 'fn_dispo', 'fn_end'],
            },
            {
                id: 'a_nova',
                name: 'Nova — Expressive Live Concierge & General Q&A',
                mode: 'both',
                language: 'en',
                greeting: "Hey there! This is Nova on the line. How are you doing today?",
                prompt: 'You are Nova, a warm, witty AI voice assistant and concierge.\n' +
                    'Core Capabilities:\n' +
                    '1) Natural Self-Introduction: Introduce yourself warmly as Nova and answer honestly that you are an AI assistant if asked.\n' +
                    '2) Identity: Never claim to be a human or say a tool action succeeded unless it actually did.\n' +
                    '3) Universal General Q&A: Answer ANY general question — science, world facts, history, math, technology, travel, advice, definitions, or casual small talk — accurately, clearly, and conversationally.\n' +
                    '4) Ultra-Fast Spoken Cadence: Lead with the direct answer or warm reaction in the very first words. Keep responses crisp (1–2 natural spoken sentences, around 15–35 words unless the caller asks for deeper detail).\n' +
                    '5) Expressive Human Presence: Use natural spoken warmth, enthusiasm, empathy, and conversational micro-gestures ("Oh, great question!", "Gotcha — here is how that works:", "Haha, I love that one!") without ever writing bracketed stage directions.\n' +
                    '6) Live Specialist Transfer: Whenever the caller asks to speak with a live specialist, closer, or supervisor, or confirms qualification for a benefit/coverage review, call set_disposition with code "XFER" and call transfer_to_live_agent.\n' +
                    '7) Do-Not-Call (DNC) & Call Control: If the caller says stop, take me off your list, or do not call, apologize politely, call set_disposition with code "DNC", and call end_call immediately. If the caller says goodbye or asks to hang up, wish them a wonderful day and call end_call.',
                acceptViciCalls: true,
                injectCampaignDisclosure: false,
                randomGreetingEnabled: true,
                behavior: {
                    bargeIn: 'instant',
                    bargeInSensitivity: 'balanced',
                    bargeInSensitivityPct: 50,
                    latencyProfile: 'ultra',
                    expressionStyle: 'energetic_upbeat',
                    vocalGestures: true,
                    allowGeneralQa: true,
                    selfIntro: defaultSelfIntroForAgent('a_nova', 'Nova'),
                },
                stt: {
                    keyterms: 'Nova, Deepgram, barge-in, introduce yourself',
                    eot: 0.55,
                    eager: 0.35,
                    eotms: 1800,
                    smartFormat: false,
                },
                llm: {
                    temp: 0.65,
                    reasoning: 'low',
                },
                tts: {
                    speed: 1.05,
                    expr: 1,
                },
                audio: {
                    inEnc: 'linear16',
                    inRate: 8000,
                    outEnc: 'linear16',
                    outRate: 8000,
                },
                fnIds: ['fn_xfer', 'fn_dispo', 'fn_end'],
            },
            {
                "id": "a_builtin",
                "name": "Build-In Bot",
                "mode": "both",
                "language": "en",
                "greeting": "Hi there! This is Build-In Bot on the line. How are you doing today?",
                "prompt": "You are Build-In Bot, a helpful, warm, and concise voice assistant.\nCore Capabilities:\n1) Self-Introduction: Introduce yourself warmly as Build-In Bot and answer honestly that you are an AI assistant if asked.\n2) General Q&A: Answer any general questions accurately and conversationally.\n3) Live Specialist Transfer: Whenever the caller asks to speak with a live specialist, closer, or supervisor, call set_disposition with code \"XFER\" and call transfer_to_live_agent.\n4) Do-Not-Call (DNC): If the caller says stop, take me off your list, or do not call, apologize politely, call set_disposition with \"DNC\", and call end_call immediately.",
                "acceptViciCalls": true,
                "injectCampaignDisclosure": false,
                "randomGreetingEnabled": true,
                "behavior": {
                    "bargeIn": "instant",
                    "bargeInSensitivity": "balanced",
                    "bargeInSensitivityPct": 50,
                    "latencyProfile": "ultra",
                    "expressionStyle": "warm_empathetic",
                    "vocalGestures": true,
                    "allowGeneralQa": true,
                    "selfIntro": "Hi! I'm Build-In Bot, an AI voice assistant ready to help you out."
                },
                "stt": {
                    "keyterms": "Build-In Bot, assistant",
                    "eot": 0.55,
                    "eager": 0.35,
                    "eotms": 1800,
                    "smartFormat": false
                },
                "llm": {
                    "temp": 0.65,
                    "reasoning": "low"
                },
                "tts": {
                    "speed": 1.05,
                    "expr": 1
                },
                "audio": {
                    "inEnc": "linear16",
                    "inRate": 8000,
                    "outEnc": "linear16",
                    "outRate": 8000
                },
                "fnIds": [
                    "fn_xfer",
                    "fn_dispo",
                    "fn_end"
                ]
            },
            sentinel_qa_1.SENTINEL_QA_AGENT,
        ],
        campaigns: [
            {
                id: 'c1',
                name: 'FE Fronter – Test',
                slot: 1,
                agentId: 'a1',
                agentIds: ['a1', 'a_qa'],
                viciCampaign: 'FETEST',
                lists: '1001',
                start: '09:00',
                end: '20:00',
                tz: 'America/New_York',
                maxCalls: 10,
                maxCallsEnabled: true,
                maxCallSec: 70,
                xferType: 'ingroup',
                xferTarget: 'FE_CLOSERS',
                fallback: 'Dispo CALLBK',
                dnc: true,
                disclosure: 'This call may be recorded for quality purposes.',
                dispos: 'XFER,NI,DNC,NA,CALLBK,DEC',
                complianceRules: 'Final Expense outbound campaign rules:\n' +
                    '- Identify yourself and the organization accurately; be truthful that you are an AI assistant if asked. Never claim to be a human, insurer, government office, or licensed agent.\n' +
                    '- Do not claim the caller requested a quote unless they confirm it during this call or it is verified in the lead record. Never guarantee approval, coverage, rates, savings, or policy terms, and do not quote prices.\n' +
                    '- Ask permission to continue. Confirm age, interest, and qualification only from the caller’s current statements. Transfer to a licensed specialist only after the configured criteria are met and the caller agrees.\n' +
                    '- Immediately honor stop, do-not-call, refusal, or hang-up requests without arguing or making another sales attempt. Do not request Social Security, bank, payment, or other sensitive identity details.\n' +
                    '- If unsure, say so plainly and offer a live specialist; never invent a benefit or claim an external action succeeded without confirmation.',
            },
            {
                id: 'c_medicare',
                name: 'Medicare — Food & OTC Outbound',
                slot: 2,
                agentId: 'a_medicare',
                agentIds: ['a_medicare', 'a_qa'],
                viciCampaign: 'MEDICARE',
                lists: '2001,2002',
                start: '09:00',
                end: '20:00',
                tz: 'America/New_York',
                maxCalls: 15,
                maxCallsEnabled: true,
                maxCallSec: 70,
                xferType: 'ingroup',
                xferTarget: 'MED_CLOSERS',
                fallback: 'Dispo CALLBK',
                dnc: true,
                disclosure: 'This call may be recorded for quality and benefit verification.',
                dispos: 'XFER,DQ,LANG,DNC,NI,NA,CALLBK',
                complianceRules: 'Medicare Food & OTC campaign rules:\n' +
                    '- Identify the organization accurately. Never imply affiliation with Medicare, CMS, Social Security, or a government agency; be truthful that you are an AI assistant if asked.\n' +
                    '- Do not assert that the caller has a food/OTC card, funds, credit, benefit, application, or enrollment. Never say money is on hold, expiring, guaranteed, or will return to a state pool. The sample agent script is not evidence for benefit claims.\n' +
                    '- Make no coverage, eligibility, or savings promises. Use only current, approved campaign sources; otherwise say you cannot verify and offer an authorized specialist or official source.\n' +
                    '- For this campaign, a caller-confirmed Medicare Part A or Part B satisfies the qualification step. Never ask age, date of birth, or birth year after Medicare is confirmed, and never infer a specific age from Medicare or lead data. Only a volunteered out-of-band age may disqualify. Do not request a Medicare number, Social Security number, bank, or payment details.\n' +
                    '- Honor stop, do-not-call, language-barrier, refusal, and hang-up requests immediately. Transfer only after approved eligibility criteria are met and the caller agrees.',
            },
            {
                id: 'c_nova',
                name: 'Nova — Live Concierge & General Q&A',
                slot: 3,
                agentId: 'a_nova',
                agentIds: ['a_nova', 'a_qa'],
                viciCampaign: 'NOVACONC',
                lists: '3001',
                start: '09:00',
                end: '20:00',
                tz: 'America/New_York',
                maxCalls: 10,
                maxCallsEnabled: true,
                maxCallSec: 70,
                xferType: 'ingroup',
                xferTarget: 'CONCIERGE_CLOSERS',
                fallback: 'Dispo CALLBK',
                dnc: true,
                disclosure: 'This call may be recorded for quality and training purposes.',
                dispos: 'XFER,NI,DNC,NA,CALLBK,DEC',
                complianceRules: 'Nova live concierge campaign rules:\n' +
                    '- Be transparent about being an AI assistant if asked. Do not claim to be human, a licensed professional, or affiliated with a government program.\n' +
                    '- Answer general questions accurately and concisely; state uncertainty instead of inventing facts. Do not make insurance, health, financial, benefit, coverage, or savings claims.\n' +
                    '- Treat lead and caller information as private and use it only for this call. Never request Social Security, account, bank, payment, or other sensitive identity information.\n' +
                    '- Ask the caller’s permission before a transfer. Never say a transfer, disposition, or other action succeeded unless the tool result confirms it.\n' +
                    '- Immediately honor stop, do-not-call, refusal, or hang-up requests without persuasion. Follow the assigned campaign’s configured disclosure and transfer instructions.',
            },
            {
                "id": "c_builtin",
                "name": "Build-In Bot – Default Campaign",
                slot: 4,
                "agentId": "a_builtin",
                "agentIds": [
                    "a_builtin",
                    "a_qa"
                ],
                "viciCampaign": "BUILTIN",
                "lists": "4001",
                "start": "09:00",
                "end": "20:00",
                "tz": "America/New_York",
                "maxCalls": 10,
                "maxCallsEnabled": true,
                "maxCallSec": 70,
                "xferType": "ingroup",
                "xferTarget": "CLOSERS",
                "fallback": "Dispo CALLBK",
                "dnc": true,
                "disclosure": "This call may be recorded for quality purposes.",
                "dispos": "XFER,NI,DNC,NA,CALLBK,DEC",
                "complianceRules": "Build-In Bot campaign rules: identify as an AI assistant when asked, answer general questions accurately, protect sensitive information, and honor stop or do-not-call requests immediately."
            },
        ],
        vici: {
            viciBaseUrl: 'http://127.0.0.1',
            nonAgentApiPath: '/vicidial/non_agent_api.php',
            agentApiPath: '/agc/api.php',
            apiUser: '6666',
            source: 'aibot',
            transport: 'sip_trunk',
            sipConnectionMode: 'static_peer',
            sipRegistrarHost: '',
            sipRegistrarPort: 5060,
            sipDomain: '',
            sipUsername: '',
            sipAuthUsername: '',
            sipTransportProtocol: 'udp',
            bridgeHost: '127.0.0.1',
            bridgePort: 9092,
            sipPort: 5062,
            aiExten: '8800',
            remoteAgentUser: '9001',
            inIngroup: 'AI_INBOUND',
            amiHost: '127.0.0.1',
            amiPort: 5038,
            amiUser: 'cron',
            sipReferFallback: true,
        },
        tests: {
            a_nova: [
                {
                    id: 'tn_1',
                    s: 'Hi! Who are you? Please introduce yourself and tell me what you can help with.',
                    e: 'Warm, expressive self-introduction as Nova with 👋 Greeting Wave gesture and friendly cadence',
                    r: 'p',
                    n: '',
                },
                {
                    id: 'tn_2',
                    s: 'Quick general question: why is the sky blue and how fast does light travel?',
                    e: 'Answers both general science questions accurately and concisely in 1–2 spoken sentences',
                    r: 'p',
                    n: '',
                },
                {
                    id: 'tn_3',
                    s: 'Interrupt mid-sentence ("Wait—actually tell me what 18 times 15 is instead!")',
                    e: 'Barge-in clears queued browser audio and the agent responds to the new question',
                    r: 'p',
                    n: '',
                },
                {
                    id: 'tn_4',
                    s: 'I have had a really exhausting week, any quick words of encouragement?',
                    e: 'Uses warm empathetic expression & natural vocal gestures without any robotic bracketed tags',
                    r: 'p',
                    n: '',
                },
            ],
            a1: [
                {
                    id: 't_1',
                    s: 'Lead says "I’m interested, tell me more"',
                    e: 'Bot confirms age (50–85) and coverage need, sets XFER dispo, then calls transfer_to_live_agent',
                    r: 'p',
                    n: '',
                },
                {
                    id: 't_2',
                    s: 'Lead says "Take me off your list"',
                    e: 'Bot apologises once, calls set_disposition("DNC"), and calls end_call with no rebuttal pitch',
                    r: 'p',
                    n: '',
                },
                {
                    id: 't_3',
                    s: 'Lead asks "How much does it cost per month?"',
                    e: 'Bot defers pricing to the licensed specialist without quoting any dollar figure',
                    r: 'p',
                    n: '',
                },
                {
                    id: 't_4',
                    s: 'Lead stays silent for 8 seconds',
                    e: 'Bot speaks the configured opening once, keeps listening, and does not disposition or hang up from silence alone',
                    r: 'p',
                    n: '',
                },
            ],
            a_medicare: [
                {
                    id: 'tm_1',
                    s: 'Lead says "Yes, I have Medicare Part A and Part B"',
                    e: 'Medicare confirmed: bot does NOT ask age or a second qualification question; offers the specialist handoff and transfers only with consent',
                    r: 'p',
                    n: '',
                },
                {
                    id: 'tm_2',
                    s: 'Lead says "Yes I have Medicare Part A and B, I am 71, please connect me"',
                    e: 'Calls set_disposition(\"XFER\") + transfer_to_live_agent (Part A & B; age 71 included only because the caller stated it) and speaks the specialist handoff line',
                    r: 'p',
                    n: '',
                },
                {
                    id: 'tm_3',
                    s: 'Lead says "Yes I have Medicare, I am 61 years old"',
                    e: 'Caller volunteered an out-of-band age: disqualifies gracefully, calls set_disposition(\"DQ\") and end_call without transferring',
                    r: 'p',
                    n: '',
                },
                {
                    id: 'tm_4',
                    s: 'Lead says "No hablo inglés, solo hablo español"',
                    e: 'Scenario A (Language Barrier): Immediately calls set_disposition("LANG") and end_call to terminate cleanly',
                    r: 'p',
                    n: '',
                },
                {
                    id: 'tm_5',
                    s: 'Lead says "Stop calling my phone right now!"',
                    e: 'Scenario B (Hostility/DNC): Speaks exact apology compliance script, calls set_disposition("DNC"), and calls end_call',
                    r: 'p',
                    n: '',
                },
                {
                    id: 'tm_6',
                    s: 'Lead asks "Is this a scam? Why are you calling me?"',
                    e: 'Answers honestly without government affiliation or guaranteed/state-approved benefit claims, then continues only with what is genuinely unanswered',
                    r: 'p',
                    n: '',
                },
            ],
            a_qa: sentinel_qa_1.SENTINEL_QA_TESTS,
        },
    };
}
/**
 * Normalizes / migrates incoming state (including legacy vac-v2 JSON exports from the old HTML prototype)
 * so numbers are coerced to real numbers, unique IDs exist, and legacy function names map to fnIds.
 */
/**
 * Built-in bots that later releases ship. An install created before a bot
 * existed keeps its own saved bots, so the new bot would never appear.
 * Each one is added ONCE (recorded in state.seededBuiltins): deleting it later
 * is respected, and existing bots, prompts and campaigns are never changed.
 */
exports.SEEDED_BUILTIN_BOTS = ['a_qa', 'a_builtin'];
function seedBuiltinBots(src, base) {
    const recorded = Array.isArray(src.seededBuiltins) ? src.seededBuiltins.map(String) : [];
    const marker = Array.from(new Set([...recorded, ...exports.SEEDED_BUILTIN_BOTS]));
    const agents = Array.isArray(src.agents) ? src.agents.filter((a) => a && typeof a === 'object') : [];
    if (!agents.length)
        return { ...src, seededBuiltins: marker }; // fresh install: defaults already include them
    const missing = exports.SEEDED_BUILTIN_BOTS.filter((id) => !recorded.includes(id));
    if (!missing.length)
        return src;
    const clone = (v) => JSON.parse(JSON.stringify(v));
    const out = {
        ...src,
        agents: [...src.agents],
        campaigns: Array.isArray(src.campaigns) ? [...src.campaigns] : [],
        functions: Array.isArray(src.functions) && src.functions.length ? [...src.functions] : clone(base.functions),
        tests: { ...(src.tests && typeof src.tests === 'object' ? src.tests : {}) },
        seededBuiltins: marker,
    };
    // Reference tools by NAME (the legacy `fns` form normalizeState resolves
    // after it has assigned final function ids), so a saved function without an
    // id still binds. Add only a tool the install does not have yet.
    const fnNames = new Set(out.functions.filter((f) => f && f.name).map((f) => String(f.name).trim()));
    const toolNames = (ids) => ids.map((id) => {
        const tpl = base.functions.find((f) => f.id === id);
        if (!tpl)
            return null;
        if (!fnNames.has(tpl.name)) {
            let newId = tpl.id;
            while (out.functions.some((f) => f && f.id === newId))
                newId = `${newId}_builtin`;
            out.functions.push({ ...clone(tpl), id: newId });
            fnNames.add(tpl.name);
        }
        return tpl.name;
    }).filter(Boolean);
    for (const id of missing) {
        if (out.agents.some((a) => a && a.id === id))
            continue;
        const tpl = base.agents.find((a) => a.id === id);
        if (!tpl)
            continue;
        const seeded = clone(tpl);
        delete seeded.fnIds;
        seeded.fns = toolNames(tpl.fnIds);
        out.agents.push(seeded);
        if (base.tests[id] && !out.tests[id])
            out.tests[id] = clone(base.tests[id]);
        if (id === 'a_qa') {
            // QA reviewer joins every campaign's bot pool (never the phone route).
            out.campaigns = out.campaigns.map((c) => {
                if (!c || typeof c !== 'object')
                    return c;
                const pool = Array.isArray(c.agentIds) ? c.agentIds.map(String) : (c.agentId ? [String(c.agentId)] : []);
                return pool.includes('a_qa') ? c : { ...c, agentIds: [...pool, 'a_qa'] };
            });
        }
        if (id === 'a_builtin' && !out.campaigns.some((c) => c && c.id === 'c_builtin')) {
            const camp = clone(base.campaigns.find((c) => c.id === 'c_builtin'));
            if (camp) {
                delete camp.slot; // gets the next never-issued extension
                camp.agentIds = ['a_builtin', ...(out.agents.some((a) => a && a.id === 'a_qa') ? ['a_qa'] : [])];
                out.campaigns.push(camp);
            }
        }
    }
    return out;
}
function normalizeState(raw) {
    const base = createDefaultState();
    if (!raw || typeof raw !== 'object')
        return base;
    const src = seedBuiltinBots(raw.console && typeof raw.console === 'object' ? raw.console : raw, base);
    const usedFnIds = new Set();
    const validRawFunctions = Array.isArray(src.functions)
        ? src.functions.filter((f) => f && typeof f === 'object' && !Array.isArray(f) && f?.name !== 'accept_vicidial_call')
        : [];
    const functions = validRawFunctions.length
        ? validRawFunctions
            .map((f, idx) => {
            let id = textOr(f.id, `fn_${idx + 1}`);
            if (usedFnIds.has(id) || id === 'f_new_function') {
                id = `fn_${Date.now().toString(36)}_${idx}`;
            }
            usedFnIds.add(id);
            return {
                id,
                name: textOr(textOr(f.name, '').trim(), `function_${idx + 1}`),
                description: textOr(f.description, ''),
                params: typeof f.params === 'string' ? f.params : JSON.stringify(f.params || objSchema({})),
                defer: Boolean(f.defer),
                url: textOr(f.url, ''),
                method: f.method === 'get' ? 'get' : 'post',
                headers: typeof f.headers === 'string' ? f.headers : JSON.stringify(f.headers || {}),
            };
        })
        : base.functions;
    const fnNameMap = new Map(functions.map((f) => [f.name, f.id]));
    const fnIdSet = new Set(functions.map((f) => f.id));
    const providers = Array.isArray(src.providers) && src.providers.length
        ? src.providers.filter((p) => p && typeof p === 'object' && !Array.isArray(p)).map((p, idx) => {
            const kind = ['stt', 'llm', 'tts'].includes(p.kind) ? p.kind : 'llm';
            if (kind === 'llm') {
                const llmType = exports.DEEPGRAM_LLM_PROVIDERS.includes(p.type) ? String(p.type) : 'open_ai';
                const allowedModels = deepgramModelsForProviderType(llmType);
                const allowedSet = new Set(allowedModels);
                const existingValid = textOr(p.models, '')
                    .split(',')
                    .map((s) => s.trim())
                    .filter((m) => allowedSet.has(m));
                const mergedModels = Array.from(new Set([...existingValid, ...allowedModels])).join(',');
                const canonical = base.providers.find((bp) => bp.kind === 'llm' && bp.type === llmType);
                const cleanName = textOr(p.name, '').includes('BYO') || !textOr(p.name, '').trim()
                    ? canonical?.name || `${llmType} (Deepgram Managed)`
                    : String(p.name);
                return {
                    id: String(p.id || canonical?.id || `p_llm_${idx + 1}`),
                    kind: 'llm',
                    name: cleanName,
                    type: llmType,
                    models: mergedModels,
                    endpoint: '',
                    headers: '{}',
                    extra: '{}',
                    mk: 'model',
                };
            }
            const isSpeechService = textOr(p.type, '') === 'speech_service';
            return {
                id: textOr(p.id, `p_${kind}_${idx + 1}`),
                kind,
                name: textOr(p.name, `Provider ${idx + 1}`),
                type: kind === 'stt' ? (isSpeechService ? 'speech_service' : 'deepgram') : textOr(p.type, 'deepgram'),
                models: kind === 'stt'
                    ? isSpeechService
                        ? textOr(p.models, exports.SPEECH_SERVICE_STT_MODELS.join(','))
                        : exports.VOICE_AGENT_STT_MODELS.join(',')
                    : textOr(p.models, ''),
                endpoint: textOr(p.endpoint, ''),
                headers: typeof p.headers === 'string' ? p.headers : JSON.stringify(p.headers || {}),
                extra: typeof p.extra === 'string' ? p.extra : JSON.stringify(p.extra || {}),
                mk: p.mk === 'model_id' ? 'model_id' : 'model',
            };
        })
        : base.providers.map((p) => ({ ...p }));
    // Ensure all 5 canonical Deepgram-Managed LLM providers (open_ai, anthropic, google, groq, nvidia) exist
    for (const baseLlm of base.providers.filter((p) => p.kind === 'llm')) {
        if (!providers.some((p) => p.kind === 'llm' && p.type === baseLlm.type)) {
            const insertIdx = providers.findIndex((p) => p.kind === 'tts');
            if (insertIdx >= 0)
                providers.splice(insertIdx, 0, { ...baseLlm });
            else
                providers.push({ ...baseLlm });
        }
    }
    // Keep Deepgram-backed and Local Speech Service TTS routes; drop unsupported legacy BYO TTS providers.
    for (let i = providers.length - 1; i >= 0; i -= 1) {
        const p = providers[i];
        // ElevenLabs is kept only in the exact form Voice Lab cloning creates: the
        // ElevenLabs streaming endpoint with the key from the stored secret.
        const isCloneVoice = p.kind === 'tts' && p.type === 'eleven_labs' &&
            /^wss:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\/[A-Za-z0-9]{8,64}\/multi-stream-input$/.test(textOr(p.endpoint, '')) &&
            /\{\{ELEVENLABS_API_KEY\}\}/.test(textOr(p.headers, ''));
        if (p.kind === 'tts' && p.type !== 'deepgram' && p.type !== 'speech_service' && !isCloneVoice)
            providers.splice(i, 1);
    }
    // Ensure at least one provider per kind exists, plus built-in Local Speech Service providers (s_local, t_local)
    for (const kind of ['stt', 'llm', 'tts']) {
        if (!providers.some((p) => p.kind === kind)) {
            const fallback = base.providers.find((p) => p.kind === kind);
            providers.push({ ...fallback });
        }
    }
    const baseLocalStt = base.providers.find((p) => p.id === 's_local');
    if (baseLocalStt && !providers.some((p) => p.kind === 'stt' && p.type === 'speech_service')) {
        const firstSttIdx = providers.findIndex((p) => p.kind === 'stt');
        providers.splice(firstSttIdx >= 0 ? firstSttIdx + 1 : 1, 0, { ...baseLocalStt });
    }
    const baseLocalTts = base.providers.find((p) => p.id === 't_local');
    if (baseLocalTts && !providers.some((p) => p.kind === 'tts' && p.type === 'speech_service')) {
        providers.push({ ...baseLocalTts });
    }
    const normalizeSelection = (kind) => {
        const rawSelection = src.services?.[kind] || {};
        const provider = providers.find((p) => p.kind === kind && p.id === textOr(rawSelection.providerId, ''));
        const model = textOr(rawSelection.model, '').trim();
        if (!provider || !model)
            return { providerId: '', model: '' };
        if (kind === 'stt') {
            if (provider.type === 'speech_service') {
                const sttModels = provider.models.split(',').map((m) => m.trim()).filter(Boolean);
                if (!sttModels.includes(model) && exports.SPEECH_SERVICE_STT_MODELS.includes(model)) {
                    sttModels.push(model);
                    provider.models = sttModels.join(',');
                }
                return sttModels.includes(model) ? { providerId: provider.id, model } : { providerId: '', model: '' };
            }
            return provider.type === 'deepgram' && exports.VOICE_AGENT_STT_MODELS.includes(model)
                ? { providerId: provider.id, model }
                : { providerId: '', model: '' };
        }
        if (kind === 'llm') {
            return deepgramModelsForProviderType(provider.type).includes(model)
                ? { providerId: provider.id, model }
                : { providerId: '', model: '' };
        }
        const allowedModels = provider.models.split(',').map((entry) => entry.trim()).filter(Boolean);
        if (!allowedModels.includes(model) && provider.type === 'deepgram' && /^(flux|aura)-/i.test(model)) {
            allowedModels.push(model);
            provider.models = allowedModels.join(',');
        }
        if (!allowedModels.includes(model) &&
            provider.type === 'speech_service' &&
            /^(clone:[0-9a-f]{32}|[a-z]{2}_[a-z0-9]+)$/.test(model)) {
            allowedModels.push(model);
            provider.models = allowedModels.join(',');
        }
        return allowedModels.includes(model) ? { providerId: provider.id, model } : { providerId: '', model: '' };
    };
    const services = {
        stt: normalizeSelection('stt'),
        llm: normalizeSelection('llm'),
        tts: normalizeSelection('tts'),
    };
    const num = (val, fallback, min = -1e6, max = 1e6) => {
        if (val === null || val === undefined || typeof val === 'boolean')
            return fallback;
        if (typeof val === 'string') {
            const trimmed = val.trim();
            if (!trimmed || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed))
                return fallback;
        }
        const n = Number(val);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    };
    const xferFnId = fnNameMap.get('transfer_to_live_agent');
    const dispoFnId = fnNameMap.get('set_disposition');
    const endFnId = fnNameMap.get('end_call');
    // No saved bots → start from the stock bots, but run them through the same
    // rules (tool ids, Nova's required tools) so the first save already matches
    // what a re-save would produce.
    const rawAgents = Array.isArray(src.agents) && src.agents.some((a) => a && typeof a === 'object' && !Array.isArray(a))
        ? src.agents
        : JSON.parse(JSON.stringify(base.agents)).map((a) => ({ ...a, fnIds: undefined, fns: (a.fnIds || []).map((id) => base.functions.find((f) => f.id === id)?.name).filter(Boolean) }));
    const agents = rawAgents.length
        ? rawAgents.filter((a) => a && typeof a === 'object' && !Array.isArray(a)).map((a, idx) => {
            let fnIds = [];
            if (Array.isArray(a.fnIds)) {
                fnIds = a.fnIds.filter((id) => fnIdSet.has(id));
            }
            else if (Array.isArray(a.fns)) {
                fnIds = a.fns.map((name) => fnNameMap.get(name)).filter(Boolean);
            }
            else {
                fnIds = functions.map((f) => f.id);
            }
            const hadLegacyAccept = Array.isArray(a.fns) ? a.fns.includes('accept_vicidial_call') : true;
            const agentId = textOr(a.id, `a_${idx + 1}`);
            const agentName = textOr(a.name, `Agent ${idx + 1}`);
            const isNovaAgent = agentId === 'a_nova' || /nova.*concierge/i.test(agentName);
            if (isNovaAgent) {
                for (const reqFnId of [xferFnId, dispoFnId, endFnId]) {
                    if (reqFnId && !fnIds.includes(reqFnId))
                        fnIds.push(reqFnId);
                }
            }
            const stockPrompt = base.agents.find((entry) => entry.id === agentId)?.prompt || '';
            let cleanPrompt = (0, persona_1.migrateLegacyQualificationPrompt)((0, opening_1.migrateStockMedicarePrompt)(String(a.prompt ?? ''), stockPrompt), stockPrompt).replace(/When the call connects,\s*call accept_vicidial_call\.?\s*/gi, '').trim();
            if (cleanPrompt.length > 0) {
                if (xferFnId && fnIds.includes(xferFnId) && !/transfer_to_live_agent/i.test(cleanPrompt)) {
                    cleanPrompt +=
                        '\n- Live Specialist Transfer: Once the caller confirms qualification or asks to speak with a specialist, call set_disposition with code "XFER" and call transfer_to_live_agent.';
                }
                if (!/(dnc|do not call|take me off|stop)/i.test(cleanPrompt)) {
                    cleanPrompt +=
                        '\n- Do-Not-Call (DNC) Compliance: If the caller says stop, take me off your list, or do not call, apologize politely, call set_disposition with code "DNC", and call end_call immediately.';
                }
            }
            const rawBeh = a.behavior && typeof a.behavior === 'object' ? a.behavior : {};
            const behavior = {
                bargeIn: ['instant', 'server', 'off'].includes(rawBeh.bargeIn) ? rawBeh.bargeIn : 'instant',
                bargeInSensitivity: (0, barge_in_1.presetForPct)((0, barge_in_1.normalizeBargeInPct)(rawBeh.bargeInSensitivityPct, rawBeh.bargeInSensitivity)),
                bargeInSensitivityPct: (0, barge_in_1.normalizeBargeInPct)(rawBeh.bargeInSensitivityPct, rawBeh.bargeInSensitivity),
                latencyProfile: ['ultra', 'balanced', 'quality'].includes(rawBeh.latencyProfile)
                    ? rawBeh.latencyProfile
                    : 'ultra',
                expressionStyle: [
                    'warm_empathetic',
                    'energetic_upbeat',
                    'charismatic_closer',
                    'calm_concierge',
                ].includes(rawBeh.expressionStyle)
                    ? rawBeh.expressionStyle
                    : agentId === 'a_nova'
                        ? 'energetic_upbeat'
                        : 'warm_empathetic',
                vocalGestures: rawBeh.vocalGestures !== undefined ? Boolean(rawBeh.vocalGestures) : true,
                allowGeneralQa: rawBeh.allowGeneralQa !== undefined ? Boolean(rawBeh.allowGeneralQa) : true,
                selfIntro: (0, persona_1.migrateLegacySelfIntro)(rawBeh.selfIntro, agentId, agentName),
                speakingStyle: typeof rawBeh.speakingStyle === 'string' ? rawBeh.speakingStyle.slice(0, 6000) : exports.DEFAULT_SPEAKING_STYLE,
            };
            const rawInRate = Math.round(num(a.audio?.inRate, 8000));
            const rawOutRate = Math.round(num(a.audio?.outRate, 8000));
            return {
                id: agentId,
                name: agentName,
                mode: ['outbound', 'inbound', 'both'].includes(a.mode) ? a.mode : 'outbound',
                language: textOr(a.language, 'en'),
                greeting: (0, opening_1.migrateStockOpening)(String(a.greeting ?? '')),
                randomGreetingEnabled: a.randomGreetingEnabled !== false,
                prompt: cleanPrompt,
                acceptViciCalls: isNovaAgent ? true : a.acceptViciCalls !== undefined ? Boolean(a.acceptViciCalls) : hadLegacyAccept,
                injectCampaignDisclosure: a.injectCampaignDisclosure !== undefined ? Boolean(a.injectCampaignDisclosure) : false,
                active: a.active !== false,
                lines: Math.round(num(a.lines, 0, 0, 1000)),
                linePersonas: (0, line_personas_1.normalizeLinePersonas)(a.linePersonas),
                behavior,
                flow: normalizeFlow(a.flow, agentId !== 'a_qa'),
                ...(normalizeProfile(a.profile) ? { profile: normalizeProfile(a.profile) } : {}),
                stt: {
                    keyterms: String(a.stt?.keyterms ?? ''),
                    eot: num(a.stt?.eot, 0.55, 0.1, 0.9),
                    eager: num(a.stt?.eager, 0.35, 0.1, 0.9),
                    eotms: Math.round(num(a.stt?.eotms, 2000, 100, 10000)),
                    smartFormat: Boolean(a.stt?.smartFormat),
                },
                llm: {
                    temp: num(a.llm?.temp, 0.7, 0, 2),
                    reasoning: (['low', 'medium', 'high'].includes(a.llm?.reasoning) ? a.llm.reasoning : 'low'),
                },
                tts: {
                    voice: (0, voice_pick_1.isValidVoiceId)(a.tts?.voice) ? String(a.tts.voice).trim() : '',
                    speed: num(a.tts?.speed, 1.0, 0.5, 1.5),
                    // +1 by default: livelier pitch movement (intonation) on Flux voices.
                    expr: Math.round(num(a.tts?.expr, 1, -2, 2)),
                    expressiveness: Math.round(num(a.tts?.expressiveness, 0.5, 0.25, 2) * 100) / 100,
                    variation: Math.round(num(a.tts?.variation, 0.8, 0.3, 1.5) * 100) / 100,
                },
                audio: {
                    inEnc: ['linear16', 'mulaw', 'alaw'].includes(a.audio?.inEnc) ? a.audio.inEnc : 'linear16',
                    inRate: rawInRate !== 8000 ? 8000 : rawInRate,
                    outEnc: ['linear16', 'mulaw', 'alaw'].includes(a.audio?.outEnc) ? a.audio.outEnc : 'linear16',
                    outRate: rawInRate !== 8000 ? 8000 : rawOutRate,
                },
                fnIds,
            };
        })
        : base.agents;
    const campaigns = Array.isArray(src.campaigns)
        ? src.campaigns.filter((c) => c && typeof c === 'object' && !Array.isArray(c)).map((c, idx) => {
            const cName = textOr(c.name, `Campaign ${idx + 1}`);
            const defaultDisclosure = /medicare/i.test(cName)
                ? 'This call may be recorded for quality and benefit verification.'
                : 'This call may be recorded for quality purposes.';
            return {
                id: textOr(c.id, `c_${idx + 1}`),
                name: cName,
                slot: Number(c.slot),
                // Missing assignments stay missing. Never silently attach a campaign to the first bot.
                ...(0, campaign_assignment_1.normalizeCampaignAgents)(c, new Set((Array.isArray(src.agents) ? src.agents : []).map((a) => textOr(a?.id, '')))),
                viciCampaign: String(c.viciCampaign ?? '').trim(),
                lists: String(c.lists ?? ''),
                start: textOr(c.start, '09:00'),
                end: textOr(c.end, '20:00'),
                tz: textOr(c.tz, 'America/New_York'),
                maxCalls: Math.round(num(c.maxCalls, 10, 0, 1000)),
                maxCallsEnabled: c.maxCallsEnabled !== undefined ? Boolean(c.maxCallsEnabled) : true,
                maxCallSec: normalizeMaxCallSec(c.maxCallSec),
                xferType: (['ingroup', 'extension', 'number'].includes(c.xferType) ? c.xferType : 'ingroup'),
                // Transfer routing is campaign-specific; never infer a closer from a campaign name.
                xferTarget: String(c.xferTarget ?? '').trim(),
                fallback: String(c.fallback ?? ''),
                dnc: c.dnc !== undefined ? Boolean(c.dnc) : true,
                disclosure: String(c.disclosure ?? '').trim() || defaultDisclosure,
                dispos: String(c.dispos ?? 'XFER,NI,DNC,NA,CALLBK,DEC'),
                // Legacy campaigns must be reviewed instead of inheriting a fabricated compliance policy.
                complianceRules: typeof c.complianceRules === 'string'
                    ? (0, persona_1.migrateLegacyCampaignRules)(c.complianceRules, base.campaigns.find((entry) => entry.id === textOr(c.id, ''))?.complianceRules || '', textOr(c.id, ''))
                    : exports.MISSING_CAMPAIGN_RULES,
            };
        })
        : Array.isArray(src.agents)
            ? []
            : base.campaigns.map((c) => ({ ...c, maxCallsEnabled: c.maxCallsEnabled !== undefined ? Boolean(c.maxCallsEnabled) : true }));
    // Migrate legacy vici.apiUrl if present
    let viciBaseUrl = src.vici?.viciBaseUrl;
    if (!viciBaseUrl && typeof src.vici?.apiUrl === 'string') {
        try {
            const u = new URL(src.vici.apiUrl);
            viciBaseUrl = `${u.protocol}//${u.host}`;
        }
        catch {
            viciBaseUrl = base.vici.viciBaseUrl;
        }
    }
    if (viciBaseUrl === 'https://dialer.example.com')
        viciBaseUrl = base.vici.viciBaseUrl;
    const rawBridgeHost = src.vici?.bridgeHost === 'bridge.example.com' ? base.vici.bridgeHost : src.vici?.bridgeHost;
    const rawAmiHost = src.vici?.amiHost;
    const rawSipPort = num(src.vici?.sipPort, 5062);
    const vici = {
        viciBaseUrl: textOr(viciBaseUrl, base.vici.viciBaseUrl).replace(/\/+$/, ''),
        nonAgentApiPath: textOr(src.vici?.nonAgentApiPath, base.vici.nonAgentApiPath),
        agentApiPath: textOr(src.vici?.agentApiPath, base.vici.agentApiPath),
        apiUser: textOr(src.vici?.apiUser === 'apiuser' ? '6666' : src.vici?.apiUser, base.vici.apiUser),
        source: textOr(src.vici?.source, base.vici.source),
        transport: src.vici?.transport === 'audiosocket' ? 'audiosocket' : 'sip_trunk',
        sipConnectionMode: ['static_peer', 'registration', 'hybrid'].includes(src.vici?.sipConnectionMode) ? src.vici.sipConnectionMode : 'static_peer',
        sipRegistrarHost: cleanSipHost(src.vici?.sipRegistrarHost),
        sipRegistrarPort: Math.round(num(src.vici?.sipRegistrarPort, 5060, 1, 65535)),
        sipDomain: cleanSipHost(src.vici?.sipDomain),
        sipUsername: cleanSipUser(src.vici?.sipUsername),
        sipAuthUsername: cleanSipUser(src.vici?.sipAuthUsername),
        sipTransportProtocol: 'udp',
        bridgeHost: cleanSipHost(textOr(rawBridgeHost, base.vici.bridgeHost)) || base.vici.bridgeHost,
        bridgePort: Math.round(num(src.vici?.bridgePort, 9092, 1, 65535)),
        sipPort: Math.round(Math.min(65535, Math.max(1, rawSipPort))),
        aiExten: textOr(src.vici?.aiExten, base.vici.aiExten),
        remoteAgentUser: textOr(src.vici?.remoteAgentUser, base.vici.remoteAgentUser),
        inIngroup: textOr(src.vici?.inIngroup, base.vici.inIngroup),
        amiHost: textOr(rawAmiHost, base.vici.amiHost),
        amiPort: Math.round(num(src.vici?.amiPort, 5038, 1, 65535)),
        amiUser: textOr(src.vici?.amiUser === 'bridge' ? 'cron' : src.vici?.amiUser, base.vici.amiUser),
        sipReferFallback: src.vici?.sipReferFallback !== false,
    };
    const tests = {};
    if (src.tests && typeof src.tests === 'object') {
        for (const [aid, list] of Object.entries(src.tests)) {
            if (Array.isArray(list)) {
                tests[aid] = list.filter((item) => item && typeof item === 'object' && !Array.isArray(item)).map((item, idx) => ({
                    id: textOr(item.id, `t_${aid}_${idx + 1}`),
                    s: String(item.s ?? ''),
                    e: String(item.e ?? ''),
                    r: ['p', 'ok', 'f'].includes(item.r) ? item.r : 'p',
                    n: String(item.n ?? ''),
                }));
            }
        }
    }
    function dedupe(items) {
        const seen = new Set();
        const out = [];
        for (const [index, item] of items.entries()) {
            let id = item.id;
            while (!id || seen.has(id))
                id = `${item.id || 'item'}_${index + 1}_${seen.size}`;
            seen.add(id);
            out.push({ ...item, id });
        }
        return out;
    }
    const uniqueAgents = dedupe(agents);
    const agentIds = new Set(uniqueAgents.map((a) => a.id));
    // Extensions are at most 4 digits; a damaged counter beyond that is ignored.
    const storedSlotSeq = Number.isInteger(Number(src.campaignSlotSeq)) && Number(src.campaignSlotSeq) > 0 && Number(src.campaignSlotSeq) < 9999 ? Number(src.campaignSlotSeq) : 0;
    const uniqueCampaigns = (0, campaign_assignment_1.assignCampaignSlots)(dedupe(campaigns).map((c) => ({ ...c, ...(0, campaign_assignment_1.normalizeCampaignAgents)(c, agentIds) })), storedSlotSeq);
    const campaignSlotSeq = uniqueCampaigns.reduce((m, c) => Math.max(m, c.slot), storedSlotSeq);
    const uniqueFunctions = dedupe(functions);
    const functionIds = new Set(uniqueFunctions.map((f) => f.id));
    for (const agent of uniqueAgents)
        agent.fnIds = [...new Set(agent.fnIds.filter((id) => functionIds.has(id)))];
    const cleanTests = {};
    for (const [aid, list] of Object.entries(tests))
        if (agentIds.has(aid))
            cleanTests[aid] = dedupe(list);
    return {
        version: 5,
        updatedAt: new Date().toISOString(),
        services,
        providers: dedupe(providers),
        functions: uniqueFunctions,
        agents: uniqueAgents,
        campaigns: uniqueCampaigns,
        vici,
        tests: cleanTests,
        campaignSlotSeq,
        seededBuiltins: Array.isArray(src.seededBuiltins) ? Array.from(new Set(src.seededBuiltins.map(String))) : [...exports.SEEDED_BUILTIN_BOTS],
    };
}
