"""Managed API keys, quotas, the /v1/realtime WebSocket, and the MCP server (hosted + local)."""
import base64
import json
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.config import Settings
from app.main import create_app
from tests.conftest import wav_bytes

ADMIN = {"Authorization": "Bearer admin-secret"}
ENV = {"Authorization": "Bearer test-secret"}
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18"}


@pytest.fixture
def svc(tmp_path):
    s = Settings(
        backend="fake",
        data_dir=tmp_path,
        api_keys="alice:test-secret",
        admin_keys="root:admin-secret",
        rate_limit_per_min=1000,
        live_endpoint_ms=400,
        sync_max_seconds=5,
    )
    with TestClient(create_app(s)) as c:
        yield c


def new_key(c, **body):
    body.setdefault("name", "customer")
    r = c.post("/v1/admin/keys", headers=ADMIN, json=body)
    assert r.status_code == 201, r.text
    data = r.json()
    return data, {"Authorization": f"Bearer {data['key']}"}


def speak(c, h, text="Hello there."):
    return c.post("/v1/audio/speech", headers=h, json={"input": text, "voice": "af_heart"})


def transcribe(c, h, seconds=1.0):
    return c.post("/v1/audio/transcriptions", headers=h, files={"file": ("a.wav", wav_bytes(seconds))})


def wait_usage(c, h, field, expected, timeout=5.0):
    """Usage is written when the socket's server side finishes; poll instead of sleeping."""
    deadline = time.monotonic() + timeout
    while True:
        value = c.get("/v1/me", headers=h).json()["usage"][field]
        if value == pytest.approx(expected, abs=0.01) or time.monotonic() > deadline:
            return value
        time.sleep(0.05)


def tone_pcm(seconds=1.0, sr=16000):
    return (0.3 * np.sin(2 * np.pi * 300 * np.arange(int(sr * seconds)) / sr) * 32767).astype("<i2")


# ------------------------------------------------------------------ key management
def test_only_admin_can_manage_keys(svc):
    assert svc.post("/v1/admin/keys", headers=ENV, json={"name": "x"}).status_code == 403
    assert svc.get("/v1/admin/keys").status_code == 401
    data, h = new_key(svc, scopes=["stt", "tts"])
    assert data["key"].startswith("sk_spch_") and data["status"] == "active"
    assert svc.post("/v1/admin/keys", headers=h, json={"name": "y"}).status_code == 403
    listed = svc.get("/v1/admin/keys", headers=ADMIN).json()["data"]
    assert [k["id"] for k in listed] == [data["id"]]
    assert "key" not in listed[0] and "hash" not in listed[0]  # secrets never come back


def test_managed_key_works_and_is_hashed_at_rest(svc, tmp_path):
    data, h = new_key(svc)
    assert speak(svc, h).status_code == 200
    assert transcribe(svc, h).status_code == 200
    raw = (tmp_path / "keys.db").read_bytes()
    assert data["key"].encode() not in raw


def test_scopes_are_enforced_rest_and_ws(svc):
    _, tts_only = new_key(svc, scopes=["tts"])
    assert speak(svc, tts_only).status_code == 200
    r = transcribe(svc, tts_only)
    assert r.status_code == 403 and "stt" in r.json()["detail"]
    with pytest.raises(WebSocketDisconnect) as exc:
        with svc.websocket_connect("/v1/stream/stt", headers=tts_only) as ws:
            ws.receive_json()
    assert exc.value.code == 4403
    # cloning needs its own scope
    r = svc.post("/v1/audio/speech", headers=tts_only, json={"input": "Hi.", "voice": "clone:" + "a" * 32})
    assert r.status_code in (403, 501)


def test_revoke_rotate_disable_and_expiry(svc):
    data, h = new_key(svc)
    kid = data["id"]
    rotated = svc.post(f"/v1/admin/keys/{kid}/rotate", headers=ADMIN).json()
    assert speak(svc, h).status_code == 401  # old secret dead immediately
    h2 = {"Authorization": f"Bearer {rotated['key']}"}
    assert speak(svc, h2).status_code == 200 and rotated["id"] == kid
    assert svc.patch(f"/v1/admin/keys/{kid}", headers=ADMIN, json={"disabled": True}).json()["status"] == "disabled"
    assert speak(svc, h2).status_code == 401
    svc.patch(f"/v1/admin/keys/{kid}", headers=ADMIN, json={"disabled": False})
    assert speak(svc, h2).status_code == 200
    assert svc.delete(f"/v1/admin/keys/{kid}", headers=ADMIN).status_code == 204
    assert speak(svc, h2).status_code == 401
    assert svc.post(f"/v1/admin/keys/{kid}/rotate", headers=ADMIN).status_code == 404
    # expiry
    exp, he = new_key(svc, expires_in_days=1)
    store = svc.app.state.rt.keys
    store.update(exp["id"], expires_at=time.time() - 1)
    assert speak(svc, he).status_code == 401


def test_per_key_rate_limit(svc):
    _, h = new_key(svc, rate_limit_per_min=2)
    assert svc.get("/v1/me", headers=h).status_code == 200
    assert svc.get("/v1/me", headers=h).status_code == 200
    assert svc.get("/v1/me", headers=h).status_code == 429


def test_monthly_quotas_and_usage(svc):
    data, h = new_key(svc, monthly_tts_chars=20, monthly_stt_seconds=1.5)
    assert speak(svc, h, "Hello there my friend.").status_code == 200  # 22 chars: over after this one
    r = speak(svc, h)
    assert r.status_code == 429 and r.headers["x-quota-exceeded"] == "tts"
    assert transcribe(svc, h, 1.0).status_code == 200
    assert transcribe(svc, h, 1.0).status_code == 200  # 1.0 used < 1.5, allowed; now 2.0
    assert transcribe(svc, h, 1.0).status_code == 429
    me = svc.get("/v1/me", headers=h).json()
    assert me["usage"]["tts_chars"] == 22 and me["usage"]["stt_seconds"] == pytest.approx(2.0)
    assert me["remaining"] == {"stt_seconds": 0, "tts_chars": 0}
    report = svc.get("/v1/admin/usage", headers=ADMIN).json()["data"]
    assert any(row["owner"] == data["id"] and row["name"] == "customer" for row in report)
    assert svc.get("/v1/admin/usage?period=bad", headers=ADMIN).status_code == 400


def test_job_usage_is_metered(svc):
    _, h = new_key(svc)
    jid = svc.post("/v1/jobs/transcriptions", headers=h, files={"file": ("a.wav", wav_bytes(2.0))}).json()["id"]
    for _ in range(100):
        if svc.get(f"/v1/jobs/{jid}", headers=h).json()["status"] == "completed":
            break
        time.sleep(0.05)
    assert wait_usage(svc, h, "stt_seconds", 2.0) == pytest.approx(2.0)


def test_live_stt_stream_is_metered(svc):
    _, h = new_key(svc)
    pcm = np.concatenate([np.zeros(4000, "<i2"), tone_pcm(1.0), np.zeros(16000, "<i2")])
    with svc.websocket_connect("/v1/stream/stt", headers=h) as ws:
        ws.send_json({"sample_rate": 16000, "partials": False})
        assert ws.receive_json()["type"] == "ready"
        for chunk in np.split(pcm, 12):
            ws.send_bytes(chunk.tobytes())
        assert ws.receive_json()["type"] == "final"
        ws.send_json({"type": "close"})
    expected = len(pcm) / 16000
    assert wait_usage(svc, h, "stt_seconds", expected) == pytest.approx(expected, abs=0.01)


def test_ws_quota_exhausted_refuses_connection(svc):
    data, h = new_key(svc, monthly_stt_seconds=0.5)
    assert transcribe(svc, h, 1.0).status_code == 200
    with pytest.raises(WebSocketDisconnect) as exc:
        with svc.websocket_connect("/v1/stream/stt", headers=h) as ws:
            ws.receive_json()
    assert exc.value.code == 4402


# ------------------------------------------------------------------ realtime
def drain_until(ws, wanted: str, limit=400):
    events, audio = [], 0
    for _ in range(limit):
        msg = ws.receive()
        if msg.get("bytes") is not None:
            audio += len(msg["bytes"])
            continue
        evt = json.loads(msg["text"])
        events.append(evt)
        if evt["type"] == wanted:
            return events, audio
    raise AssertionError(f"never saw {wanted}: {events}")


def test_realtime_listen_and_speak_on_one_socket(svc):
    _, h = new_key(svc)
    with svc.websocket_connect("/v1/realtime", headers=h) as ws:
        created = ws.receive_json()
        assert created["type"] == "session.created" and created["config"]["barge_in"] is True
        ws.send_json({"type": "session.update", "stt": {"sample_rate": 16000, "partials": False}, "tts": {"format": "pcm", "sample_rate": 8000}})
        upd = ws.receive_json()
        assert upd["type"] == "session.updated" and upd["config"]["tts"]["sample_rate"] == 8000
        ws.send_json({"type": "speak", "id": "greet", "text": "Hello. This is a test."})
        events, audio = drain_until(ws, "audio.done")
        assert events[0] == {"type": "audio.start", "id": "greet", "sample_rate": 8000, "format": "pcm"}
        assert audio > 0
        pcm = np.concatenate([np.zeros(4000, "<i2"), tone_pcm(1.0), np.zeros(16000, "<i2")])
        for chunk in np.split(pcm, 12):
            ws.send_bytes(chunk.tobytes())
        events, _ = drain_until(ws, "transcript.final")
        assert events[0]["type"] == "speech.started" and "fake transcript" in events[-1]["text"]
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"
        ws.send_json({"type": "close"})
        closed = ws.receive_json()
        assert closed["type"] == "session.closed" and closed["usage"]["tts_chars"] == len("Hello. This is a test.")
        assert closed["usage"]["stt_seconds"] == pytest.approx(len(pcm) / 16000, abs=0.01)


def test_realtime_barge_in_stops_bot_audio(svc, monkeypatch):
    rt = svc.app.state.rt
    fake = rt.tts.stream

    def slow(text, voice, speed):
        for chunk in fake(text, voice, speed):
            time.sleep(0.03)
            yield chunk

    monkeypatch.setattr(rt.tts, "stream", slow)
    _, h = new_key(svc)
    with svc.websocket_connect("/v1/realtime", headers=h) as ws:
        ws.receive_json()
        ws.send_json({"type": "session.update", "stt": {"sample_rate": 16000, "partials": False}})
        ws.receive_json()
        ws.send_json({"type": "speak", "id": "long", "text": "One. " * 200})
        drain_until(ws, "audio.start")
        for chunk in np.split(tone_pcm(1.0), 8):  # caller talks over the bot
            ws.send_bytes(chunk.tobytes())
        events, _ = drain_until(ws, "speech.interrupted")
        assert not any(e["type"] == "audio.done" for e in events)
        # the GPU slot was released: the bot can talk again right away
        ws.send_json({"type": "speak", "id": "next", "text": "Sorry, go ahead."})
        events, _ = drain_until(ws, "audio.done")
        assert events[-1]["id"] == "next"


def test_realtime_rejects_bad_messages_and_missing_scope(svc):
    _, stt_only = new_key(svc, scopes=["stt"])
    with svc.websocket_connect("/v1/realtime", headers=stt_only) as ws:
        ws.receive_json()
        ws.send_json({"type": "speak", "text": "Hi."})
        assert "tts" in ws.receive_json()["message"]
        ws.send_text("not json")
        assert ws.receive_json()["type"] == "error"
        ws.send_json({"type": "session.update", "stt": {"encoding": "opus"}})
        assert ws.receive_json()["type"] == "error"
        ws.send_json({"type": "nope"})
        assert ws.receive_json()["type"] == "error"
    _, clone_only = new_key(svc, scopes=["clone"])
    with pytest.raises(WebSocketDisconnect) as exc:
        with svc.websocket_connect("/v1/realtime", headers=clone_only) as ws:
            ws.receive_json()
    assert exc.value.code == 4403


def test_browser_token_is_single_use_and_real_keys_never_in_query(svc):
    data, h = new_key(svc)
    tok = svc.post("/v1/realtime/sessions", headers=h).json()
    assert tok["token"].startswith("ek_spch_") and tok["expires_at"] > time.time()
    with svc.websocket_connect(f"/v1/realtime?token={tok['token']}") as ws:
        assert ws.receive_json()["type"] == "session.created"
    for bad in (tok["token"], data["key"]):  # reused token / real key in the URL
        with pytest.raises(WebSocketDisconnect) as exc:
            with svc.websocket_connect(f"/v1/realtime?token={bad}") as ws:
                ws.receive_json()
        assert exc.value.code == 4401
    # a token minted before the key was revoked stops working
    tok2 = svc.post("/v1/realtime/sessions", headers=h).json()["token"]
    svc.delete(f"/v1/admin/keys/{data['id']}", headers=ADMIN)
    with pytest.raises(WebSocketDisconnect):
        with svc.websocket_connect(f"/v1/realtime?token={tok2}") as ws:
            ws.receive_json()


# ------------------------------------------------------------------ hosted MCP (/mcp)
def mcp_call(c, h, method, params=None, rid=1):
    r = c.post("/mcp", headers={**MCP_HEADERS, **h}, json={"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}})
    return r


def tool(c, h, name, args):
    r = mcp_call(c, h, "tools/call", {"name": name, "arguments": args})
    assert r.status_code == 200, r.text
    return r.json()["result"]


def test_mcp_requires_api_key(svc):
    r = svc.post("/mcp", headers=MCP_HEADERS, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert r.status_code == 401
    r = svc.post("/mcp", headers={**MCP_HEADERS, "Authorization": "Bearer nope"}, json={})
    assert r.status_code == 401


def test_mcp_handshake_and_tools(svc):
    _, h = new_key(svc)
    init = mcp_call(svc, h, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}})
    assert init.status_code == 200 and init.json()["result"]["serverInfo"]["name"] == "speech-service"
    names = {t["name"] for t in mcp_call(svc, h, "tools/list").json()["result"]["tools"]}
    assert names == {"transcribe_audio", "get_transcription_job", "synthesize_speech", "list_voices", "get_usage", "service_status"}


def test_mcp_speak_transcribe_and_usage(svc):
    _, h = new_key(svc)
    res = tool(svc, h, "synthesize_speech", {"text": "Hello there.", "format": "wav"})
    audio = next(c for c in res["content"] if c["type"] == "audio")
    assert audio["mimeType"] == "audio/wav" and base64.b64decode(audio["data"])[:4] == b"RIFF"
    info = json.loads(next(c for c in res["content"] if c["type"] == "text")["text"])
    assert "saved_to" not in info  # hosted server never writes files
    b64 = base64.b64encode(wav_bytes(1.0)).decode()
    res = tool(svc, h, "transcribe_audio", {"audio_base64": b64, "timestamps": True})
    out = res["structuredContent"] if res.get("structuredContent") else json.loads(res["content"][0]["text"])
    assert "fake transcript" in out["text"] and out["segments"]
    usage = tool(svc, h, "get_usage", {})
    me = res_json(usage)
    assert me["usage"]["tts_chars"] == len("Hello there.") and me["usage"]["stt_seconds"] == pytest.approx(1.0)
    voices = res_json(tool(svc, h, "list_voices", {}))
    assert "af_heart" in voices["stock_voices"]


def res_json(result):
    if result.get("structuredContent"):
        return result["structuredContent"]
    return json.loads(result["content"][0]["text"])


def test_mcp_long_audio_falls_back_to_job(svc):
    _, h = new_key(svc)
    b64 = base64.b64encode(wav_bytes(7.0)).decode()  # sync limit in this fixture is 5 s
    out = res_json(tool(svc, h, "transcribe_audio", {"audio_base64": b64, "wait_seconds": 30}))
    assert out["status"] == "completed" and "7.0s" in out["text"]
    again = res_json(tool(svc, h, "get_transcription_job", {"job_id": out["job_id"]}))
    assert again["status"] == "completed"


def test_mcp_hosted_refuses_local_paths_urls_and_missing_scope(svc):
    _, tts_only = new_key(svc, scopes=["tts"])
    for args in ({"audio_path": "/etc/passwd"}, {"audio_url": "http://169.254.169.254/latest"}):
        res = tool(svc, tts_only, "transcribe_audio", args)
        assert res["isError"] is True
    res = tool(svc, tts_only, "transcribe_audio", {"audio_base64": base64.b64encode(wav_bytes(1.0)).decode()})
    assert res["isError"] is True and "scope" in res["content"][0]["text"]
    res = tool(svc, tts_only, "transcribe_audio", {"audio_base64": "!!!not base64"})
    assert res["isError"] is True


def test_mcp_rate_limit_applies(svc):
    _, h = new_key(svc, rate_limit_per_min=1)
    assert mcp_call(svc, h, "tools/list").status_code == 200
    assert mcp_call(svc, h, "tools/list").status_code == 429


# ------------------------------------------------------------------ local (stdio) MCP server
def test_local_mcp_reads_and_writes_files(svc, tmp_path):
    import httpx

    from speech_client.client import AsyncSpeechClient
    from speech_mcp.server import build_server

    _, h = new_key(svc)
    key = h["Authorization"][7:]
    app = svc.app
    server = build_server(
        lambda _ctx: AsyncSpeechClient("http://x", key, transport=httpx.ASGITransport(app=app)),
        mode="local",
        output_dir=tmp_path / "out",
    )
    wav = tmp_path / "in.wav"
    wav.write_bytes(wav_bytes(1.0))

    async def run():
        from mcp import Client

        async with Client(server) as client:
            t = await client.call_tool("transcribe_audio", {"audio_path": str(wav)})
            s = await client.call_tool("synthesize_speech", {"text": "Saved locally.", "format": "mp3"})
            return t, s

    t, s = svc.portal.call(run)
    text = t.structured_content or json.loads(t.content[0].text)
    assert "fake transcript" in text["text"]
    info = json.loads(next(c for c in s.content if c.type == "text").text)
    saved = tmp_path / "out"
    assert info["saved_to"].startswith(str(saved)) and list(saved.glob("*.mp3"))


def test_python_sdk_roundtrip(svc):
    from speech_client.client import AsyncSpeechClient
    import httpx

    _, h = new_key(svc)

    async def run():
        async with AsyncSpeechClient("http://x", h["Authorization"][7:], transport=httpx.ASGITransport(app=svc.app)) as c:
            audio = await c.speak("Hi there.", format="wav")
            text = await c.transcribe(audio, filename="hi.wav")
            chunks = [x async for x in c.speak_stream("One. Two.", format="pcm")]
            me = await c.me()
            return audio, text, chunks, me

    audio, text, chunks, me = svc.portal.call(run)
    assert audio[:4] == b"RIFF" and "fake transcript" in text["text"] and b"".join(chunks)
    assert me["usage"]["tts_chars"] == len("Hi there.") + len("One. Two.")


# ------------------------------------------------------------------ caller intents
def test_intents_keyword_fallback_and_scope(svc):
    _, tts_only = new_key(svc, scopes=["tts"])
    assert svc.post("/v1/intents/classify", headers=tts_only, json={"text": "hi"}).status_code == 403
    _, h = new_key(svc)
    r = svc.post("/v1/intents/classify", headers=h, json={"text": "can I speak to a real person"})
    assert r.status_code == 200 and r.json()["intent"] == "request_human" and r.json()["model"] == "keywords"
    r = svc.post("/v1/intents/classify", headers=h, json={"texts": ["yes that's me", "march third 1990", "stop calling me"]})
    assert [x["intent"] for x in r.json()["results"]] == ["affirm", "answer", "opt_out"]
    assert svc.post("/v1/intents/classify", headers=h, json={"text": "  "}).status_code == 400


def test_trained_intent_model(tmp_path):
    from pathlib import Path

    model_dir = Path(__file__).resolve().parents[1] / "models" / "caller-intent"
    if not (model_dir / "intent_exemplars.json").is_file():
        pytest.skip("trained intent model not present")
    pytest.importorskip("sentence_transformers")
    s = Settings(backend="fake", data_dir=tmp_path, api_keys="alice:test-secret", intent_model=str(model_dir), rate_limit_per_min=1000)
    with TestClient(create_app(s)) as c:
        cases = {
            "you're speaking with her": "affirm",
            "nope I'm just a co-signer": "deny",
            "is there a person I can speak with": "request_human",
            "hold on, is this a computer talking": "ask_if_bot",
            "add me to your do-not-call list": "opt_out",
            "August 30th, 1982": "answer",
            "six six one zero": "answer",
        }
        r = c.post("/v1/intents/classify", headers=ENV, json={"texts": list(cases)})
        assert r.status_code == 200 and r.json()["model"] == "knn-sentence-transformer"
        got = [x["intent"] for x in r.json()["results"]]
        assert got == list(cases.values()), got


# ------------------------------------------------------------------ SSML
def _wav_seconds(data: bytes) -> float:
    import soundfile as sf
    import io as _io

    audio, sr = sf.read(_io.BytesIO(data))
    return len(audio) / sr


def test_ssml_breaks_are_exact_and_validated(svc):
    _, h = new_key(svc)
    plain = svc.post("/v1/audio/speech", headers=h, json={"input": "Hi. There.", "response_format": "wav"})
    ssml = svc.post("/v1/audio/speech", headers=h, json={"input": '<speak>Hi.<break time="500ms"/>There.</speak>', "response_format": "wav"})
    assert plain.status_code == ssml.status_code == 200, (plain.status_code, plain.text[:200], ssml.status_code, ssml.text[:200])
    assert _wav_seconds(ssml.content) - _wav_seconds(plain.content) == pytest.approx(0.5, abs=0.02)
    for bad in ("<speak>unclosed", '<!DOCTYPE x [<!ENTITY a "b">]><speak>&a;</speak>'):
        r = svc.post("/v1/audio/speech", headers=h, json={"input": bad, "ssml": True})
        assert r.status_code == 400, r.text
    # ssml=false reads markup-looking text literally (no parsing)
    assert svc.post("/v1/audio/speech", headers=h, json={"input": "<speak>Hi.</speak>", "ssml": False}).status_code == 200
    # metering counts spoken characters, not markup
    me = svc.get("/v1/me", headers=h).json()["usage"]["tts_chars"]
    assert me < len('<speak>Hi.<break time="500ms"/>There.</speak>') + len("Hi. There.") + len("<speak>Hi.</speak>")
    status = svc.get("/", headers={"Accept": "application/json"}).json()
    assert "ssml" in status["features"]
    langs = svc.get("/v1/voices/stock", headers=h).json()["languages"]
    assert langs["ef_dora"] == "es" and langs["af_heart"] == "en-US"


def test_ssml_over_realtime_socket(svc):
    _, h = new_key(svc)
    with svc.websocket_connect("/v1/realtime", headers=h) as ws:
        ws.receive_json()
        ws.send_json({"type": "speak", "id": "s", "text": '<speak>One.<break time="1s"/>Two.</speak>'})
        events, audio = drain_until(ws, "audio.done")
        # pcm16 @ 24 kHz: two 0.2 s fake sentences + 1 s silence = 1.4 s
        assert audio == pytest.approx(int(1.4 * 24000) * 2, rel=0.02)


def test_ssml_pitch_parsing_and_shift():
    import numpy as np

    from app import prosody
    from app.ssml import parse

    segs = [s for s in parse('<speak>Hi <prosody pitch="+2st" rate="95%">there</prosody> <prosody pitch="high"><prosody pitch="x-high">max</prosody></prosody></speak>') if s.text.strip()]
    assert segs[0].pitch == 0 and abs(segs[1].pitch - 2) < 1e-9 and abs(segs[1].rate - 0.95) < 1e-9
    assert segs[2].pitch == 4.0  # 1.5 + 3 clamped to 4
    sr = 24000
    t = np.arange(sr) / sr
    tone = (0.3 * np.sign(np.sin(2 * np.pi * 150 * t))).astype(np.float32)  # pitched, voice-like buzz
    out = prosody.shift_pitch(tone, sr, 2.0)
    assert out.shape == tone.shape and np.isfinite(out).all()
    if prosody.AVAILABLE:
        f = np.abs(np.fft.rfft(out[2400:-2400]))
        peak = np.argmax(f[50:400]) + 50  # bin = Hz for a 1 s window minus edges (19200 samples -> 1.25 Hz/bin)
        hz = peak * sr / (out.size - 4800)
        assert 160 < hz < 180, hz  # 150 Hz * 2^(2/12) = 168 Hz


def test_embeddings_endpoint(svc):
    client = svc
    _, h = new_key(svc, name="emb", scopes=["stt"])
    r = client.post("/v1/embeddings", json={"input": ["how much does it cost", "what is the price", "book me for tuesday"]}, headers=h)
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert len(d) == 3 and abs(sum(x * x for x in d[0]["embedding"]) - 1) < 1e-3
    assert client.post("/v1/embeddings", json={"input": []}, headers=h).status_code == 400
    assert "embeddings" in client.get("/").json()["features"]


def test_live_stt_speech_start_event(svc):
    """speech_events: true announces speech before the transcript (barge-in signal for gateways)."""
    _, h = new_key(svc)
    pcm = np.concatenate([np.zeros(4000, "<i2"), tone_pcm(1.0), np.zeros(16000, "<i2")])
    with svc.websocket_connect("/v1/stream/stt", headers=h) as ws:
        ws.send_json({"sample_rate": 16000, "partials": False, "speech_events": True})
        assert ws.receive_json()["type"] == "ready"
        for chunk in np.split(pcm, 12):
            ws.send_bytes(chunk.tobytes())
        events = [ws.receive_json()["type"] for _ in range(2)]
        ws.send_json({"type": "close"})
    assert events == ["speech_start", "final"]
    with svc.websocket_connect("/v1/stream/stt", headers=h) as ws:
        ws.send_json({"speech_events": "yes"})
        assert ws.receive_json()["type"] == "error"
