import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createDefaultState, normalizeState } from '../src/defaults';
import { buildAgentSettings, validateAgent } from '../src/settings-builder';
import { isValidVoiceId, pickDistinctFemaleVoice, voiceFitsProvider } from '../src/voice-pick';
import { kokoroVoiceOption, listVoiceCatalog } from '../src/voice-catalog';

// Voice ids.
assert(isValidVoiceId('af_heart') && isValidVoiceId('bf_emma'), 'known voice ids are valid');
assert(!isValidVoiceId('') && !isValidVoiceId('gpt-4') && !isValidVoiceId(null) && !isValidVoiceId('af heart'), 'junk is not a voice id');
assert(voiceFitsProvider('af_heart', 'speech_service') && !voiceFitsProvider('af_heart', 'open_ai'), 'only the speech service speaks these voices');

// Picker: women only, English only, nobody repeated while others are free.
const catalog = listVoiceCatalog();
assert(catalog.length >= 8 && catalog.every((v) => v.family === 'kokoro'), 'catalog is the self-hosted Kokoro voices');
const women = catalog.filter((v) => v.gender === 'feminine' && v.featured).map((v) => v.id);
const first = pickDistinctFemaleVoice(catalog, []);
assert(first.voice && first.voice.gender === 'feminine' && !first.reused, 'first pick is a featured woman');
const used: string[] = [];
for (let i = 0; i < women.length; i++) {
  const pick = pickDistinctFemaleVoice(catalog, used);
  assert(pick.voice && !used.includes(pick.voice.id) && !pick.reused, 'each new bot gets a voice nobody else uses yet');
  used.push(pick.voice.id);
}
assert(!pickDistinctFemaleVoice([kokoroVoiceOption('am_adam')], []).voice, 'no suitable voice gives null');

// A bot keeps its own voice through load and is sent to the speech service with it.
const st = normalizeState(createDefaultState());
const agent = st.agents[0];
assert.equal(agent.tts.voice, '', 'a bot starts on the global voice');
const globalVoice = st.services.tts.model;
assert.equal(buildAgentSettings(st, agent).agent.speak.provider.voice, globalVoice, 'global voice is used by default');

agent.tts.voice = 'bf_emma';
const reloaded = normalizeState(JSON.parse(JSON.stringify(st)));
assert.equal(reloaded.agents[0].tts.voice, 'bf_emma', 'own voice survives saving and loading');
assert.equal(buildAgentSettings(reloaded, reloaded.agents[0]).agent.speak.provider.voice, 'bf_emma', 'the bot speaks with its own voice');
assert.equal(reloaded.services.tts.model, globalVoice, 'the global voice is untouched');

const junk = normalizeState({ ...JSON.parse(JSON.stringify(st)), agents: [{ ...st.agents[0], tts: { ...st.agents[0].tts, voice: 'drop table' } }] });
assert.equal(junk.agents[0].tts.voice, '', 'junk voice id is cleared on load');
assert(validateAgent(st, st.agents[0]).filter((i) => i.level === 'er').length === 0, 'a default bot has no errors');

// Wiring: route, console select and duplicate use the shared picker.
const server = fs.readFileSync(path.join(__dirname, '../src/server.ts'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
assert(server.includes("'/api/voices/suggest'") && server.includes('pickDistinctFemaleVoice'), 'server exposes the voice suggestion');
assert(app.includes("'a.tts.voice'") && app.includes('/api/voices/suggest'), 'console has the per-bot voice select and asks for a distinct voice on duplicate');
assert(app.includes('pickFemaleVoiceFromCatalog') && app.includes('serverlessCloudMode'), 'static/serverless builds pick from the catalog file instead of the server route');

console.log('voice-pick-verify: all checks passed');
