import os
import socket
import subprocess
import time
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[2]
ADMIN_PASSWORD = 'e2e-admin-password-very-long'


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def wait_http(url, process, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f'Process exited {process.returncode}; see its log')
        try:
            if httpx.get(url, timeout=1).status_code < 500:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.1)
    raise RuntimeError(f'Timed out waiting for {url}')


@pytest.fixture
def console_factory(tmp_path):
    processes = []
    def start(extra_env=None, script=None):
        port = free_port()
        data = tmp_path / f'console-{port}'
        data.mkdir()
        env = os.environ.copy()
        env.update(HOST='127.0.0.1', PORT=str(port), VAC_DATA_DIR=str(data),
                   ADMIN_PASSWORD=ADMIN_PASSWORD, AUDIOSOCKET_PORT='0', BRIDGE_SIP_PORT='0')
        env.update(extra_env or {})
        log = open(tmp_path / f'console-{port}.log', 'w+')
        cmd = ['node', '-e', script] if script else ['node', 'dist/server.js']
        p = subprocess.Popen(cmd, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
        processes.append((p, log))
        base = f'http://127.0.0.1:{port}'
        try:
            wait_http(base + '/health/live', p)
        except Exception:
            log.flush(); log.seek(0)
            raise RuntimeError(f'Console failed to start: {log.read()}')
        return base, p
    yield start
    for p, log in processes:
        if p.poll() is None:
            p.terminate()
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill(); p.wait()
        log.close()


@pytest.fixture
def console(console_factory):
    return console_factory()[0]


@pytest.fixture
def admin_headers():
    return {'Authorization': f'Bearer {ADMIN_PASSWORD}'}
