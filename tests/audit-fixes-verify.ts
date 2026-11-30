/**
 * Audit-fix regressions: destructive DELETE routes are owner/admin only,
 * /api/speech-service/activate verifies a candidate before persisting it, and
 * the quality runner exits non-zero when checks fail.
 *
 * Runs entirely on loopback with synthetic accounts and a fake speech service.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vac-audit-fixes-'));
process.env.VAC_DATA_DIR = dataDir;
process.env.VAC_ENV_FILE = path.join(dataDir, '.env');
process.env.ADMIN_PASSWORD = '';
process.env.TRUST_PROXY = '';
process.env.SPEECH_SERVICE_URL = '';
process.env.SPEECH_SERVICE_API_KEY = '';

const json = { 'Content-Type': 'application/json' };

async function main() {
  const { createApp } = await import('../src/server');
  const { createUser, createUserSession, setUserRole } = await import('../src/user-store');
  const { invalidateUserCountCache } = await import('../src/auth-guard');
  const { getSecret, updateSecrets } = await import('../src/env-store');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = (p: string, method = 'GET', cookie = '', body?: unknown) =>
    fetch(base + p, {
      method,
      headers: { ...(body === undefined ? {} : json), ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  // A fake speech service that is reachable but never ready.
  const fake = http.createServer((_req, res) => { res.statusCode = 503; res.end('not ready'); });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const fakeUrl = `http://127.0.0.1:${(fake.address() as any).port}`;

  try {
    const mk = async (email: string) => {
      const created = await createUser({ email, fullName: 'Test User', password: 'Audit-Passphrase-2026!' });
      assert.ok(created.ok, email);
      return created.user!;
    };
    const owner = await mk('owner@example.test');
    const admin = await mk('admin@example.test');
    const operator = await mk('operator@example.test');
    const viewer = await mk('viewer@example.test');
    setUserRole(admin.id, 'admin');
    setUserRole(operator.id, 'operator');
    setUserRole(viewer.id, 'viewer');
    invalidateUserCountCache();
    const cookie = (u: { id: string }) => `vac_session=${createUserSession(u.id)}`;
    const [ownerC, adminC, operatorC, viewerC] = [cookie(owner), cookie(admin), cookie(operator), cookie(viewer)];

    // ---------------------------------------------------- admin-only DELETEs
    const deletes = [
      '/api/vici/logs',
      '/api/simulator/logs',
      '/api/simulator/recordings/some-id',
      '/api/voice-clone/elevenlabs/some-voice',
      // The guard must canonicalize case and trailing slashes like Express does.
      '/api/VICI/LOGS/',
      '/api/Simulator/Logs/',
      '/api/SIMULATOR/recordings/some-id/',
      '/api/Voice-Clone/ElevenLabs/some-voice/',
    ];
    for (const p of deletes) {
      assert.equal((await call(p, 'DELETE', viewerC)).status, 403, `viewer DELETE ${p}`);
      assert.equal((await call(p, 'DELETE', operatorC)).status, 403, `operator DELETE ${p}`);
      assert.equal((await call(p, 'DELETE')).status, 401, `anonymous DELETE ${p}`);
      assert.notEqual((await call(p, 'DELETE', adminC)).status, 403, `admin DELETE ${p} passes the guard`);
      assert.notEqual((await call(p, 'DELETE', ownerC)).status, 403, `owner DELETE ${p} passes the guard`);
    }
    // GET stays unchanged: read-only roles can still read.
    for (const p of ['/api/vici/logs', '/api/simulator/logs']) {
      assert.equal((await call(p, 'GET', viewerC)).status, 200, `viewer GET ${p}`);
      assert.equal((await call(p, 'GET', operatorC)).status, 200, `operator GET ${p}`);
    }
    console.log('✓ Destructive DELETE routes require owner/admin (case and trailing slash canonicalized); GET unchanged');

    // ------------------------------- speech activate verifies before persisting
    updateSecrets({ SPEECH_SERVICE_URL: 'http://127.0.0.1:9', SPEECH_SERVICE_API_KEY: 'original-key' });
    const before = { url: getSecret('SPEECH_SERVICE_URL'), key: getSecret('SPEECH_SERVICE_API_KEY') };
    const envBefore = fs.readFileSync(process.env.VAC_ENV_FILE!, 'utf8');
    const bad = await call('/api/speech-service/activate', 'POST', ownerC, { url: fakeUrl, apiKey: 'candidate-key' });
    assert.equal(bad.status, 400, 'a service that is not ready is rejected');
    assert.equal((await bad.json() as any).ok, false);
    assert.equal(getSecret('SPEECH_SERVICE_URL'), before.url, 'failed activation leaves the stored URL unchanged');
    assert.equal(getSecret('SPEECH_SERVICE_API_KEY'), before.key, 'failed activation leaves the stored API key unchanged');
    assert.equal(fs.readFileSync(process.env.VAC_ENV_FILE!, 'utf8'), envBefore, 'failed activation does not touch the .env file');
    const unreachable = await call('/api/speech-service/activate', 'POST', ownerC, { url: 'http://127.0.0.1:1', apiKey: 'other' });
    assert.equal(unreachable.status, 400, 'an unreachable service is rejected');
    assert.equal(getSecret('SPEECH_SERVICE_URL'), before.url);
    assert.equal(getSecret('SPEECH_SERVICE_API_KEY'), before.key);
    console.log('✓ Failed speech-service activation returns 400 and persists nothing');

    // ------------------------------------ quality runner exits non-zero on fail
    const runner = fs.readFileSync(path.resolve(__dirname, 'quality', 'run.ts'), 'utf8');
    assert.match(runner, /if \(out\.failed > 0\) \{\s*process\.exitCode = 1;\s*\}/, 'tests/quality/run.ts sets a failing exit code');
    console.log('✓ Quality runner sets a non-zero exit code when checks fail');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => fake.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log('ALL AUDIT FIX CHECKS PASSED');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
