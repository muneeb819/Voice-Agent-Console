import os
import subprocess
import sys

import httpx

from conftest import ROOT, free_port, wait_http


def test_console_to_speech_and_failure(console_factory, tmp_path, admin_headers):
    port = free_port()
    speech_url = f'http://127.0.0.1:{port}'
    env = os.environ.copy()
    env.update(SPEECH_BACKEND='fake', SPEECH_DATA_DIR=str(tmp_path / 'speech'),
               SPEECH_API_KEYS='test:test-secret', SPEECH_MCP_ENABLED='false')
    with open(tmp_path / 'speech.log', 'w+') as log:
        speech = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'app.main:app_factory', '--factory',
                                   '--host', '127.0.0.1', '--port', str(port)],
                                  cwd=ROOT / 'speech-service', env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            try:
                wait_http(speech_url + '/readyz', speech)
            except Exception:
                log.flush(); log.seek(0)
                raise RuntimeError('Speech service failed to start: ' + log.read())
            base, _ = console_factory({'SPEECH_SERVICE_URL': speech_url, 'SPEECH_SERVICE_API_KEY': 'test-secret'})
            with httpx.Client(base_url=base, headers=admin_headers, timeout=30) as client:
                diagnostics = client.get('/api/diagnostics')
                assert diagnostics.status_code == 200, diagnostics.text
                report = diagnostics.json()
                findings = report.get('findings') or report.get('report', {}).get('findings', [])
                finding = next(x for x in findings if x['id'] == 'speech.service')
                assert finding['status'] == 'ok', finding
                audio = client.post('/api/assistant/tts', json={'text': 'A short integration test.'})
                assert audio.status_code == 200, audio.text
                assert audio.headers['content-type'].startswith('audio/mpeg') and len(audio.content) > 0
                speech.terminate(); speech.wait(timeout=10)
                failed = client.post('/api/assistant/tts', json={'text': 'The service is stopped.'})
                assert failed.status_code == 502
        finally:
            if speech.poll() is None:
                speech.terminate()
                try:
                    speech.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    speech.kill(); speech.wait()
