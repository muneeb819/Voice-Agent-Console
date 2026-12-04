import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createDefaultState, normalizeState } from '../src/defaults';
import { DATA_DIR } from '../src/data-paths';
import {
  buildAgentSettings,
  generateViciConfig,
  getCampaignCallReadinessBlockers,
  getDeploymentReadinessBlockers,
  parseJsonObject,
  parseJsonSchema,
  validateAgent,
  validateState,
} from '../src/settings-builder';
import { buildDeepgramSettings, ensureDeepgramProviders, isDeepgramEngineSelected } from '../src/deepgram-settings';

const BASE = process.env.TEST_URL || 'http://localhost:3000';

function configureTestServices(state: any) {
  // A fresh state already selects the self-hosted speech service and Google Gemini.
  return state;
}

async function run() {
  const results: string[] = [];
  const check = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    results.push(`PASS: ${name}`);
    console.log(`✓ ${name}`);
  };

  await check('1. Health endpoint & masked server .env secrets', async () => {
    const res = await fetch(`${BASE}/api/health`);
    assert.strictEqual(res.status, 200);
    const data: any = await res.json();
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.storage, 'sqlite+json');
    assert.ok(data.secrets && 'GEMINI_API_KEY' in data.secrets && 'DEEPGRAM_API_KEY' in data.secrets);
  });

  await check('4. TTS preview validation rejects empty text', async () => {
    const emptyRes = await fetch(`${BASE}/api/tts/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'af_heart', text: '   ' }),
    });
    assert.strictEqual(emptyRes.status, 400);
    const emptyData: any = await emptyRes.json();
    assert.strictEqual(emptyData.code, 'EMPTY_TEXT');
  });

  await check('6. Bug Fix Regression: Function immutable IDs & safe function rename', () => {
    const st = configureTestServices(createDefaultState());
    const fnDispo = st.functions.find((f: any) => f.id === 'fn_dispo')!;
    fnDispo.name = 'record_vici_outcome';
    const settings = buildAgentSettings(st, st.agents[0]);
    const emittedNames = settings.agent.think.functions.map((f: any) => f.name);
    assert.ok(emittedNames.includes('record_vici_outcome'), 'Renamed function must remain bound to agent via fnIds');
  });

  await check('7. Bug Fix Regression: Strict JSON Object & Schema validation (no string spreading)', () => {
    assert.strictEqual(parseJsonObject('"hello"').ok, false, 'JSON string primitive must be rejected');
    assert.strictEqual(parseJsonObject('[1,2,3]').ok, false, 'JSON array must be rejected');
    assert.strictEqual(parseJsonSchema('{"foo":"bar"}').ok, false, 'Non-object-schema must be rejected');

    const st = configureTestServices(createDefaultState());
    st.providers[0].extra = '"corrupt"';
    const built = buildAgentSettings(st, st.agents[0]);
    assert.strictEqual('0' in built.agent.listen.provider, false, 'Must never spread string chars into Settings');
    const checks = validateAgent(st, st.agents[0]);
    assert.ok(checks.some((c) => c.level === 'er' && c.message.includes('JSON')));
  });

  await check('8. Fresh install preselects the speech service + Gemini; saved Deepgram routing is preserved as the optional engine', () => {
    const fresh = createDefaultState();
    assert.deepStrictEqual(validateAgent(fresh, fresh.agents[0]).filter((item) => item.level === 'er'), []);
    assert.strictEqual(fresh.services.stt.providerId, 's_local');
    assert.strictEqual(fresh.services.llm.providerId, 'l3');
    assert.strictEqual(fresh.services.tts.providerId, 't_local');

    const legacy: any = createDefaultState();
    legacy.providers.push({ id: 's1', kind: 'stt', name: 'Deepgram', type: 'deepgram', models: 'nova-3', endpoint: '', headers: '', extra: '' });
    legacy.services.stt = { providerId: 's1', model: 'nova-3' };
    const migrated = normalizeState(legacy);
    assert.ok(migrated.providers.some((p: any) => p.type === 'deepgram'), 'Deepgram providers are preserved for the optional engine');
    assert.strictEqual(migrated.services.stt.providerId, 's1');
    assert.strictEqual(migrated.services.stt.model, 'nova-3');

    const settings = buildAgentSettings(migrated, migrated.agents[0]);
    assert.strictEqual(settings.agent.speak.provider.type, 'speech_service');
    assert.strictEqual(settings.agent.think.provider.model, 'gemini-2.5-flash');

    const dgSettings = buildDeepgramSettings(migrated, migrated.agents[0]);
    assert.strictEqual(dgSettings.agent.listen.provider.type, 'deepgram');
    assert.strictEqual(dgSettings.agent.listen.provider.model, 'nova-3');
  });

  await check('8b. Deepgram universal engine selects all three stages and survives normalize', () => {
    const st = createDefaultState();
    const ids = ensureDeepgramProviders(st);
    assert.ok(isDeepgramEngineSelected(st), 'the Deepgram engine is selected after enabling it');
    const norm = normalizeState(JSON.parse(JSON.stringify(st)));
    assert.strictEqual(norm.services.stt.providerId, ids.stt);
    assert.strictEqual(norm.services.tts.providerId, ids.tts);
    assert.ok(norm.providers.some((p: any) => p.id === ids.stt && p.type === 'deepgram'));
    assert.ok(norm.providers.some((p: any) => p.id === ids.tts && p.type === 'deepgram'));
    assert.ok(isDeepgramEngineSelected(norm), 'the saved Deepgram routing is not reverted on reload');
  });

  await check('9. Global LLM model routes through the chosen Gemini model', () => {
    const st = configureTestServices(createDefaultState());
    st.services.llm = { providerId: 'l3', model: 'gemini-3-flash-preview' };
    const settings = buildAgentSettings(st, st.agents[0]);
    assert.strictEqual(settings.agent.think.provider.type, 'google');
    assert.strictEqual(settings.agent.think.provider.model, 'gemini-3-flash-preview');
    assert.strictEqual(validateAgent(st, st.agents[0]).filter((c) => c.level === 'er').length, 0);
  });

  await check('11. Bug Fix Regression: Campaign disclosure + dispo enum + multi-campaign Vici config + legacy vac-v2 migration', () => {
    const st = configureTestServices(createDefaultState());
    assert.equal(st.agents[0].injectCampaignDisclosure, false);
    st.agents[0].injectCampaignDisclosure = true;
    const settings = buildAgentSettings(st, st.agents[0]);
    assert.ok(
      settings.agent.greeting.startsWith('This call may be recorded'),
      'The opted-in campaign disclosure should prepend to the opening'
    );
    const dispoFn = settings.agent.think.functions.find((f: any) => f.name === 'set_disposition');
    assert.deepStrictEqual(dispoFn.parameters.properties.code.enum, ['XFER', 'NI', 'DNC', 'NA', 'CALLBK', 'DEC']);

    // Add second campaign and verify generateViciConfig includes BOTH campaigns + separated Vici APIs
    st.campaigns.push({ ...st.campaigns[0], id: 'c2', name: 'Medicare Inbound', viciCampaign: 'MEDINB' });
    const viciTxt = generateViciConfig(st);
    assert.ok(viciTxt.includes('FETEST') && viciTxt.includes('MEDINB'), 'Must include all campaigns');
    assert.ok(viciTxt.includes('/vicidial/non_agent_api.php') && viciTxt.includes('/agc/api.php'));
    assert.ok(!viciTxt.includes('uuidgen'), 'Must not spawn subshell uuidgen');

    // Legacy vac-v2 migration check (removes accept_vicidial_call from LLM tools & coerces string numbers)
    const migrated = normalizeState({
      agents: [
        {
          id: 'a_leg',
          name: 'Legacy Bot',
          greeting: 'Hello there, testing legacy import!',
          prompt: 'When the call connects, call accept_vicidial_call. Handle DNC and transfer_to_live_agent.',
          stt: { p: 's1', model: 'flux-general-en', eot: '0.75', eager: '0.5', eotms: '5000' },
          llm: { p: 'l1', model: 'gpt-5-mini', temp: '0.6' },
          tts: { p: 't1', model: 'flux-kit-en', speed: '1.05', expr: '0' },
          audio: { inEnc: 'linear16', inRate: '8000', outEnc: 'linear16', outRate: '8000' },
          fns: ['accept_vicidial_call', 'transfer_to_live_agent', 'end_call'],
        },
      ],
    });
    assert.strictEqual(typeof migrated.agents[0].stt.eot, 'number');
    assert.strictEqual(migrated.agents[0].acceptViciCalls, true);
    assert.ok(!migrated.functions.some((f) => f.name === 'accept_vicidial_call'));
  });

  await check('12. SQLite + JSON persistence & duplicate-named agent export preservation', async () => {
    const get1: any = await (await fetch(`${BASE}/api/state`)).json();
    const state = get1.state;

    // Create two agents with identical name "Untitled" to prove no overwrite in settingsByAgentId
    const dup1 = { ...JSON.parse(JSON.stringify(state.agents[0])), id: 'ag_u1', name: 'Untitled' };
    const dup2 = { ...JSON.parse(JSON.stringify(state.agents[0])), id: 'ag_u2', name: 'Untitled' };
    const testState = { ...state, agents: [state.agents[0], dup1, dup2] };

    const putRes = await fetch(`${BASE}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: testState }),
    });
    assert.strictEqual(putRes.status, 200);
    const putData: any = await putRes.json();
    assert.ok('ag_u1' in putData.settingsByAgentId && 'ag_u2' in putData.settingsByAgentId);

    // Check SQLite & JSON mirror files exist on disk
    const dbFile = path.join(DATA_DIR, 'console.sqlite');
    const jsonFile = path.join(DATA_DIR, 'console-state.json');
    assert.ok(fs.existsSync(dbFile), 'SQLite DB file must exist on disk');
    assert.ok(fs.existsSync(jsonFile), 'JSON mirror file must exist on disk');

    // Restore clean default state after test so UI starts crisp for user inspection
    const resetRes = await fetch(`${BASE}/api/state/reset`, { method: 'POST' });
    assert.strictEqual(resetRes.status, 200);
  });

  await check('13. Regression: Jessica - Medicare, Nova Concierge & Medicare — Fronter Outbound pass with 0 errors/warnings', () => {
    const raw: any = configureTestServices(createDefaultState());
    raw.agents.push({
      id: 'a_jessica',
      name: 'Jessica - Medicare',
      mode: 'outbound',
      language: 'en',
      greeting: 'Hello! This is Jessica calling from the Medicare Benefits Department.',
      prompt: 'You are Jessica, a Medicare advisor helping seniors review their Part A and Part B benefits.',
      acceptViciCalls: true,
      injectCampaignDisclosure: true,
      stt: { keyterms: 'Medicare', eot: 0.55, eager: 0.35, eotms: 1800, smartFormat: false },
      llm: { temp: 0.45, reasoning: 'low' },
      tts: { speed: 1.0, expr: 0 },
      audio: { inEnc: 'linear16', inRate: 16000, outEnc: 'linear16', outRate: 24000 },
      fnIds: ['fn_xfer', 'fn_dispo', 'fn_end'],
    });
    raw.campaigns.push({
      id: 'c_med_fronter',
      name: 'Medicare — Fronter Outbound',
      agentId: 'a_jessica',
      viciCampaign: 'MEDFRONT',
      lists: '2001',
      start: '09:00',
      end: '20:00',
      tz: 'America/New_York',
      attempts: 3,
      retry: 120,
      maxCalls: 10,
      xferType: 'ingroup',
      xferTarget: 'MED_CLOSERS',
      fallback: 'Dispo CALLBK',
      dnc: true,
      disclosure: '',
      dispos: 'XFER,DQ,LANG,DNC,NI,NA,CALLBK',
      complianceRules: 'Medicare campaign rules reviewed: identify accurately, avoid benefit and coverage guarantees, never invent eligibility, and honor refusal or do-not-call requests immediately.',
    });

    const normalized = normalizeState(raw);
    const items = validateState(normalized);
    const nonOk = items.filter((i) => i.level !== 'ok');
    assert.deepStrictEqual(nonOk, [], `Expected 0 errors and 0 warnings, got: ${JSON.stringify(nonOk)}`);
    const jessica = normalized.agents.find((a) => a.name === 'Jessica - Medicare')!;
    const jessicaSettings = buildAgentSettings(normalized, jessica);
    assert.strictEqual(jessicaSettings.agent.speak.provider.type, 'speech_service');
    assert.strictEqual(jessicaSettings.agent.speak.provider.model, 'kokoro');
    assert.strictEqual(jessicaSettings.agent.speak.provider.voice, 'af_heart');
  });

  await check('14. Explicit campaign rules, multi-campaign routing, and hard readiness blockers', () => {
    const state = configureTestServices(createDefaultState());
    const agent = state.agents[0];
    const first = state.campaigns.find((campaign: any) => campaign.agentId === agent.id)!;
    const firstRules = first.complianceRules;
    const firstSettings = buildAgentSettings(state, agent, first);
    assert.ok(firstSettings.agent.think.prompt.includes(firstRules));

    const second = { ...first, id: 'c_second_same_agent', name: 'Second campaign', viciCampaign: 'SECOND', complianceRules: 'Second campaign rules: use a distinct approved script and never assert unverified benefits.' };
    state.campaigns.push(second);
    const secondSettings = buildAgentSettings(state, agent, second);
    assert.ok(secondSettings.agent.think.prompt.includes(second.complianceRules));
    assert.ok(!secondSettings.agent.think.prompt.includes(firstRules), 'Explicit campaign B must not inherit campaign A rules');
    assert.ok(!buildAgentSettings(state, agent).agent.think.prompt.includes('MANDATORY CAMPAIGN-SPECIFIC'), 'Ambiguous multi-campaign previews do not silently choose the first campaign');
    assert.throws(() => buildAgentSettings(state, agent, { ...second, id: 'missing-campaign' }), /not explicitly assigned/i);
    const wrongAssignment = structuredClone(state);
    const wrongCampaign = wrongAssignment.campaigns.find((campaign: any) => campaign.id === second.id)!;
    wrongCampaign.agentId = 'someone-else';
    wrongCampaign.agentIds = ['someone-else'];
    assert.throws(() => buildAgentSettings(wrongAssignment, wrongAssignment.agents[0], wrongCampaign), /not explicitly assigned/i);
    assert.deepStrictEqual(getCampaignCallReadinessBlockers(state, first), [], 'Multiple campaign assignments are allowed');

    const noCampaigns = normalizeState({ ...structuredClone(state), campaigns: [] });
    assert.deepStrictEqual(noCampaigns.campaigns, [], 'Missing campaigns are not silently recreated from defaults');
    const orphan = normalizeState({ ...structuredClone(state), campaigns: [{ ...first, agentId: '', agentIds: [], viciCampaign: '', xferTarget: '' }] });
    assert.equal(orphan.campaigns[0].agentId, '', 'Missing agent assignment is not silently defaulted');
    assert.equal(orphan.campaigns[0].viciCampaign, '', 'Missing VICIdial ID is not replaced with a made-up campaign');
    assert.equal(orphan.campaigns[0].xferTarget, '', 'Missing closer routing is not inferred from the campaign name');
    assert.ok(getCampaignCallReadinessBlockers(orphan, orphan.campaigns[0]).length > 0);
    const noXferDisposition = { ...first, dispos: 'NI,DNC' };
    assert.ok(getCampaignCallReadinessBlockers(state, noXferDisposition).some((message) => message.includes('XFER')));
    const noDispositions = { ...first, dispos: '' };
    assert.ok(getCampaignCallReadinessBlockers(state, noDispositions).some((message) => message.includes('At least one')));

    const unassigned = structuredClone(state);
    unassigned.campaigns = unassigned.campaigns.filter((campaign: any) => campaign.agentId !== agent.id).map((campaign: any) => ({ ...campaign, agentIds: (campaign.agentIds || []).filter((id: string) => id !== agent.id) }));
    assert.ok(validateAgent(unassigned, agent).some((item) => item.level === 'er' && item.message.includes('assigned')));
    assert.ok(getDeploymentReadinessBlockers(unassigned).some((message) => message.includes('must be explicitly assigned')));

    const legacyAutomaticSilence = normalizeState({ ...structuredClone(state), campaigns: [{ ...first,
      presenceCheckText: 'Old presence prompt', deadAirTimeoutSec: 3, deadAirDisposition: 'DAIR', deadAirDispositionVerified: false,
    }] });
    assert.deepStrictEqual(getCampaignCallReadinessBlockers(legacyAutomaticSilence, legacyAutomaticSilence.campaigns[0]), [],
      'Retired automatic-silence fields must not block a saved campaign');
    for (const key of ['presenceCheckText', 'deadAirTimeoutSec', 'deadAirDisposition', 'deadAirDispositionVerified']) {
      assert.equal(Object.prototype.hasOwnProperty.call(legacyAutomaticSilence.campaigns[0], key), false);
    }
    assert.ok(!buildAgentSettings(legacyAutomaticSilence, agent, legacyAutomaticSilence.campaigns[0]).agent.think.prompt.includes('Old presence prompt'));
  });

  await check('14. Multi-bot campaign assignment migrates legacy state, preserves primary routing and rejects unassigned bots', () => {
    const state = configureTestServices(createDefaultState());
    const campaign = state.campaigns[0];
    const secondary = state.agents[1];
    campaign.agentIds = [campaign.agentId, secondary.id, secondary.id];
    const normalized = normalizeState(state);
    const saved = normalized.campaigns[0];
    assert.deepStrictEqual(saved.agentIds, [campaign.agentId, secondary.id]);
    assert.equal(saved.agentId, campaign.agentId);
    assert.deepStrictEqual(getCampaignCallReadinessBlockers(normalized, saved, secondary), []);
    assert(buildAgentSettings(normalized, secondary, saved).agent.think.prompt.includes('Medicare'));
    const outsider = normalized.agents[2];
    assert.throws(() => buildAgentSettings(normalized, outsider, saved), /not explicitly assigned/i);
    assert(getCampaignCallReadinessBlockers(normalized, saved, outsider).some((message) => message.includes('not assigned')));
    const legacy = normalizeState({ ...structuredClone(state), campaigns: [{ ...campaign, agentIds: undefined }] });
    assert.deepStrictEqual(legacy.campaigns[0].agentIds, [campaign.agentId]);
    const stale = normalizeState({ ...structuredClone(state), campaigns: [{ ...campaign, agentId: 'missing', agentIds: [secondary.id, 'missing'] }] });
    assert.equal(stale.campaigns[0].agentId, secondary.id);
    assert.deepStrictEqual(stale.campaigns[0].agentIds, [secondary.id]);
    const exportPayload = generateViciConfig(normalized);
    assert(exportPayload.includes('Assigned Bot Pool'));
    assert(exportPayload.includes(secondary.name));
  });

  console.log(`\nALL ${results.length}/${results.length} STEP 1 VERIFICATION CHECKS PASSED!`);
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
