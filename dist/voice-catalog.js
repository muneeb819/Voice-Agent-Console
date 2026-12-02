"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.kokoroVoiceOption = kokoroVoiceOption;
exports.listVoiceCatalog = listVoiceCatalog;
const speech_service_client_1 = require("./speech-service-client");
/**
 * Voices a bot can speak with: the stock voices of the self-hosted speech service (Kokoro). The ids are the
 * speech service's own names ("af_heart" = American female "Heart"), so no outside catalog or key is needed.
 */
const ACCENTS = { a: 'American', b: 'British' };
const FEATURED = new Set(['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'am_adam', 'am_michael', 'bf_emma', 'bm_george']);
function kokoroVoiceOption(id) {
    const m = /^([ab])([fm])_([a-z0-9]+)$/.exec(id);
    const accent = m ? ACCENTS[m[1]] : 'American';
    const gender = m ? (m[2] === 'f' ? 'feminine' : 'masculine') : 'neutral';
    const name = m ? m[3] : id;
    return {
        id,
        name,
        displayName: name.charAt(0).toUpperCase() + name.slice(1),
        family: 'kokoro',
        providerVersion: 'kokoro-82m',
        languages: [accent === 'British' ? 'en-GB' : 'en-US', 'en'],
        primaryLanguage: 'en',
        accent,
        gender: gender,
        age: 'Adult',
        tags: [gender, 'self-hosted'],
        useCases: ['Customer Service', 'Outbound calls'],
        sampleUrl: null,
        avatarUrl: null,
        featured: FEATURED.has(id),
    };
}
function listVoiceCatalog() {
    return speech_service_client_1.KOKORO_STOCK_VOICES.map((id) => kokoroVoiceOption(id));
}
