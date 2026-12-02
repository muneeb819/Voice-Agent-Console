"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.synthesizeTtsPreview = synthesizeTtsPreview;
const env_store_1 = require("./env-store");
const http_limits_1 = require("./http-limits");
const speech_service_client_1 = require("./speech-service-client");
async function synthesizeTtsPreview(req) {
    const text = (req.text || '').trim();
    if (!text) {
        throw Object.assign(new Error('Text to synthesize cannot be empty.'), { statusCode: 400, code: 'EMPTY_TEXT' });
    }
    if (text.length > 2000) {
        throw Object.assign(new Error('Preview text must be 2,000 characters or fewer.'), {
            statusCode: 400,
            code: 'TEXT_TOO_LONG',
        });
    }
    const providerType = req.providerType || 'speech_service';
    if (providerType === 'eleven_labs') {
        const apiKey = (0, env_store_1.getSecret)('ELEVENLABS_API_KEY');
        if (!apiKey) {
            throw Object.assign(new Error('ELEVENLABS_API_KEY is not set in server .env. Click "🔑 API Keys" to add it.'), { statusCode: 400, code: 'MISSING_ELEVENLABS_KEY' });
        }
        const voiceId = req.voiceId || '21m00Tcm4TlvDq8ikWAM';
        const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
            method: 'POST',
            headers: {
                'xi-api-key': apiKey,
                'Content-Type': 'application/json',
                Accept: 'audio/mpeg',
            },
            body: JSON.stringify({
                text,
                model_id: req.model || 'eleven_turbo_v2_5',
            }),
            signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
            const errTxt = await (0, http_limits_1.readResponseText)(res, 4096);
            throw Object.assign(new Error(`ElevenLabs TTS error (${res.status}): ${errTxt.slice(0, 200)}`), {
                statusCode: 400,
            });
        }
        return {
            buffer: await (0, http_limits_1.readResponseBuffer)(res, 20 * 1024 * 1024),
            contentType: res.headers.get('content-type') || 'audio/mpeg',
            usedModel: req.model,
        };
    }
    if (providerType === 'cartesia') {
        const apiKey = (0, env_store_1.getSecret)('CARTESIA_API_KEY');
        if (!apiKey) {
            throw Object.assign(new Error('CARTESIA_API_KEY is not set in server .env. Click "🔑 API Keys" to add it.'), { statusCode: 400, code: 'MISSING_CARTESIA_KEY' });
        }
        const res = await fetch('https://api.cartesia.ai/tts/bytes', {
            method: 'POST',
            headers: {
                'X-API-Key': apiKey,
                'Cartesia-Version': '2024-06-10',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                transcript: text,
                model_id: req.model || 'sonic-2',
                voice: { mode: 'id', id: req.voiceId || 'a167e0f3-df7e-4d52-a9c3-f949145efdab' },
                output_format: { container: 'wav', encoding: 'pcm_s16le', sample_rate: 24000 },
            }),
            signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
            const errTxt = await (0, http_limits_1.readResponseText)(res, 4096);
            throw Object.assign(new Error(`Cartesia TTS error (${res.status}): ${errTxt.slice(0, 200)}`), {
                statusCode: 400,
            });
        }
        return {
            buffer: await (0, http_limits_1.readResponseBuffer)(res, 20 * 1024 * 1024),
            contentType: 'audio/wav',
            usedModel: req.model,
        };
    }
    if (providerType === 'speech_service') {
        const out = await (0, speech_service_client_1.synthesizeWithSpeechService)({
            text,
            voice: req.voiceId || req.model || 'af_heart',
            format: 'wav',
            speed: req.speed,
        });
        return {
            buffer: out.buffer,
            contentType: out.contentType,
            usedModel: out.usedVoice,
        };
    }
    throw Object.assign(new Error(`Voice preview is supported for the self-hosted speech service, ElevenLabs, and Cartesia (got "${providerType}").`), { statusCode: 400, code: 'UNSUPPORTED_PREVIEW_PROVIDER' });
}
