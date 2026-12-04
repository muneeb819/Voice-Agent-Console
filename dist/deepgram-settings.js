"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEEPGRAM_LLM_PROVIDERS = exports.DEEPGRAM_MANAGED_LLM_CATALOG = exports.VOICE_AGENT_STT_MODELS = void 0;
exports.deepgramModelsForProviderType = deepgramModelsForProviderType;
exports.isDeepgramEngineSelected = isDeepgramEngineSelected;
exports.deepgramAgentUrl = deepgramAgentUrl;
exports.deepgramWsHeaders = deepgramWsHeaders;
exports.ensureDeepgramProviders = ensureDeepgramProviders;
exports.buildDeepgramSettings = buildDeepgramSettings;
const settings_builder_1 = require("./settings-builder");
const campaign_assignment_1 = require("./campaign-assignment");
const opening_1 = require("./opening");
const persona_1 = require("./persona");
const env_store_1 = require("./env-store");
/**
 * Deepgram Voice Agent engine (optional).
 *
 * The console default is the self-hosted speech service + Gemini. Operators who
 * prefer Deepgram can route all three stages through one DEEPGRAM_API_KEY: the
 * key authenticates listen (Nova/Flux), think (Deepgram-managed LLM) and speak
 * (Aura/Flux) inside the same Voice Agent WebSocket. This module builds the
 * wire Settings for that engine and the connection details the bridge and Live
 * Bot use when the selected providers are Deepgram.
 */
exports.VOICE_AGENT_STT_MODELS = ['nova-3', 'flux-general-en', 'flux-general-multi'];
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
    { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', provider: 'anthropic' },
    { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'anthropic' },
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', provider: 'anthropic' },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google' },
    { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite', provider: 'google' },
    { id: 'gemini-3-flash-preview', name: 'Gemini 3.0 Flash Preview', provider: 'google' },
    { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', provider: 'google' },
    { id: 'openai/gpt-oss-20b', name: 'GPT OSS 20B', provider: 'groq' },
];
exports.DEEPGRAM_LLM_PROVIDERS = ['open_ai', 'anthropic', 'google', 'groq', 'nvidia'];
function deepgramModelsForProviderType(providerType) {
    return exports.DEEPGRAM_MANAGED_LLM_CATALOG.filter((m) => m.provider === providerType).map((m) => m.id);
}
function providerFor(state, kind) {
    return state.providers.find((p) => p.kind === kind && p.id === state.services?.[kind]?.providerId) || {};
}
/** True when listen and speak are both routed to Deepgram, so the Voice Agent engine must be used. */
function isDeepgramEngineSelected(state) {
    return providerFor(state, 'stt').type === 'deepgram' && providerFor(state, 'tts').type === 'deepgram';
}
function deepgramAgentUrl() {
    return (process.env.DEEPGRAM_AGENT_URL || '').trim() || 'wss://agent.deepgram.com/v1/agent/converse';
}
function deepgramWsHeaders() {
    const key = (0, env_store_1.getSecret)('DEEPGRAM_API_KEY');
    return key ? { Authorization: `Token ${key}` } : {};
}
/** Creates or reuses Deepgram providers and selects them for all three stages. */
function ensureDeepgramProviders(state) {
    const uniqueId = (base) => {
        let id = base;
        let n = 2;
        while (state.providers.some((p) => p.id === id))
            id = `${base}_${n++}`;
        return id;
    };
    const upsert = (kind, type, name, models) => {
        const existing = state.providers.find((p) => p.kind === kind && p.type === type);
        if (existing)
            return existing.id;
        const provider = {
            id: uniqueId(`dg_${kind}`), kind, name, type, models,
            endpoint: '', headers: '{}', extra: '{}',
        };
        state.providers.push(provider);
        return provider.id;
    };
    const stt = upsert('stt', 'deepgram', 'Deepgram STT (universal key)', exports.VOICE_AGENT_STT_MODELS.join(','));
    const llm = upsert('llm', 'google', 'Deepgram-managed Google Gemini', deepgramModelsForProviderType('google').join(','));
    const tts = upsert('tts', 'deepgram', 'Deepgram TTS (universal key)', 'aura-2-thalia-en,flux-haley-en');
    state.services.stt = { providerId: stt, model: 'nova-3' };
    state.services.llm = { providerId: llm, model: 'gemini-2.5-flash' };
    state.services.tts = { providerId: tts, model: 'flux-haley-en' };
    return { stt, llm, tts };
}
function buildDeepgramSettings(state, agent, explicitCampaign, options) {
    const sp = state.providers.find((p) => p.kind === 'stt' && p.id === state.services?.stt?.providerId) || {};
    const lp = state.providers.find((p) => p.kind === 'llm' && p.id === state.services?.llm?.providerId) || {};
    const tp = state.providers.find((p) => p.kind === 'tts' && p.id === state.services?.tts?.providerId) || {};
    const linkedCampaigns = state.campaigns.filter((campaign) => (0, campaign_assignment_1.campaignHasAgent)(campaign, agent.id));
    const assignedExplicitCampaign = explicitCampaign
        ? state.campaigns.find((campaign) => campaign.id === explicitCampaign.id && (0, campaign_assignment_1.campaignHasAgent)(campaign, agent.id))
        : undefined;
    if (explicitCampaign && !assignedExplicitCampaign) {
        throw new Error(`Selected campaign “${explicitCampaign.name}” is not explicitly assigned to agent “${agent.name}”.`);
    }
    const linkedCampaign = explicitCampaign
        ? assignedExplicitCampaign
        : linkedCampaigns.length === 1 ? linkedCampaigns[0] : undefined;
    // 1. Listen (STT) — Nova-3 / Flux v2 for Deepgram, or Faster-Whisper for Local Speech Service.
    const selectedSttModel = String(state.services?.stt?.model || '').trim();
    const isSpeechServiceStt = sp.type === 'speech_service';
    const spModels = String(sp.models || '')
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean);
    const sttModel = isSpeechServiceStt
        ? spModels.includes(selectedSttModel)
            ? selectedSttModel
            : ''
        : exports.VOICE_AGENT_STT_MODELS.includes(selectedSttModel)
            ? selectedSttModel
            : '';
    const isFluxListen = !isSpeechServiceStt && sttModel.startsWith('flux-');
    const listenProvider = {
        type: sttModel ? (isSpeechServiceStt ? 'speech_service' : sp.type === 'deepgram' ? 'deepgram' : '') : '',
        model: sttModel,
    };
    if (isFluxListen) {
        listenProvider.version = 'v2';
        listenProvider.eot_threshold = Number(agent.stt.eot);
        listenProvider.eager_eot_threshold = Number(agent.stt.eager);
        listenProvider.eot_timeout_ms = Math.round(Number(agent.stt.eotms));
        if (sttModel === 'flux-general-multi' && agent.language) {
            listenProvider.language_hints = agent.language
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
        }
        const keyterms = (agent.stt.keyterms || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        if (keyterms.length > 0)
            listenProvider.keyterms = keyterms;
    }
    const spExtra = (0, settings_builder_1.parseJsonObject)(sp.extra || '{}');
    if (spExtra.ok)
        Object.assign(listenProvider, spExtra.value);
    // Plugin extras may add provider options, but never replace the saved
    // provider/model. Nova listen accepts only the provider/model pair, so
    // Flux-only fields are stripped there to keep the payload wire-exact.
    listenProvider.type = sttModel ? (isSpeechServiceStt ? 'speech_service' : sp.type === 'deepgram' ? 'deepgram' : '') : '';
    listenProvider.model = sttModel;
    delete listenProvider.language;
    delete listenProvider.smart_format;
    if (!isFluxListen) {
        delete listenProvider.version;
        delete listenProvider.eot_threshold;
        delete listenProvider.eager_eot_threshold;
        delete listenProvider.eot_timeout_ms;
        delete listenProvider.language_hints;
        delete listenProvider.keyterms;
    }
    else {
        listenProvider.version = 'v2';
        if (sttModel !== 'flux-general-multi') {
            delete listenProvider.language_hints;
        }
    }
    const listen = { provider: listenProvider };
    if (isSpeechServiceStt && sp.endpoint && sp.endpoint.trim()) {
        const shdrs = (0, settings_builder_1.parseJsonObject)(sp.headers || '{}');
        listen.endpoint = {
            url: sp.endpoint.trim(),
            headers: shdrs.ok ? shdrs.value : {},
        };
    }
    // 2. Think (LLM)
    const selectedLlmModel = String(state.services?.llm?.model || '').trim();
    const llmModel = deepgramModelsForProviderType(lp.type || '').includes(selectedLlmModel) ? selectedLlmModel : '';
    const thinkProvider = {
        type: lp.kind === 'llm' ? lp.type || '' : '',
    };
    // Deepgram-managed selection is global; never fall back to an agent's legacy model.
    if (llmModel)
        thinkProvider.model = llmModel;
    if (lp.type === 'open_ai' && /^gpt-5/.test(llmModel)) {
        thinkProvider.reasoning_mode = agent.llm.reasoning;
    }
    else {
        thinkProvider.temperature = Number(agent.llm.temp);
    }
    const lpExtra = (0, settings_builder_1.parseJsonObject)(lp.extra || '{}');
    if (lpExtra.ok)
        Object.assign(thinkProvider, lpExtra.value);
    thinkProvider.type = lp.kind === 'llm' ? lp.type || '' : '';
    delete thinkProvider.endpoint;
    delete thinkProvider.model;
    if (llmModel)
        thinkProvider.model = llmModel;
    const campaignDispos = (0, settings_builder_1.allowedCampaignDispositionCodes)(linkedCampaign);
    const fns = agent.fnIds
        .map((id) => state.functions.find((f) => f.id === id))
        .filter((f) => Boolean(f))
        .map((f) => {
        const schemaRes = (0, settings_builder_1.parseJsonSchema)(f.params);
        const parameters = schemaRes.ok
            ? JSON.parse(JSON.stringify(schemaRes.value))
            : { type: 'object', properties: {} };
        // Wire campaign dispositions directly into set_disposition enum
        if (f.name === 'set_disposition' && campaignDispos.length > 0 && parameters.properties?.code) {
            parameters.properties.code = {
                ...parameters.properties.code,
                enum: campaignDispos,
            };
        }
        const fnDef = {
            name: f.name,
            description: f.description,
            parameters,
        };
        if (f.defer)
            fnDef.defer_until_eot = true;
        if (f.url && f.url.trim() && !options?.forceClientSideWebhooks) {
            const hdrs = (0, settings_builder_1.parseJsonObject)(f.headers);
            fnDef.endpoint = {
                url: f.url.trim(),
                method: f.method,
                headers: hdrs.ok ? hdrs.value : {},
            };
        }
        return fnDef;
    });
    const think = {
        provider: thinkProvider,
        prompt: (0, persona_1.composeBehavioralPrompt)(agent, linkedCampaign),
        functions: fns,
    };
    // LLMs are Deepgram-managed only; do not expose per-plugin BYO endpoints to agents.
    // 3. Speak (TTS)
    const selectedTtsModel = String(state.services?.tts?.model || '').trim();
    const availableTtsModels = String(tp.models || '').split(',').map((entry) => entry.trim()).filter(Boolean);
    const isDeepgramVoice = tp.type === 'deepgram' && /^(flux|aura)-/i.test(selectedTtsModel);
    const isSpeechServiceVoice = tp.type === 'speech_service' && /^(clone:[0-9a-f]{32}|[a-z]{2}_[a-z0-9]+)$/.test(selectedTtsModel);
    const ttsModel = tp.kind === 'tts' && (availableTtsModels.includes(selectedTtsModel) || isDeepgramVoice || isSpeechServiceVoice)
        ? selectedTtsModel
        : '';
    const speakProvider = {
        type: tp.kind === 'tts' ? tp.type || '' : '',
    };
    const modelKey = tp.type === 'deepgram' || tp.type === 'open_ai' || tp.type === 'speech_service' ? 'model' : tp.mk || 'model_id';
    if (tp.type && ttsModel && tp.type !== 'aws_polly') {
        speakProvider[modelKey] = ttsModel;
    }
    if (tp.type === 'deepgram' && ttsModel) {
        // Voice Agent speak provider: exactly {type, version, model}.
        // Aura voices are v1, Flux voices are v2 (the verified baseline).
        speakProvider.version = ttsModel.startsWith('flux') ? 'v2' : 'v1';
    }
    else if (tp.type === 'cartesia') {
        speakProvider.speed = Number(agent.tts.speed);
    }
    const tpExtra = (0, settings_builder_1.parseJsonObject)(tp.extra || '{}');
    if (tpExtra.ok && tp.type !== 'deepgram') {
        const extraCopy = { ...tpExtra.value };
        Object.assign(speakProvider, extraCopy);
    }
    // Plugin extras may add provider options, but the saved global choice is authoritative.
    speakProvider.type = tp.type || '';
    delete speakProvider.model;
    delete speakProvider.model_id;
    if (tp.type === 'deepgram') {
        for (const k of Object.keys(speakProvider))
            delete speakProvider[k];
        speakProvider.type = ttsModel ? 'deepgram' : '';
        if (ttsModel) {
            speakProvider.version = ttsModel.startsWith('flux') ? 'v2' : 'v1';
            speakProvider.model = ttsModel;
        }
        else {
            speakProvider.model = '';
        }
    }
    else if (tp.type && ttsModel && tp.type !== 'aws_polly') {
        speakProvider[modelKey] = ttsModel;
    }
    const speak = { provider: speakProvider };
    if (tp.endpoint && tp.endpoint.trim()) {
        const hdrs = (0, settings_builder_1.parseJsonObject)(tp.headers || '{}');
        speak.endpoint = {
            url: tp.endpoint.trim(),
            headers: hdrs.ok ? hdrs.value : {},
        };
    }
    // The saved opening supplies the identity. A library draw varies its short
    // salutation/question instead of appending a second, unrelated greeting.
    // Previews have no draw and therefore never consume the rotation.
    const variation = agent.randomGreetingEnabled !== false ? (options?.greetingText || '') : '';
    const finalGreeting = (0, opening_1.composeOpening)(agent.greeting, variation, agent.injectCampaignDisclosure, linkedCampaign?.disclosure || '');
    return {
        type: 'Settings',
        tags: ['voice-console', agent.mode, ...(linkedCampaign?.viciCampaign ? [linkedCampaign.viciCampaign] : [])],
        audio: {
            input: {
                encoding: agent.audio.inEnc,
                sample_rate: Number(agent.audio.inRate),
            },
            output: {
                encoding: agent.audio.outEnc,
                sample_rate: Number(agent.audio.outRate),
                container: 'none',
            },
        },
        agent: {
            listen,
            think,
            speak,
            greeting: finalGreeting,
        },
    };
}
