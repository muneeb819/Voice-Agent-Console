"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isPlainObject = isPlainObject;
exports.parseJsonObject = parseJsonObject;
exports.parseJsonSchema = parseJsonSchema;
exports.isValidFluxSpeed = isValidFluxSpeed;
exports.normalizeFluxSpeed = normalizeFluxSpeed;
exports.allowedCampaignDispositionCodes = allowedCampaignDispositionCodes;
exports.buildDeepgramSettings = buildDeepgramSettings;
exports.promptReachReport = promptReachReport;
exports.validateAgent = validateAgent;
exports.isValidCallingWindow = isValidCallingWindow;
exports.isValidTransferTarget = isValidTransferTarget;
exports.validateCampaign = validateCampaign;
exports.getCampaignDeploymentBlockers = getCampaignDeploymentBlockers;
exports.getCampaignCallReadinessBlockers = getCampaignCallReadinessBlockers;
exports.getDeploymentReadinessBlockers = getDeploymentReadinessBlockers;
exports.validateState = validateState;
exports.diffStates = diffStates;
exports.generateViciConfig = generateViciConfig;
const env_store_1 = require("./env-store");
const defaults_1 = require("./defaults");
const opening_1 = require("./opening");
const persona_1 = require("./persona");
const voice_pick_1 = require("./voice-pick");
const campaign_assignment_1 = require("./campaign-assignment");
function isPlainObject(val) {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}
function parseJsonObject(raw) {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return { ok: true, value: {} };
    }
    try {
        const parsed = JSON.parse(trimmed);
        if (!isPlainObject(parsed)) {
            return { ok: false, error: 'Must be a JSON object {...}, not an array or primitive' };
        }
        return { ok: true, value: parsed };
    }
    catch (err) {
        return { ok: false, error: err?.message || 'Invalid JSON syntax' };
    }
}
function parseJsonSchema(raw) {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return { ok: true, value: { type: 'object', properties: {} } };
    }
    const res = parseJsonObject(trimmed);
    if (!res.ok)
        return res;
    if (res.value.type !== 'object' || (res.value.properties !== undefined && !isPlainObject(res.value.properties))) {
        return {
            ok: false,
            error: 'Function parameters schema must have {"type":"object","properties":{...}}',
        };
    }
    const reqList = Array.isArray(res.value.required) ? res.value.required.filter(Boolean) : [];
    return {
        ok: true,
        value: {
            type: 'object',
            properties: res.value.properties || {},
            ...(reqList.length > 0 ? { required: reqList } : {}),
        },
    };
}
function isValidFluxSpeed(speed) {
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 1.5)
        return false;
    const scaled = Math.round(speed * 20);
    return Math.abs(speed * 20 - scaled) < 1e-6;
}
// Flux TTS accepts speed only in 0.05 increments. Settings can also arrive
// from imported or older browser state, so normalize before sending them to
// Deepgram instead of allowing a speak failure to terminate the greeting.
function normalizeFluxSpeed(speed) {
    const safeSpeed = Number.isFinite(speed) ? speed : 1;
    const clamped = Math.min(1.5, Math.max(0.5, safeSpeed));
    return Math.round(clamped * 20) / 20;
}
function allowedCampaignDispositionCodes(campaign) {
    return String(campaign?.dispos || '')
        .split(/[ ,\t\r\n]+/)
        .map((code) => code.trim().toUpperCase())
        .filter(Boolean)
        .filter((code, index, all) => all.indexOf(code) === index);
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
        : defaults_1.VOICE_AGENT_STT_MODELS.includes(selectedSttModel)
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
    const spExtra = parseJsonObject(sp.extra || '{}');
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
        const shdrs = parseJsonObject(sp.headers || '{}');
        listen.endpoint = {
            url: sp.endpoint.trim(),
            headers: shdrs.ok ? shdrs.value : {},
        };
    }
    // 2. Think (LLM)
    const selectedLlmModel = String(state.services?.llm?.model || '').trim();
    const llmModel = (0, defaults_1.deepgramModelsForProviderType)(lp.type || '').includes(selectedLlmModel) ? selectedLlmModel : '';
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
    const lpExtra = parseJsonObject(lp.extra || '{}');
    if (lpExtra.ok)
        Object.assign(thinkProvider, lpExtra.value);
    thinkProvider.type = lp.kind === 'llm' ? lp.type || '' : '';
    delete thinkProvider.endpoint;
    delete thinkProvider.model;
    if (llmModel)
        thinkProvider.model = llmModel;
    const campaignDispos = allowedCampaignDispositionCodes(linkedCampaign);
    const fns = agent.fnIds
        .map((id) => state.functions.find((f) => f.id === id))
        .filter((f) => Boolean(f))
        .map((f) => {
        const schemaRes = parseJsonSchema(f.params);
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
            const hdrs = parseJsonObject(f.headers);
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
    // A bot's own voice wins when the chosen TTS provider can speak it; otherwise the global voice is used.
    const botVoice = String(agent.tts?.voice || '').trim();
    const selectedTtsModel = botVoice && (0, voice_pick_1.voiceFitsProvider)(botVoice, tp.type || '') ? botVoice : String(state.services?.tts?.model || '').trim();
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
    const tpExtra = parseJsonObject(tp.extra || '{}');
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
            // Flux voices take the bot's own speed and expressivity on live calls
            // (Deepgram: speed 0.5-1.5 in 0.05 steps; expressivity -2..2, 0 = the voice's tuned delivery).
            if (ttsModel.startsWith('flux')) {
                const speed = normalizeFluxSpeed(Number(agent.tts.speed));
                if (speed !== 1)
                    speakProvider.speed = speed;
                const expr = Math.round(Number(agent.tts.expr));
                if (Number.isInteger(expr) && expr >= -2 && expr <= 2 && expr !== 0)
                    speakProvider.expressivity = expr;
            }
        }
        else {
            speakProvider.model = '';
        }
    }
    else if (tp.type && ttsModel && tp.type !== 'aws_polly') {
        speakProvider[modelKey] = ttsModel;
    }
    const speak = { provider: speakProvider };
    // Self-hosted voice (the operator's own speech service on their GPU server):
    // Deepgram calls it as an OpenAI-compatible endpoint. The provider's endpoint
    // must be the server's public HTTPS address; the bot's expressiveness and
    // variation ride along as query parameters (Chatterbox exaggeration/temperature).
    const selfHostedBase = String(tp.endpoint || '').trim().replace(/\/+$/, '').replace(/\/v1\/audio\/speech$/, '');
    if (tp.type === 'speech_service' && ttsModel) {
        for (const k of Object.keys(speakProvider))
            delete speakProvider[k];
        speakProvider.type = 'open_ai';
        speakProvider.model = ttsModel.startsWith('clone:') ? 'chatterbox' : 'kokoro';
        speakProvider.voice = ttsModel;
        const q = new URLSearchParams({
            speed: String(Math.min(4, Math.max(0.25, Number(agent.tts.speed) || 1))),
            exaggeration: String(Math.min(2, Math.max(0.25, Number(agent.tts.expressiveness ?? 0.5)))),
            temperature: String(Math.min(1.5, Math.max(0.3, Number(agent.tts.variation ?? 0.8)))),
        });
        speak.endpoint = /^https:\/\//i.test(selfHostedBase)
            ? { url: `${selfHostedBase}/v1/audio/speech?${q.toString()}`, headers: { Authorization: 'Bearer {{SPEECH_SERVICE_API_KEY}}' } }
            : { url: '', headers: {} };
    }
    else if (tp.endpoint && tp.endpoint.trim()) {
        const hdrs = parseJsonObject(tp.headers || '{}');
        speak.endpoint = {
            url: tp.endpoint.trim(),
            headers: hdrs.ok ? hdrs.value : {},
        };
    }
    // The saved opening supplies the identity. A library draw varies its short
    // salutation/question instead of appending a second, unrelated greeting.
    // Previews have no draw and therefore never consume the rotation.
    // A call's greeting is one short line picked from the bot's greeting list
    // (or the library), spoken alone; the introduction comes after the caller
    // answers. Without a picked line the saved opening is used as before.
    const variation = agent.randomGreetingEnabled !== false ? (options?.greetingText || '') : '';
    const pickedLine = String(options?.openingLine || '').trim();
    const finalGreeting = pickedLine
        ? (0, opening_1.composeOpening)((0, opening_1.localizeGreeting)(pickedLine, linkedCampaign?.tz), '', agent.injectCampaignDisclosure, linkedCampaign?.disclosure || '')
        : (0, opening_1.composeOpening)(agent.greeting, variation, agent.injectCampaignDisclosure, linkedCampaign?.disclosure || '');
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
/** What of an agent's saved instructions and a campaign's rules reaches a phone call. */
function promptReachReport(agent, campaign) {
    const greeting = (0, opening_1.composeOpening)(agent.greeting, '', agent.injectCampaignDisclosure, campaign.disclosure || '');
    return (0, persona_1.callPromptReport)(agent, campaign, greeting ? (0, opening_1.openingInstruction)(greeting).length : 0);
}
function validateAgent(state, agent) {
    const items = [];
    const push = (ok, message, warnOnly = false) => {
        items.push({
            level: ok ? 'ok' : warnOnly ? 'wn' : 'er',
            icon: ok ? '✓' : warnOnly ? '!' : '✗',
            scope: `Agent "${agent.name}"`,
            message,
        });
    };
    const sp = state.providers.find((p) => p.kind === 'stt' && p.id === state.services?.stt?.providerId);
    const lp = state.providers.find((p) => p.kind === 'llm' && p.id === state.services?.llm?.providerId);
    const tp = state.providers.find((p) => p.kind === 'tts' && p.id === state.services?.tts?.providerId);
    const sttModel = String(state.services?.stt?.model || '');
    const llmModel = String(state.services?.llm?.model || '');
    const ttsModel = String(state.services?.tts?.model || '');
    push(Boolean(sp), 'One global STT provider is selected in Plug-Ins');
    push(Boolean(lp), 'One global LLM provider is selected in Plug-Ins');
    push(Boolean(tp), 'One global TTS provider is selected in Plug-Ins');
    const ownVoice = String(agent.tts?.voice || '').trim();
    if (ownVoice) {
        push((0, voice_pick_1.voiceFitsProvider)(ownVoice, tp?.type || ''), `This bot's own voice "${ownVoice}" can be spoken by the selected TTS provider (otherwise the global voice is used)`);
    }
    // STT validations
    const isLocalStt = Boolean(sp && sp.type === 'speech_service');
    const spAllowedStt = sp ? sp.models.split(',').map((s) => s.trim()).filter(Boolean) : [];
    push(Boolean(sp && sp.type === 'deepgram'), isLocalStt
        ? 'Global STT is set to Local Speech Service, but Deepgram Voice Agent can only listen with Deepgram models. Set STT to Deepgram Nova-3 or Flux (your local voice and Deepgram LLM keep working)'
        : 'Global STT provider is Deepgram (required by Voice Agent API)');
    push(Boolean(sp &&
        (isLocalStt
            ? spAllowedStt.includes(sttModel)
            : defaults_1.VOICE_AGENT_STT_MODELS.includes(sttModel))), isLocalStt
        ? `Global STT model "${sttModel || 'not selected'}" is supported by Local Speech Service`
        : `Global STT model "${sttModel || 'not selected'}" is supported by Voice Agent (Nova-3 or Flux v2)`);
    // Drafts from the editor can carry a missing or non-text field; validate it as text.
    const greetingText = typeof agent.greeting === 'string' ? agent.greeting : '';
    const promptText = typeof agent.prompt === 'string' ? agent.prompt : '';
    push(greetingText.trim().length > 10, 'Greeting is set (> 10 chars)');
    const maxPromptOk = promptText.trim().length > 0 && promptText.length <= 25000;
    push(maxPromptOk, 'System prompt is non-empty and within Deepgram 25,000-char managed limit');
    // Over budget, the composer shortens the instructions from the END, so newly
    // added lines were dropped without any warning. Report it per campaign.
    for (const campaign of state.campaigns.filter((c) => (0, campaign_assignment_1.campaignHasAgent)(c, agent.id))) {
        const r = promptReachReport(agent, campaign);
        if (r.instructionsCutChars > 0) {
            push(false, `On campaign “${campaign.name}”, the last ${r.cutLines.length} line(s) of the bot instructions (${r.instructionsCutChars.toLocaleString('en-US')} characters) do not reach calls — shorten the instructions or the campaign rules`);
        }
        else if (r.callWillFail) {
            push(false, `On campaign “${campaign.name}”, the call prompt is ${r.phoneChars.toLocaleString('en-US')} characters with the opening — over the 25,000 limit, so calls cannot start`);
        }
    }
    if (sttModel.startsWith('flux')) {
        const eot = Number(agent.stt.eot);
        const eager = Number(agent.stt.eager);
        const eotms = Number(agent.stt.eotms);
        push(eot >= 0.5 && eot <= 1.0, `Flux STT eot_threshold (${eot}) is within 0.5–1.0`);
        push(eager >= 0.3 && eager <= 0.9, `Flux STT eager_eot_threshold (${eager}) is within 0.3–0.9`);
        push(eager <= eot, `eager_eot_threshold (${eager}) ≤ eot_threshold (${eot})`);
        push(Number.isInteger(eotms) && eotms >= 500, `eot_timeout_ms (${eotms} ms) is a valid integer ≥ 500`);
        push(!agent.stt.smartFormat, 'smart_format is disabled (not supported with Flux v2 STT)');
    }
    // LLM validations (strictly Deepgram-managed LLM providers & models)
    const dgManagedProviders = ['open_ai', 'anthropic', 'google', 'groq', 'nvidia'];
    push(Boolean(lp && dgManagedProviders.includes(lp.type) && !lp.endpoint.trim()), `Selected global LLM provider (${lp?.name || 'none'}) is natively managed by Deepgram (no BYO endpoint)`);
    const allowedModels = lp ? (0, defaults_1.deepgramModelsForProviderType)(lp.type) : [];
    push(Boolean(lp && allowedModels.includes(llmModel)), `Selected global LLM model "${llmModel || 'not selected'}" is offered by the chosen Deepgram-managed provider`);
    // TTS validations
    const ttsNeedsEndpoint = Boolean(tp && !['deepgram', 'cartesia'].includes(tp.type));
    push(Boolean(tp && (!ttsNeedsEndpoint || tp.endpoint.trim())), `TTS endpoint configured where required (${tp?.type || 'no provider'})`);
    const tpModelList = tp ? tp.models.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const ttsModelBelongs = Boolean(tp &&
        ttsModel &&
        (tpModelList.includes(ttsModel) ||
            (tp.type === 'deepgram' && /^(flux|aura)-/i.test(ttsModel)) ||
            (tp.type === 'speech_service' && /^(clone:[0-9a-f]{32}|[a-z]{2}_[a-z0-9]+)$/.test(ttsModel))));
    push(ttsModelBelongs, `Selected global TTS model "${ttsModel || 'not selected'}" belongs to the chosen provider`);
    if (tp?.type === 'speech_service') {
        push(/^https:\/\/[^\s/]+/i.test(String(tp.endpoint || '').trim()), 'Self-hosted voice on calls: set the speech provider endpoint to your speech server\'s public HTTPS address (for example https://speech.example.com), so Deepgram can reach it', true);
    }
    if (tp?.type === 'deepgram') {
        const isFluxOrAura = Boolean(ttsModel.startsWith('flux-') || ttsModel.startsWith('aura-'));
        const speakVersion = ttsModel.startsWith('flux-') ? 'v2' : 'v1';
        push(isFluxOrAura, `Deepgram speak model "${ttsModel || 'not selected'}" is a recognized Flux/Aura voice`);
        push(isFluxOrAura, `Speak provider sends only {type:"deepgram", version:"${speakVersion}", model:"${ttsModel || '…'}"}`, !isFluxOrAura);
        if (ttsModel.startsWith('flux-')) {
            const spd = Number(agent.tts.speed);
            push(isValidFluxSpeed(spd), `Flux TTS speed (${spd}) is in 0.5–1.5 (0.05 increments)`);
            const expr = Number(agent.tts.expr);
            push(Number.isInteger(expr) && expr >= -2 && expr <= 2, `Flux TTS expressivity (${expr}) is an integer in -2..+2`);
        }
        else if (ttsModel.startsWith('aura-')) {
            const spd = Number(agent.tts.speed);
            push(spd >= 0.7 && spd <= 1.5, `Aura TTS speed (${spd}) is within 0.7–1.5`);
        }
    }
    const hasPlaceholderVoice = Boolean(tp && (tp.endpoint.includes('{voice_id}') || tp.extra.includes('"VOICE_ID"')));
    push(!hasPlaceholderVoice, 'TTS endpoint/extra has no unreplaced {voice_id} or VOICE_ID placeholder', true);
    // JSON syntax & object schema checks
    const providersValidJson = [sp, lp, tp].every((p) => Boolean(p && parseJsonObject(p.headers).ok && parseJsonObject(p.extra).ok));
    const fnsForAgent = agent.fnIds
        .map((id) => state.functions.find((f) => f.id === id))
        .filter((f) => Boolean(f));
    const fnsValidJson = fnsForAgent.every((f) => parseJsonSchema(f.params).ok && parseJsonObject(f.headers).ok);
    push(providersValidJson && fnsValidJson, 'All linked plug-in JSON objects and function JSON schemas are valid');
    // Call lifecycle & compliance checks
    const fnNames = fnsForAgent.map((f) => f.name);
    // QA reviewers are intentionally excluded from the telephone path. They are
    // still selectable in browser tests for every campaign, but must not be
    // marked unhealthy for declining bridge/transfer capabilities.
    const isQaReviewAgent = agent.id === 'a_qa';
    push(agent.acceptViciCalls || isQaReviewAgent, isQaReviewAgent ? 'QA review agent — VICIdial bridge intentionally disabled' : 'Bridge VICIdial call-connect & lead hydration enabled', agent.mode === 'outbound' && !isQaReviewAgent);
    push(fnNames.includes('transfer_to_live_agent') || isQaReviewAgent, isQaReviewAgent ? 'QA review agent — live transfer intentionally disabled' : 'transfer_to_live_agent function enabled');
    push(!fnNames.includes('transfer_to_live_agent') || /transfer_to_live_agent/i.test(agent.prompt) || isQaReviewAgent, 'System prompt specifies when to call transfer_to_live_agent');
    push(/(dnc|do not call|take me off|stop)/i.test(agent.prompt), 'System prompt handles Do-Not-Call requests');
    push(fnNames.includes('end_call'), 'end_call function enabled');
    push(Number(agent.audio.inRate) === 8000, '8000 Hz input sample rate matches Asterisk/VICIdial telephony', true);
    push(state.campaigns.some((c) => (0, campaign_assignment_1.campaignHasAgent)(c, agent.id)), 'Explicitly assigned to at least one campaign before deployment');
    return items;
}
function isValidCallingWindow(start, end, tz) {
    const parseHhMm = (raw) => {
        if (typeof raw !== 'string')
            return null;
        const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim());
        if (!m)
            return null;
        return Number(m[1]) * 60 + Number(m[2]);
    };
    const s = parseHhMm(start);
    const e = parseHhMm(end);
    if (s === null || e === null || s >= e)
        return false;
    if (tz !== undefined) {
        const zone = String(tz || '').trim();
        if (!zone)
            return false;
        try {
            Intl.DateTimeFormat(undefined, { timeZone: zone });
        }
        catch {
            return false;
        }
    }
    return true;
}
function isValidTransferTarget(xferType, target) {
    const t = String(target ?? '').trim();
    if (!t || t.length > 32)
        return false;
    if (/[;<>&|`$\\\r\n]/.test(t))
        return false;
    const kind = String(xferType || '').trim();
    if (kind === 'ingroup')
        return /^[A-Za-z0-9_-]{1,32}$/.test(t);
    if (kind === 'extension')
        return /^[A-Za-z0-9_*#-]{1,32}$/.test(t);
    if (kind === 'number') {
        if (!/^\+?[0-9][0-9\s().-]{2,24}$/.test(t))
            return false;
        const digits = t.replace(/\D/g, '');
        return digits.length >= 3 && digits.length <= 15;
    }
    return false;
}
function validateCampaign(state, campaign) {
    const items = [];
    const push = (ok, message, warnOnly = false) => {
        items.push({
            level: ok ? 'ok' : warnOnly ? 'wn' : 'er',
            icon: ok ? '✓' : warnOnly ? '!' : '✗',
            scope: `Campaign "${campaign.name}"`,
            message,
        });
    };
    const viciCampaign = String(campaign.viciCampaign || '').trim();
    const xferTarget = String(campaign.xferTarget || '').trim();
    const complianceRules = String(campaign.complianceRules || '').trim();
    const allowedDispositions = allowedCampaignDispositionCodes(campaign);
    const assignedAgents = (0, campaign_assignment_1.campaignAgentIds)(campaign).map((id) => state.agents.find((a) => a.id === id)).filter((a) => Boolean(a));
    push(Boolean(viciCampaign), 'VICIdial campaign ID is set');
    push(isValidTransferTarget(campaign.xferType, xferTarget), 'Live-agent transfer target (ingroup/extension/number) is set');
    push(Boolean(campaign.dnc), 'DNC scrub is enabled');
    // Recording notice: always required for Medicare campaigns (CMS recording/disclaimer rules); optional elsewhere,
    // checked only when a bot of the campaign is set to speak it.
    const isMedicare = /medicare/i.test(`${campaign.name || ''} ${viciCampaign || ''}`);
    if (isMedicare || assignedAgents.some((a) => a.injectCampaignDisclosure))
        push(Boolean(String(campaign.disclosure || '').trim()), isMedicare ? 'Call recording disclosure line is present (required for Medicare)' : 'Recording notice is turned on, and its text is written', true);
    push(isValidCallingWindow(campaign.start, campaign.end, campaign.tz), `Calling window valid (${campaign.start} – ${campaign.end})`);
    push(assignedAgents.length > 0 && assignedAgents.length === (0, campaign_assignment_1.campaignAgentIds)(campaign).length, 'Explicitly assigned to at least one existing bot agent');
    push(allowedDispositions.length > 0, 'At least one allowed VICIdial disposition code is configured');
    const transferFunction = state.functions.find((fn) => fn.name === 'transfer_to_live_agent');
    const transferEnabled = Boolean(transferFunction && assignedAgents.some((agent) => agent.fnIds.includes(transferFunction.id)));
    push(!transferEnabled || allowedDispositions.includes('XFER'), 'XFER is in the allowed disposition list when live-agent transfer is enabled');
    push(complianceRules.length >= 20 && complianceRules.length <= 8000 && !/^REVIEW REQUIRED\b/i.test(complianceRules), 'Campaign-specific compliance & rules are written and reviewed (20–8,000 characters)');
    return items;
}
function getCampaignDeploymentBlockers(state, campaign) {
    return validateCampaign(state, campaign)
        .filter((item) => item.level === 'er')
        .map((item) => item.message);
}
function getCampaignCallReadinessBlockers(state, campaign, selectedAgent) {
    const blockers = getCampaignDeploymentBlockers(state, campaign).map((message) => `Campaign “${campaign.name}”: ${message}.`);
    const agent = selectedAgent || (0, campaign_assignment_1.primaryCampaignAgent)(state, campaign);
    if (!agent)
        return [...new Set([...blockers, `Campaign “${campaign.name}” is not assigned to an existing bot agent.`])];
    if (!(0, campaign_assignment_1.campaignHasAgent)(campaign, agent.id))
        return [...new Set([...blockers, `Agent “${agent.name}” is not assigned to campaign “${campaign.name}”.`])];
    blockers.push(...validateAgent(state, agent)
        .filter((item) => item.level === 'er')
        .map((item) => `Agent “${agent.name}”: ${item.message}.`));
    return [...new Set(blockers)];
}
function getDeploymentReadinessBlockers(state) {
    const blockers = [];
    for (const item of validateViciSip(state.vici)) {
        if (item.level === 'er')
            blockers.push(`VICIdial SIP: ${item.message}.`);
    }
    for (const agent of state.agents) {
        if (!state.campaigns.some((campaign) => (0, campaign_assignment_1.campaignHasAgent)(campaign, agent.id))) {
            blockers.push(`Agent “${agent.name}” must be explicitly assigned to at least one campaign.`);
        }
        blockers.push(...validateAgent(state, agent)
            .filter((item) => item.level === 'er')
            .map((item) => `Agent “${agent.name}”: ${item.message}.`));
    }
    for (const campaign of state.campaigns) {
        for (const message of getCampaignDeploymentBlockers(state, campaign)) {
            blockers.push(`Campaign “${campaign.name}”: ${message}.`);
        }
    }
    return [...new Set(blockers)];
}
function validateViciSip(v) {
    if (v.sipConnectionMode === 'static_peer')
        return [];
    const items = [];
    const push = (ok, message, warnOnly = false) => {
        items.push({
            level: ok ? 'ok' : warnOnly ? 'wn' : 'er',
            icon: ok ? '✓' : warnOnly ? '!' : '✗',
            scope: 'VICIdial SIP',
            message,
        });
    };
    const bridgeHost = String(v.bridgeHost || '').trim();
    const loopbackBridge = !bridgeHost || /^(?:localhost|0\.0\.0\.0|127\.|::1$|\[::1\]$|::|\[::\])/i.test(bridgeHost);
    push(Boolean(String(v.sipRegistrarHost || '').trim()), 'SIP registrar host is set');
    push(Boolean(String(v.sipUsername || '').trim()), 'SIP username is set');
    push(v.sipTransportProtocol === 'udp', 'SIP registration transport is UDP');
    push(!loopbackBridge, 'Bridge Host is public/reachable (not loopback or 0.0.0.0)');
    push(Boolean((0, env_store_1.getSecret)('VICI_SIP_PASSWORD')), 'VICI_SIP_PASSWORD is configured in server secrets');
    return items;
}
function validateState(state) {
    const results = [];
    results.push(...validateViciSip(state.vici));
    for (const agent of state.agents) {
        results.push(...validateAgent(state, agent));
    }
    for (const campaign of state.campaigns) {
        results.push(...validateCampaign(state, campaign));
    }
    return results;
}
function diffStates(prev, next) {
    const changes = [];
    const sections = [
        { key: 'agents', label: 'agent' },
        { key: 'campaigns', label: 'campaign' },
        { key: 'providers', label: 'plug-in' },
        { key: 'functions', label: 'function' },
    ];
    for (const { key, label } of sections) {
        const oldMap = new Map(prev[key].map((x) => [x.id, x]));
        const newMap = new Map(next[key].map((x) => [x.id, x]));
        for (const item of next[key]) {
            if (!oldMap.has(item.id)) {
                changes.push(`+ Added ${label}: ${item.name}`);
            }
            else if (JSON.stringify(oldMap.get(item.id)) !== JSON.stringify(item)) {
                const oldItem = oldMap.get(item.id);
                const renameNote = oldItem.name !== item.name ? ` (renamed from "${oldItem.name}")` : '';
                changes.push(`✎ Updated ${label}: ${item.name}${renameNote}`);
            }
        }
        for (const item of prev[key]) {
            if (!newMap.has(item.id)) {
                changes.push(`- Removed ${label}: ${item.name}`);
            }
        }
    }
    if (JSON.stringify(prev.vici) !== JSON.stringify(next.vici)) {
        changes.push('✎ Updated VICIdial / dialer bridge configuration');
    }
    if (JSON.stringify(prev.tests) !== JSON.stringify(next.tests)) {
        changes.push('✎ Updated scenario test cases');
    }
    return changes;
}
function generateViciConfig(state) {
    const v = state.vici;
    // Asterisk runs on the same host, so it must reach the port this process
    // actually listens on (PORT may differ from the historical 533 default).
    const configuredPort = Number(process.env.PORT);
    const consolePort = Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : 533;
    const nonAgentUrl = `${v.viciBaseUrl}${v.nonAgentApiPath}`;
    const agentApiUrl = `${v.viciBaseUrl}${v.agentApiPath}`;
    const campaignLines = state.campaigns
        .map((c, idx) => {
        const pool = (0, campaign_assignment_1.campaignAgentIds)(c).map((id) => state.agents.find((a) => a.id === id)?.name || id).join(', ');
        const slot = (0, campaign_assignment_1.campaignSlot)(c, idx);
        const ext = (0, campaign_assignment_1.campaignExtension)(v.aiExten, c, idx);
        const xferNote = c.xferType === 'ingroup'
            ? `Agent API ra_call_control (stage=INGROUPTRANSFER, ingroup_choices=${c.xferTarget}) -> preserves Vici lead screen-pop`
            : `Agent API ra_call_control (stage=EXTENSIONTRANSFER, consultative=NO, exten=${c.xferTarget})`;
        return [
            `; [Campaign slot ${slot}: ${c.name}]`,
            `;   VICIdial Campaign ID : ${c.viciCampaign || '(unset)'} | Lists: ${c.lists || '(none)'} | Max Concurrent: ${c.maxCallsEnabled === false ? 'no campaign limit' : c.maxCalls}`,
            `;   Assigned Bot Pool    : ${pool || '(missing)'}`,
            `;   Phone Bots (in turn) : ${(0, campaign_assignment_1.phoneBotPool)(state, c).map((a) => a.name).join(', ') || '(missing)'}`,
            `;   Remote Agent Exten   : ${ext} (Remote Agent User: ${Number(v.remoteAgentUser || 9001) + slot - 1})`,
            `;   Live Closer Transfer : ${xferNote}`,
            `;   Allowed Dispositions : ${c.dispos}`,
            `;   Campaign Rules       : ${String(c.complianceRules || '').trim() ? `${String(c.complianceRules).trim().length} characters; injected into the assigned bot prompt` : 'MISSING — deployment blocked'}`,
        ].join('\n');
    })
        .join('\n;\n');
    const sipCarrierBlock = [
        `; === SIP + RTP MODE (${String(v.sipConnectionMode || 'static_peer').toUpperCase()}) ===`,
        `; Static Peer: configure host=${v.bridgeHost}, port=${v.sipPort} and restrict source IPs.`,
        `; Registration: Asterisk peer must be dynamic and accept REGISTER for ${v.sipUsername || '<sip-username>'}.`,
        `; Hybrid: configure both the static peer and dynamic registration account.`,
        `; Registration credentials are server-side only (VICI_SIP_PASSWORD); never paste them into this export.`,
        `; This sample uses chan_sip syntax. For PJSIP, create an endpoint + auth + aor and map its contact to this bridge.`,
        `; 1) VICIdial Admin -> Admin -> Carriers -> Add New Carrier:`,
        `;    Carrier ID: AIBRIDGE | Registration String: (blank) | Server IP: ALL`,
        `;    Account Entry:`,
        `[ai-bridge]`,
        `disallow=all`,
        `allow=ulaw`,
        `type=friend`,
        `host=${v.bridgeHost}`,
        `port=${v.sipPort}`,
        `dtmfmode=rfc2833`,
        `context=trunkinbound`,
        `nat=force_rport,comedia`,
        `canreinvite=no`,
        `directmedia=no`,
        `qualify=yes`,
        `insecure=port,invite`,
        ``,
        `;    Dialplan Entry (under the same Carrier):`,
        `exten => _${v.aiExten}.,1,NoOp(VICIdial AI Bot SIP -> Ext \${EXTEN} | ViciCID: \${CALLERID(name)} | Phone: \${CALLERID(num)})`,
        ` same => n,SIPAddHeader(X-Vici-CallName: \${CALLERID(name)})`,
        ` same => n,SIPAddHeader(X-Vici-UniqueID: \${CHANNEL(uniqueid)})`,
        ` same => n,SIPAddHeader(X-Vici-Channel: \${CHANNEL})`,
        ` same => n,SIPAddHeader(X-Vici-Exten: \${EXTEN})`,
        `; Call screening: relay the native AMD result stored by MMA AMD extension 8370 (empty when AMD did not run)`,
        ` same => n,Set(MMA_AMD=\${DB_DELETE(MMA_AMD/\${CALLERID(name)})})`,
        ` same => n,ExecIf($["\${MMA_AMD}" != ""]?SIPAddHeader(X-MMA-AMD: \${CUT(MMA_AMD,/,1-2)}))`,
        ` same => n,ExecIf($["\${CUT(MMA_AMD,/,3)}" != ""]?SIPAddHeader(X-MMA-AMD-Sig: \${CUT(MMA_AMD,/,3)}))`,
        ` same => n,Dial(SIP/\${EXTEN}@ai-bridge,60,tTo)`,
        ` same => n,Hangup()`,
    ].join('\n');
    const audioSocketBlock = [
        `; === OPTION B (Asterisk 18+ on ViciBox 11/12): Native AudioSocket TCP Mode ===`,
        `; Verify module first: asterisk -rx "module show like audiosocket"`,
        `; /api/vici/register-call returns a canonical 36-char RFC4122 UUID & pre-hydrates the VICIdial lead!`,
        `exten => _${v.aiExten}.,1,NoOp(VICIdial AI Bot AudioSocket -> \${EXTEN} | ViciCID: \${CALLERID(name)})`,
        ` same => n,Answer()`,
        ` same => n,Set(CHANNEL(audioreadformat)=slin)`,
        ` same => n,Set(CHANNEL(audiowriteformat)=slin)`,
        ` same => n,Set(MMA_AMD=\${DB_DELETE(MMA_AMD/\${CALLERID(name)})})`,
        ` same => n,Set(_BRIDGE_UUID=\${CURL(http://${v.bridgeHost}:${consolePort}/api/vici/register-call,uniqueid=\${CHANNEL(uniqueid)}&vici_cid=\${URIENCODE(\${CALLERID(name)})}&phone=\${URIENCODE(\${CALLERID(num)})}&exten=\${EXTEN}&channel=\${URIENCODE(\${CHANNEL})}&amd=\${URIENCODE(\${CUT(MMA_AMD,/,1-2)})}&amd_sig=\${CUT(MMA_AMD,/,3)})})`,
        ` same => n,GotoIf($["\${LEN(\${_BRIDGE_UUID})}" != "36"]?bridge_down)`,
        ` same => n,AudioSocket(\${_BRIDGE_UUID},${v.bridgeHost}:${v.bridgePort})`,
        ` same => n,Hangup()`,
        `; Failsafe: the console did not hand back a session id (console down or unreachable). End cleanly and log it,`,
        `; so the dialer records a failed leg instead of the caller hearing dead air.`,
        ` same => n(bridge_down),NoOp(AI bridge unavailable for \${EXTEN}: no session id from register-call)`,
        ` same => n,Playback(sorry-youre-having-problems&goodbye)`,
        ` same => n,Hangup()`,
    ].join('\n');
    const dialplanBlock = v.transport === 'sip_trunk'
        ? `${sipCarrierBlock}\n\n${audioSocketBlock}`
        : `${audioSocketBlock}\n\n${sipCarrierBlock}`;
    return [
        `; ============================================================================`,
        `; VICIdial <-> Voice Agent Bridge Configuration (Active Primary: ${v.transport === 'sip_trunk' ? 'SIP/RTP :' + v.sipPort : 'AudioSocket :' + v.bridgePort})`,
        `; Both listeners (:9092 AudioSocket TCP & :${v.sipPort} SIP/RTP UDP) run simultaneously!`,
        `; ============================================================================`,
        campaignLines,
        ``,
        `; === VICIdial Admin Setup Checklist (Co-Located on ViciBox ${v.bridgeHost}) ===`,
        `; SIP connection model: ${v.sipConnectionMode || 'static_peer'}; registrar ${v.sipRegistrarHost || '(unset)'}:${v.sipRegistrarPort || 5060}; user ${v.sipUsername || '(unset)'}`,
        `; 1. Users -> API User "${v.apiUser}": User Level=8, Modify Leads=1, Modify Lists=1, Agent API Access=1`,
        `; 2. Remote Agents -> Create Remote Agent User ${v.remoteAgentUser} (Lines=${state.campaigns[0]?.maxCalls || 10}, External Exten=${state.campaigns[0] ? (0, campaign_assignment_1.campaignExtension)(v.aiExten, state.campaigns[0], 0) : `${v.aiExten}1`}, On-Hook=N, Status=ACTIVE, Inbound Groups="${v.inIngroup}")`,
        `; 3. Inbound Groups -> Create Closer In-Group "${state.campaigns[0]?.xferTarget || 'FE_CLOSERS'}" & enable in Campaign "Allowed Transfer Groups"`,
        `; 4. Fronter -> Verifier -> Closer Route: Fronter bots transfer into In-Group "${v.inIngroup}" (routed to Remote Agent ${v.remoteAgentUser} / exten ${state.campaigns[0] ? (0, campaign_assignment_1.campaignExtension)(v.aiExten, state.campaigns[0], 0) : `${v.aiExten}1`}, preserving Y/V caller_code + lead_id); Verifier bot hydrates lead, verifies eligibility, writes closer screen-pop notes via update_lead, and transfers verified calls to "${state.campaigns[0]?.xferTarget || 'FE_CLOSERS'}" via ra_call_control`,
        ``,
        dialplanBlock,
        ``,
        `; === Call Lifecycle Executed by Bridge Server ===`,
        `; 1. On Connect : Extracts 20-char caller_code & lead_id from VICIdial CALLERID(name) (VmmddhhmmssLLLLLLLLL)`,
        `; 2. Hydrate    : GET ${nonAgentUrl}?function=lead_all_info (fallback: lead_field_info) &user=${v.apiUser}&source=${v.source}`,
        `; 3. Converse   : Opens Deepgram Voice Agent WebSocket (8000 Hz) with hydrated lead prompt + campaign disclosure`,
        `; 4. Transfer   : Saves AI qualification notes via update_lead, then GET ${agentApiUrl}?function=ra_call_control&stage=INGROUPTRANSFER|EXTENSIONTRANSFER`,
        `; 5. Dispo/DNC  : Updates status via ${nonAgentUrl} (update_lead + add_dnc_phone) & releases Remote Agent via ${agentApiUrl} (stage=HANGUP)`,
        ``,
        `# === Bridge Server .env (Co-Located on ViciBox) ===`,
        `PORT=${consolePort}`,
        `# Set HOST explicitly for remote access after configuring authentication`,
        `HOST=127.0.0.1`,
        `DEEPGRAM_API_KEY=***`,
        `VICI_API_PASS=***`,
        `AMI_SECRET=***`,
        `AUDIOSOCKET_PORT=${v.bridgePort}`,
        `BRIDGE_SIP_PORT=${v.sipPort}`,
        `VICI_SIP_PASSWORD=***  # Required for registration/hybrid only`,
    ].join('\n');
}
