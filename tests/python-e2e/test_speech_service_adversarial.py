"""Adversarial coverage beyond the service's own test suite."""
import io
import sys
import time
import wave
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'speech-service'))
from app.config import Settings
from app.main import create_app

ADMIN = {'Authorization': 'Bearer admin-secret'}


def wav():
    out = io.BytesIO()
    with wave.open(out, 'wb') as w:
        w.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
        w.writeframes(b'\0\0' * 16000)
    return out.getvalue()


@pytest.fixture
def svc(tmp_path):
    settings = Settings(backend='fake', data_dir=tmp_path, api_keys='alice:test-secret,bob:other-secret',
                        admin_keys='root:admin-secret', rate_limit_per_min=1000, mcp_enabled=False)
    with TestClient(create_app(settings)) as client:
        yield client


def issue(client, scopes):
    response = client.post('/v1/admin/keys', headers=ADMIN, json={'name': 'test', 'scopes': scopes})
    assert response.status_code == 201, response.text
    data = response.json()
    return data, {'Authorization': 'Bearer ' + data['key']}


@pytest.mark.parametrize('header', [None, '', 'Bearer wrong', 'Basic dGVzdA==', 'test-secret'])
@pytest.mark.parametrize('path', ['/v1/me', '/v1/voices', '/v1/admin/keys', '/v1/jobs/not-a-job'])
def test_auth_bypass(svc, path, header):
    headers = {'Authorization': header} if header is not None else {}
    assert svc.get(path, headers=headers).status_code == 401


def test_key_cache_invalidation_and_scopes(svc):
    key, auth = issue(svc, ['stt', 'tts'])
    kid = key['id']
    assert svc.get('/v1/me', headers=auth).status_code == 200  # populate verify cache
    assert svc.patch('/v1/admin/keys/' + kid, headers=ADMIN, json={'scopes': ['stt']}).status_code == 200
    assert svc.post('/v1/audio/speech', headers=auth, json={'input': 'test', 'voice': 'af_heart'}).status_code == 403
    rotated = svc.post('/v1/admin/keys/' + kid + '/rotate', headers=ADMIN)
    assert rotated.status_code == 200
    assert svc.get('/v1/me', headers=auth).status_code == 401
    new_auth = {'Authorization': 'Bearer ' + rotated.json()['key']}
    assert svc.get('/v1/me', headers=new_auth).status_code == 200
    assert svc.delete('/v1/admin/keys/' + kid, headers=ADMIN).status_code == 204
    assert svc.get('/v1/me', headers=new_auth).status_code == 401


def test_non_admin_metrics_and_ephemeral(svc):
    _, auth = issue(svc, ['clone'])
    assert svc.get('/metrics', headers=auth).status_code == 403
    assert svc.post('/v1/realtime/sessions', headers=auth).status_code == 403


def test_job_idor(svc):
    alice = {'Authorization': 'Bearer test-secret'}
    bob = {'Authorization': 'Bearer other-secret'}
    r = svc.post('/v1/jobs/transcriptions', headers=alice, files={'file': ('test.wav', wav(), 'audio/wav')})
    assert r.status_code == 202, r.text
    jid = r.json()['id']
    assert svc.get('/v1/jobs/' + jid, headers=alice).status_code == 200
    for suffix in ('', '/result'):
        assert svc.get('/v1/jobs/' + jid + suffix, headers=bob).status_code == 404
    assert svc.delete('/v1/jobs/' + jid, headers=bob).status_code == 404


def test_voice_idor(svc):
    import numpy as np
    alice, alice_auth = issue(svc, ['tts', 'clone'])
    _, bob_auth = issue(svc, ['tts', 'clone'])
    voice = svc.app.state.rt.voices.create(owner=alice['id'], name='Test voice', speaker_name='Test',
        consent_statement='Test fixture consent', pcm24k=np.zeros(5 * 24000, dtype=np.float32))
    vid = voice['id']
    assert any(v['id'] == vid for v in svc.get('/v1/voices', headers=alice_auth).json()['voices'])
    assert not any(v['id'] == vid for v in svc.get('/v1/voices', headers=bob_auth).json()['voices'])
    assert svc.delete('/v1/voices/' + vid, headers=bob_auth).status_code == 404
    assert svc.get('/v1/voices/' + vid + '/prerender', headers=bob_auth).status_code == 404
    assert svc.delete('/v1/voices/' + vid, headers=alice_auth).status_code == 204


def test_format_and_docs(svc):
    h = {'Authorization': 'Bearer test-secret'}
    r = svc.post('/v1/audio/transcriptions', headers=h, files={'file': ('test.wav', wav())}, data={'response_format': 'invalid'})
    assert r.status_code == 400
    assert svc.get('/docs').status_code == 404
    assert svc.get('/openapi.json').status_code == 404


def test_request_id_and_generic_error(svc, monkeypatch):
    import app.routes as routes
    def explode(*args, **kwargs):
        raise RuntimeError('sensitive-internal-message')
    monkeypatch.setattr(routes, 'render', explode)
    h = {'Authorization': 'Bearer test-secret', 'X-Request-ID': 'bad value!'}
    r = svc.post('/v1/audio/transcriptions', headers=h, files={'file': ('test.wav', wav())})
    assert r.status_code == 500
    assert 'sensitive-internal-message' not in r.text
    assert r.json()['error']['message'] == 'Internal server error'
    assert len(r.headers['x-request-id']) == 12
    r = svc.get('/healthz', headers={'X-Request-ID': 'good-123'})
    assert r.headers['x-request-id'] == 'good-123'


def test_no_key_boot_fails_closed(tmp_path):
    with pytest.raises(RuntimeError, match='SPEECH_ADMIN_KEYS'):
        create_app(Settings(backend='fake', data_dir=tmp_path, api_keys='', admin_keys='', auth_disabled=False))


@pytest.mark.parametrize('origins,expected', [('', None), ('https://allowed.example', 'https://allowed.example')])
def test_cors_is_opt_in(tmp_path, origins, expected):
    settings = Settings(backend='fake', data_dir=tmp_path, api_keys='test-secret', cors_origins=origins, mcp_enabled=False)
    with TestClient(create_app(settings)) as client:
        r = client.get('/healthz', headers={'Origin': 'https://allowed.example'})
        assert r.headers.get('access-control-allow-origin') == expected
        r = client.get('/healthz', headers={'Origin': 'https://evil.example'})
        assert 'access-control-allow-origin' not in r.headers
