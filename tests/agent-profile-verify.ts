import assert from 'assert';
import { createDefaultState, normalizeProfile, normalizeState } from '../src/defaults';
import { composeBehavioralPrompt, profileLines } from '../src/persona';
import { enforceLockedProfiles } from '../src/state-guard';

const base = normalizeState(createDefaultState());
const campaign = base.campaigns[0];
const agent0 = base.agents.find((a) => a.id !== 'a_qa')!;

// Normalization: junk in, safe values out; nothing for an agent without a profile.
assert.strictEqual(normalizeProfile(undefined), undefined);
assert.strictEqual(normalizeProfile('x'), undefined);
const np = normalizeProfile({ role: '  Benefits assistant ', warmth: 99, energy: 'x', campaignId: 'cp1', locked: 1, extra: 'drop' })!;
assert.strictEqual(np.role, 'Benefits assistant');
assert.strictEqual(np.warmth, 5);
assert.strictEqual(np.energy, 3);
assert.strictEqual(np.locked, true);
assert.ok(!('extra' in np));
assert.ok(!('tone' in np) && !('aboutLine' in np), 'tone and self-intro stay where they already live');
assert.ok(!('profile' in normalizeState({ ...base, agents: [{ ...agent0, profile: undefined }] } as any).agents[0]), 'no profile stays no profile');

// Prompt: a profile adds one short labelled block; an agent without one is unchanged.
const plain = composeBehavioralPrompt(agent0, campaign);
const profile = normalizeProfile({ role: 'Medicare benefits assistant', company: 'Acme Health', age: '35', gender: 'female', accent: 'neutral American', toneNotes: 'patient with older callers', warmth: 5, energy: 2, campaignId: campaign.id, locked: true })!;
const withProfile = { ...agent0, name: 'Jessica', profile };
const prompt = composeBehavioralPrompt(withProfile, campaign);
assert.ok(prompt.includes('=== AGENT PROFILE'), 'profile block present');
for (const bit of ['Your name is Jessica.', 'Your role: Medicare benefits assistant.', 'You speak for: Acme Health.', `Your campaign: ${campaign.name}.`, 'Warmth: 5 out of 5', 'Energy: 2 out of 5', 'neutral American', 'patient with older callers']) {
  assert.ok(prompt.includes(bit), `profile carries: ${bit}`);
}
assert.strictEqual(prompt.split('=== AGENT PROFILE').length, 2, 'the block appears once');
assert.ok(!composeBehavioralPrompt({ ...agent0, profile: undefined }, campaign).includes('AGENT PROFILE'));
assert.strictEqual(composeBehavioralPrompt({ ...agent0, profile: undefined }, campaign), plain, 'agents without a profile are unchanged');
assert.deepStrictEqual(profileLines({ name: 'X' }, campaign), [], 'no profile, no lines');
assert.ok(prompt.indexOf('=== CONVERSATION INTEGRITY') > prompt.indexOf('=== AGENT PROFILE'), 'integrity rules still come last');
assert.ok(!/I am (a )?human/i.test(profileLines(withProfile, campaign).join('\n')), 'the profile never claims to be human');
assert.ok(profileLines(withProfile, campaign).join('\n').length < 900, 'the block stays short');

// Server-side lock: a stale tab or hand-made request cannot rename the agent or move it to another campaign.
const cp2 = { ...campaign, id: 'cp_other', name: 'Other', slot: 99, agentId: '', agentIds: [] };
const stored = normalizeState({
  ...base,
  campaigns: [{ ...campaign, agentId: agent0.id, agentIds: [agent0.id] }, cp2],
  agents: base.agents.map((a) => (a.id === agent0.id ? { ...a, name: 'Jessica', profile } : a)),
} as any);
const tampered = normalizeState({
  ...stored,
  agents: stored.agents.map((a) => (a.id === agent0.id ? { ...a, name: 'Hacked', profile: { ...a.profile!, campaignId: 'cp_other', locked: false, role: 'New role' } } : a)),
  campaigns: stored.campaigns.map((c) => (c.id === 'cp_other' ? { ...c, agentId: agent0.id, agentIds: [agent0.id] } : { ...c, agentId: '', agentIds: [] })),
} as any);
const guarded = enforceLockedProfiles(stored, tampered);
const g = guarded.agents.find((a) => a.id === agent0.id)!;
assert.strictEqual(g.name, 'Jessica', 'name restored');
assert.strictEqual(g.profile!.campaignId, campaign.id, 'campaign restored');
assert.strictEqual(g.profile!.locked, true, 'still locked');
assert.strictEqual(g.profile!.role, 'New role', 'other profile fields stay editable');
assert.deepStrictEqual(guarded.campaigns.find((c) => c.id === campaign.id)!.agentIds, [agent0.id], 'back in its own campaign');
assert.deepStrictEqual(guarded.campaigns.find((c) => c.id === 'cp_other')!.agentIds, [], 'removed from the other campaign');
// Unlocked or profile-less agents are not touched; deleting a locked agent is allowed.
assert.strictEqual(enforceLockedProfiles(base, tampered), tampered, 'no locked agents: unchanged');
const deleted = normalizeState({ ...tampered, agents: tampered.agents.filter((a) => a.id !== agent0.id) } as any);
assert.ok(!enforceLockedProfiles(stored, deleted).agents.some((a) => a.id === agent0.id), 'deleting a locked agent works');

// Recording notice check: always required for Medicare campaigns, optional elsewhere (only when a bot speaks it).
import { validateCampaign } from '../src/settings-builder';
const noticeLabel = (st: any, c: any) => validateCampaign(st, c).find((i: any) => /recording/i.test(String(i.label || i.name || i.text || JSON.stringify(i))));
const stNoNotice = normalizeState({ ...base, agents: base.agents.map((a) => ({ ...a, injectCampaignDisclosure: false })) } as any);
const medicare = { ...stNoNotice.campaigns[0], name: 'Medicare Leads', disclosure: '' };
const plainCamp = { ...stNoNotice.campaigns[0], name: 'Auto Insurance', viciCampaign: 'AUTO1', disclosure: '' };
assert.ok(noticeLabel(stNoNotice, medicare), 'Medicare campaign always carries the recording-notice check');
assert.ok(!noticeLabel(stNoNotice, plainCamp), 'non-Medicare campaign: check skipped while no bot speaks the notice');
console.log('agent-profile: OK');
