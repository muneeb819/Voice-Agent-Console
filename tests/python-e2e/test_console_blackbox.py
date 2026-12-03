import json
import os
import socket
import subprocess

from conftest import ROOT, free_port

import httpx
import pytest
from websockets.sync.client import connect

from conftest import ADMIN_PASSWORD

PASSWORD = 'test-password-at-least-15-characters'
HOST_SECRET = 'sip-private-test.example'


def provision(base, admin_headers):
    owner = httpx.Client(base_url=base, timeout=15)
    r = owner.post('/api/auth/signup', headers=admin_headers, json={'email': 'owner@example.test', 'fullName': 'Owner Test', 'password': PASSWORD})
    assert r.status_code == 201, r.text
    assert r.json()['user']['role'] == 'owner'
    r = owner.post('/api/auth/login', json={'email': 'owner@example.test', 'password': PASSWORD})
    assert r.status_code == 200, r.text
    viewer = httpx.Client(base_url=base, timeout=15)
    r = owner.post('/api/auth/signup', json={'email': 'viewer@example.test', 'fullName': 'Viewer Test', 'password': PASSWORD})
    assert r.status_code == 201, r.text
    user = r.json()['user']
    r = owner.post('/api/users/' + user['id'] + '/role', json={'role': 'viewer'})
    assert r.status_code == 200, r.text
    r = viewer.post('/api/auth/login', json={'email': 'viewer@example.test', 'password': PASSWORD})
    assert r.status_code == 200, r.text
    return owner, viewer


def ws_handshake(base, path, extra=''):
    host = base.removeprefix('http://')
    with socket.create_connection(('127.0.0.1', int(host.split(':')[1])), timeout=5) as sock:
        sock.sendall((f'GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n{extra}\r\n').encode())
        return sock.recv(4096).decode(errors='replace')


def test_non_loopback_without_credentials_fails_closed(tmp_path):
    env = os.environ.copy()
    env.update(HOST='0.0.0.0', PORT=str(free_port()), VAC_DATA_DIR=str(tmp_path),
               ADMIN_PASSWORD='', AUDIOSOCKET_PORT='0', BRIDGE_SIP_PORT='0')
    result = subprocess.run(['node', 'dist/server.js'], cwd=ROOT, env=env, capture_output=True, text=True, timeout=15)
    assert result.returncode != 0
    assert 'Refusing to bind' in result.stderr


def test_bootstrap_security_headers_and_origin(console, admin_headers):
    status = httpx.get(console + '/api/auth/status').json()
    assert status['adminPasswordConfigured'] and not status['authenticated'] and not status['signupOpen']
    assert httpx.get(console + '/api/state').status_code == 401
    r = httpx.post(console + '/api/auth/signup', json={})
    assert r.status_code == 403 and r.json()['code'] == 'SIGNUP_CLOSED'
    r = httpx.get(console + '/api/state', headers=admin_headers)
    assert r.status_code == 200
    assert r.headers['x-content-type-options'] == 'nosniff'
    assert r.headers['x-frame-options'] == 'DENY'
    assert 'frame-ancestors' in r.headers['content-security-policy']
    for headers in ({'Origin': 'https://evil.example'}, {'Sec-Fetch-Site': 'cross-site'}):
        assert httpx.get(console + '/api/state', headers={**admin_headers, **headers}).status_code == 403
    for path in ('/api/vici/precall', '/api/vici/register-call'):
        assert httpx.get(console + path, headers={'Sec-Fetch-Site': 'cross-site'}).status_code == 403
    assert '403 Forbidden' in ws_handshake(console, '/ws/vici-monitor', 'Origin: https://evil.example\r\n')
    assert '401 Unauthorized' in ws_handshake(console, '/ws/vici-monitor')


def test_viewer_rbac_redaction_and_monitor(console, admin_headers):
    owner, viewer = provision(console, admin_headers)
    try:
        state = owner.get('/api/state').json()['state']
        state['vici']['sipRegistrarHost'] = HOST_SECRET
        r = owner.put('/api/state', json={'state': state})
        assert r.status_code == 200, r.text
        assert HOST_SECRET in owner.get('/api/state').text
        for path in ('/api/state', '/api/health', '/api/vici/status', '/api/diagnostics'):
            r = viewer.get(path, timeout=20)
            assert r.status_code == 200, (path, r.text)
            assert HOST_SECRET not in r.text, path
        assert viewer.get('/api/state').json()['state']['vici']['sipRegistrarHost'] == '••••'
        for method, path in [('post', '/api/state/reset'), ('post', '/api/vici/sip/reload'), ('get', '/api/users')]:
            r = viewer.request(method, path)
            assert r.status_code == 403, (path, r.status_code, r.text)
        r = viewer.put('/api/state', json={'state': state})
        assert r.status_code == 403
        wsurl = console.replace('http://', 'ws://') + '/ws/vici-monitor'
        cookie = viewer.cookies.get('vac_session')
        with connect(wsurl, additional_headers={'Cookie': 'vac_session=' + cookie}, open_timeout=5) as ws:
            raw = ws.recv(timeout=5)
            assert json.loads(raw)['type'] == 'bridge_snapshot'
            assert HOST_SECRET not in raw
        reload_response = owner.post('/api/vici/sip/reload', timeout=20)
        assert reload_response.status_code == 200, reload_response.text
        assert 'sipRegistration' in reload_response.json()
    finally:
        owner.close(); viewer.close()


def test_signup_rate_limit(console, admin_headers):
    with httpx.Client(base_url=console, headers=admin_headers) as client:
        for _ in range(10):
            assert client.post('/api/auth/signup', json={}).status_code == 400
        r = client.post('/api/auth/signup', json={})
        assert r.status_code == 429 and r.json()['code'] == 'SIGNUP_RATE_LIMITED'
        assert r.headers.get('retry-after')


def test_login_ip_limit(console):
    with httpx.Client(base_url=console) as client:
        for i in range(30):
            assert client.post('/api/auth/login', json={'email': f'user{i}@example.test', 'password': 'wrong'}).status_code == 401
        r = client.post('/api/auth/login', json={'email': 'last@example.test', 'password': 'wrong'})
        assert r.status_code == 429 and r.json()['code'] == 'RATE_LIMITED'
        assert r.headers.get('retry-after')


def test_viewer_can_read_csv_export(console, admin_headers):
    owner, viewer = provision(console, admin_headers)
    try:
        r = viewer.get('/api/vici/logs.csv')
        assert r.status_code == 200 and r.headers['content-type'].startswith('text/csv')
        assert {'phone', 'lead_id', 'transcript_summary'} <= set(r.text.splitlines()[0].split(','))
    finally:
        owner.close(); viewer.close()


def test_no_bridge_reload(console_factory, admin_headers):
    script = "const {server}=require('./dist/server.js').createServerWithSimulator({enableBridge:false}); server.listen(Number(process.env.PORT),'127.0.0.1');"
    base, _ = console_factory(script=script)
    r = httpx.post(base + '/api/vici/sip/reload', headers=admin_headers)
    assert r.status_code == 409


@pytest.mark.parametrize('path', ['/api/vici/recordings/..%2Fsecret.wav', '/api/vici/recordings/%2e%2e%2fsecret.wav', '/api/vici/recordings/no-such-file.wav'])
def test_recording_traversal_denied(console, admin_headers, path):
    assert httpx.get(console + path, headers=admin_headers).status_code == 404


def test_parser_and_login_rate_limit(console, admin_headers):
    r = httpx.put(console + '/api/state', headers={**admin_headers, 'Content-Type': 'application/json'}, content='{')
    assert r.status_code == 400 and r.json()['code'] == 'INVALID_BODY'
    r = httpx.put(console + '/api/state', headers={**admin_headers, 'Content-Type': 'application/json'}, content='"' + 'x' * (4 * 1024 * 1024) + '"')
    assert r.status_code == 413 and r.json()['code'] == 'BODY_TOO_LARGE'
    with httpx.Client(base_url=console) as c:
        for _ in range(5):
            assert c.post('/api/auth/login', json={'email': 'nobody@example.test', 'password': 'wrong'}).status_code == 401
        r = c.post('/api/auth/login', json={'email': 'nobody@example.test', 'password': 'wrong'})
        assert r.status_code == 429 and r.headers.get('retry-after')
