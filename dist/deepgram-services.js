"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildDeepgramServiceStatus = buildDeepgramServiceStatus;
const env_store_1 = require("./env-store");
const SERVICE_META = {
    stt: {
        label: 'Speech-to-Text (STT)',
        stage: 'Listen',
        endpoint: 'wss://agent.deepgram.com/v1/agent/converse (listen) · https://api.deepgram.com/v1/listen for batch jobs',
    },
    llm: {
        label: 'Large Language Model (LLM)',
        stage: 'Think',
        endpoint: 'wss://agent.deepgram.com/v1/agent/converse (think) · Deepgram-managed model catalog',
    },
    tts: {
        label: 'Text-to-Speech (TTS)',
        stage: 'Speak',
        endpoint: 'https://api.deepgram.com/v2/speak (Flux v2) · https://api.deepgram.com/v1/speak (Aura)',
    },
};
function findSelectedProvider(state, kind) {
    const id = String(state.services?.[kind]?.providerId || '');
    if (!id)
        return null;
    return (state.providers || []).find((p) => p.kind === kind && p.id === id) || null;
}
/**
 * Deepgram serves the selected provider when it is its own STT/TTS provider, or
 * always for the LLM stage because the console only allows models that Deepgram
 * hosts inside the Voice Agent.
 */
function isRoutedViaDeepgram(kind, provider) {
    if (kind === 'llm')
        return Boolean(provider);
    return provider?.type === 'deepgram';
}
function keyVariableFor(kind, provider) {
    if (!provider)
        return 'DEEPGRAM_API_KEY';
    if (kind === 'llm')
        return 'DEEPGRAM_API_KEY';
    if (provider.type === 'deepgram')
        return 'DEEPGRAM_API_KEY';
    if (provider.type === 'speech_service')
        return 'SPEECH_SERVICE_API_KEY';
    if (provider.type === 'eleven_labs')
        return 'ELEVENLABS_API_KEY';
    if (provider.type === 'cartesia')
        return 'CARTESIA_API_KEY';
    if (provider.type === 'open_ai')
        return 'OPENAI_API_KEY';
    return '';
}
function noteFor(kind, provider) {
    if (!provider)
        return 'No provider selected yet. Pick Deepgram below or open Plug-ins.';
    if (kind === 'llm') {
        return 'Deepgram-managed model: runs inside the Voice Agent and is billed to the same Deepgram project key, so no second LLM key is stored.';
    }
    if (provider.type === 'deepgram')
        return 'Covered by DEEPGRAM_API_KEY — no separate STT/TTS key.';
    if (provider.type === 'speech_service')
        return 'Self-hosted speech service: needs SPEECH_SERVICE_URL (and its API key if enabled), not the Deepgram key.';
    return `BYO provider: this stage needs its own ${provider.type} credential and bypasses the Deepgram universal key.`;
}
function buildDeepgramServiceStatus(state) {
    const deepgramKey = (0, env_store_1.getSecret)('DEEPGRAM_API_KEY');
    const speechKey = (0, env_store_1.getSecret)('SPEECH_SERVICE_API_KEY');
    const speechUrl = (0, env_store_1.getSecret)('SPEECH_SERVICE_URL');
    const services = Object.keys(SERVICE_META).map((kind) => {
        const provider = findSelectedProvider(state, kind);
        const selectedModel = String(state.services?.[kind]?.model || '');
        const keyVariable = keyVariableFor(kind, provider);
        let keyConfigured = false;
        if (keyVariable === 'DEEPGRAM_API_KEY')
            keyConfigured = Boolean(deepgramKey);
        else if (keyVariable === 'SPEECH_SERVICE_API_KEY')
            keyConfigured = Boolean(speechKey || speechUrl);
        else if (keyVariable)
            keyConfigured = Boolean((0, env_store_1.getSecret)(keyVariable));
        return {
            service: kind,
            label: SERVICE_META[kind].label,
            stage: SERVICE_META[kind].stage,
            providerId: provider?.id || '',
            providerName: provider?.name || 'Not selected',
            providerType: provider?.type || '',
            model: selectedModel || 'Not selected',
            routedViaDeepgram: isRoutedViaDeepgram(kind, provider),
            keyVariable: keyVariable || 'DEEPGRAM_API_KEY',
            keyConfigured,
            endpoint: SERVICE_META[kind].endpoint,
            note: noteFor(kind, provider),
        };
    });
    const deepgramServiceCount = services.filter((row) => row.routedViaDeepgram).length;
    const missingSelections = services
        .filter((row) => !row.providerId || !state.services?.[row.service]?.model)
        .map((row) => row.service);
    return {
        universalKey: {
            variable: 'DEEPGRAM_API_KEY',
            configured: Boolean(deepgramKey),
            masked: (0, env_store_1.maskSecret)(deepgramKey),
            coversAllThreeServices: Boolean(deepgramKey) && deepgramServiceCount === services.length,
        },
        services,
        deepgramServiceCount,
        allServicesOnDeepgram: deepgramServiceCount === services.length,
        missingSelections,
    };
}
