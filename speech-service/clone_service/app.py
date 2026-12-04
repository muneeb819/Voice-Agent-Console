"""Chatterbox voice-cloning worker. Runs in its own container (pinned PyTorch stack differs from the main service).

Models (CLONE_MODEL):
  turbo         Chatterbox Turbo, English, fastest (default)
  multilingual  Chatterbox Multilingual: the SAME cloned voice speaks any of its languages
                (ar da de el en es fi fr he hi it ja ko ms nl no pl pt ru sv sw tr zh); pick per request
                with "language". Urdu is not in the list; Hindi ("hi") is the closest.
Device (CLONE_DEVICE): auto (GPU when present, else CPU), cuda, or cpu. CPU works; it is slower
(several seconds per sentence), so on CPU use cloning for recorded prompts and offline jobs, or
give the worker more cores.

Safeguards: only voices registered through the main API (with a consent record) can be used, the shared secret is
required, and the model's default Perth watermark is left enabled."""
from __future__ import annotations

import hmac
import io
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

DATA_DIR = Path(os.environ.get("CLONE_DATA_DIR", "/data"))
TOKEN = os.environ.get("CLONE_TOKEN", "")
FAKE = os.environ.get("CLONE_FAKE") == "1"
MAX_CHARS = int(os.environ.get("CLONE_MAX_CHARS", "2000"))

_model = None
_sr = 24000
_lock = threading.Lock()  # one generation at a time per worker
_prepared: str | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    load()
    yield


MODEL = os.environ.get("CLONE_MODEL", "turbo").strip().lower()
MULTI_LANGS = {"ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja", "ko", "ms", "nl", "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh"}
_device = "cpu"


def pick_device() -> str:
    want = os.environ.get("CLONE_DEVICE", "auto").strip().lower()
    import torch

    if want == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CLONE_DEVICE=cuda but no CUDA GPU is visible")
    if want in ("cuda", "cpu"):
        return want
    return "cuda" if torch.cuda.is_available() else "cpu"


def load() -> None:
    global _model, _sr, _device
    if not TOKEN:
        raise RuntimeError("CLONE_TOKEN must be set")
    if FAKE:
        return
    import torch

    _device = pick_device()
    if _device == "cpu":
        torch.set_num_threads(int(os.environ.get("CLONE_CPU_THREADS", os.cpu_count() or 2)))
        # The multilingual loader calls torch.load without map_location on some files, and the
        # checkpoints were saved on a GPU: on a CPU-only host that fails unless we map to CPU.
        _orig_load = torch.load

        def _cpu_load(*a, **kw):
            kw.setdefault("map_location", "cpu")
            return _orig_load(*a, **kw)

        torch.load = _cpu_load
    model_dir = os.environ.get("CLONE_MODEL_DIR")
    if MODEL == "multilingual":
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS as Model
    else:
        from chatterbox.tts_turbo import ChatterboxTurboTTS as Model
    _model = Model.from_local(model_dir, device=_device) if model_dir else Model.from_pretrained(device=_device)
    _sr = _model.sr


app = FastAPI(title="clone-worker", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


class Req(BaseModel):
    voice_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    text: str = Field(min_length=1)
    # Emotion intensity, applied when the reference voice is prepared (Turbo reads
    # it from the conditionals); and sampling temperature (livelier when higher).
    exaggeration: float = Field(0.5, ge=0.25, le=2.0)
    temperature: float = Field(0.8, ge=0.3, le=1.5)
    # Multilingual model only: the language to speak, in the cloned voice ("en", "es", "hi", ...).
    language: str | None = Field(None, pattern=r"^[a-z]{2}(-[A-Za-z]{2})?$")


@app.get("/healthz")
def healthz():
    return {
        "status": "ok",
        "model": "fake" if FAKE else MODEL,
        "device": "fake" if FAKE else _device,
        "languages": sorted(MULTI_LANGS) if MODEL == "multilingual" else ["en"],
    }


@app.post("/synthesize")
def synthesize(req: Req, x_clone_token: str = Header("")):
    global _prepared
    if not hmac.compare_digest(x_clone_token.encode(), TOKEN.encode()):
        raise HTTPException(401, "bad token")
    if len(req.text) > MAX_CHARS:
        raise HTTPException(413, "text too long")
    lang = (req.language or "en").split("-")[0].lower()
    if MODEL == "multilingual" and lang not in MULTI_LANGS:
        raise HTTPException(422, f"language '{lang}' not supported by the multilingual clone model")
    if MODEL != "multilingual" and lang != "en":
        raise HTTPException(422, "this clone worker runs the English model; set CLONE_MODEL=multilingual for other languages")
    ref = DATA_DIR / "voices" / req.voice_id / "reference.wav"
    if not ref.is_file():  # voice deleted (consent withdrawn) or never registered
        raise HTTPException(404, "voice not found")
    buf = io.BytesIO()
    if FAKE:
        t = np.arange(int(0.3 * _sr)) / _sr
        sf.write(buf, (0.2 * np.sin(2 * np.pi * 330 * t)).astype(np.float32), _sr, format="WAV")
        return Response(buf.getvalue(), media_type="audio/wav")
    import torch

    with _lock, torch.inference_mode():
        if hasattr(_model, "prepare_conditionals"):  # cache reference conditioning between requests
            key = f"{req.voice_id}:{req.exaggeration:.2f}"
            if _prepared != key:
                _model.prepare_conditionals(str(ref), exaggeration=req.exaggeration)
                _prepared = key
            kw = {"language_id": lang} if MODEL == "multilingual" else {}
            wav = _model.generate(req.text, temperature=req.temperature, **kw)
        else:
            kw = {"language_id": lang} if MODEL == "multilingual" else {}
            wav = _model.generate(req.text, audio_prompt_path=str(ref), exaggeration=req.exaggeration, temperature=req.temperature, **kw)
    sf.write(buf, wav.detach().cpu().numpy().reshape(-1), _sr, format="WAV", subtype="PCM_16")
    return Response(buf.getvalue(), media_type="audio/wav")
