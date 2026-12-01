"""Sentence embeddings for retrieval: POST /v1/embeddings (OpenAI-compatible shape).

Voice agents without an LLM answer from their own data: FAQ entries, objection handlers, product
facts. Matching what the caller said to the right entry is a nearest-neighbour search over sentence
embeddings, which a small CPU model does in a few milliseconds.

The model is a general multilingual paraphrase model (not the caller-intent model, which was trained
to pull all phrasings of one *intent* together and would blur distinct FAQ questions). It maps
English, Spanish, Hindi/Urdu (romanized too, reasonably), Arabic and ~50 other languages into one
space, so an FAQ written in English still matches a question asked in Spanish.

Loaded lazily on the first request; set SPEECH_EMBED_MODEL to a local path for offline installs or
to "off" to disable the endpoint.
"""
from __future__ import annotations

import logging
import threading

log = logging.getLogger(__name__)

DEFAULT_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"


class Embedder:
    def __init__(self, model: str, device: str = "cpu"):
        self.model_name = model
        self.device = device
        self._model = None
        self._lock = threading.Lock()

    @property
    def enabled(self) -> bool:
        return self.model_name.lower() not in ("", "off", "none")

    def _load(self):
        if self._model is None:
            from sentence_transformers import SentenceTransformer

            log.info("loading embedding model", extra={"event": "embed_model", "model": self.model_name})
            self._model = SentenceTransformer(self.model_name, device=self.device)
        return self._model

    @property
    def dimensions(self) -> int | None:
        return self._model.get_sentence_embedding_dimension() if self._model is not None else None

    def embed(self, texts: list[str]) -> list[list[float]]:
        with self._lock:
            m = self._load()
            vecs = m.encode(texts, normalize_embeddings=True, batch_size=64, convert_to_numpy=True)
        return [[round(float(x), 6) for x in v] for v in vecs]


class HashEmbedder:
    """Dependency-free stand-in for tests and the fake backend: hashed bag of words + bigrams."""

    model_name = "hash-bow"
    enabled = True
    dimensions = 256

    def embed(self, texts: list[str]) -> list[list[float]]:
        import math
        import re
        import zlib

        out = []
        for t in texts:
            v = [0.0] * self.dimensions
            w = re.findall(r"[a-z0-9]+", t.lower())
            for tok in w + [a + "_" + b for a, b in zip(w, w[1:])]:
                v[zlib.crc32(tok.encode()) % self.dimensions] += 1.0
            n = math.sqrt(sum(x * x for x in v)) or 1.0
            out.append([round(x / n, 6) for x in v])
        return out


def build_embedder(model: str, backend: str, device: str = "cpu"):
    if backend == "fake":
        return HashEmbedder()
    return Embedder(model, device)
