from __future__ import annotations

import re
import threading
from typing import Iterator

import numpy as np

from app.config import Settings

KOKORO_VOICES = [
    "af_heart", "af_alloy", "af_aoede", "af_bella", "af_jessica", "af_kore", "af_nicole", "af_nova",
    "af_river", "af_sarah", "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam",
    "am_michael", "am_onyx", "am_puck", "am_santa",
    "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
    # Non-English Kokoro voices (G2P via espeak-ng, installed in the image). Write the text in
    # that language; the first letter of the voice picks the pipeline.
    "ef_dora", "em_alex", "em_santa",          # Spanish
    "hf_alpha", "hf_beta", "hm_omega", "hm_psi",  # Hindi (Devanagari text; Urdu speakers understand Hindustani)
    "ff_siwis",                                # French
    "if_sara", "im_nicola",                    # Italian
    "pf_dora", "pm_alex", "pm_santa",          # Brazilian Portuguese
]

LANG_BY_PREFIX = {"a": "en-US", "b": "en-GB", "e": "es", "h": "hi", "f": "fr", "i": "it", "p": "pt-BR", "j": "ja", "z": "zh"}


def voice_language(voice: str) -> str:
    return LANG_BY_PREFIX.get(voice[:1], "en-US") if not voice.startswith("clone:") else "clone"


MAX_PHRASE_WORDS = 10
_SENT = re.compile(r"(?<=[.!?।])\s+")
_CLAUSE = re.compile(r"(?<=[,;:])\s+")
_NUMBER_WORDS = set(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen "
    "seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million "
    "billion point oh".split()
)
_JOINERS = {"and", "but", "or", "so", "with", "because", "then", "which", "that", "while", "y", "pero", "con", "que", "aur", "lekin"}


def phrases(text: str, max_words: int = MAX_PHRASE_WORDS) -> list[str]:
    """Split text into speakable phrases: sentences, then (for long sentences) clauses at commas,
    then before a joining word near the middle. Kokoro makes each phrase in one pass, so short
    phrases mean audio keeps flowing on a slow CPU (a 6 s sentence took 2.1 s to make and left a
    hole after a short "Thanks."). Every split is at a natural breath point, so prosody barely changes."""
    out: list[str] = []

    def split_long(chunk: str) -> None:
        words = chunk.split()
        if len(words) <= max_words:
            out.append(chunk)
            return
        mid = len(words) // 2
        def is_num(w: str) -> bool:
            w = w.lower().strip(",.$%")
            return w in _NUMBER_WORDS or w.replace("-", "").isdigit() or any(p in _NUMBER_WORDS for p in w.split("-"))

        # a joining word between two number words is part of the number ("one hundred and forty nine")
        cands = [
            i
            for i, w in enumerate(words)
            if 3 <= i <= len(words) - 3 and w.lower().strip(",.") in _JOINERS and not (is_num(words[i - 1]) and is_num(words[i + 1]))
        ]
        if not cands:
            out.append(chunk)  # no natural break: keep it whole rather than cut mid-phrase
            return
        i = min(cands, key=lambda k: abs(k - mid))
        split_long(" ".join(words[:i]))
        split_long(" ".join(words[i:]))

    for sent in _SENT.split(text.strip()):
        if not sent:
            continue
        if len(sent.split()) <= max_words:
            out.append(sent)
            continue
        parts = [p for p in _CLAUSE.split(sent) if p]
        # keep tiny tails ("with free delivery.") attached to the previous clause only if very short
        merged: list[str] = []
        for p in parts:
            if merged and len(p.split()) < 3:
                merged[-1] = f"{merged[-1]} {p}"
            else:
                merged.append(p)
        for p in merged:
            split_long(p)
    return out


class KokoroTTS:
    name = "kokoro"
    sample_rate = 24000

    def __init__(self, s: Settings):
        from kokoro import KPipeline

        self._device, self._repo = s.tts_device, s.tts_repo
        self._pipes = {"a": KPipeline(lang_code="a", repo_id=s.tts_repo, device=s.tts_device)}
        self._extra = [v.strip() for v in s.extra_voices.split(",") if v.strip()]
        self._lock = threading.Lock()

    def voices(self) -> list[str]:
        return KOKORO_VOICES + self._extra

    def _pipe(self, voice: str):
        lang = voice[0]
        if lang not in self._pipes:
            from kokoro import KPipeline

            self._pipes[lang] = KPipeline(
                lang_code=lang,
                repo_id=self._repo,
                device=self._device,
                model=self._pipes["a"].model,
            )
        return self._pipes[lang]

    def stream(self, text: str, voice: str, speed: float) -> Iterator[np.ndarray]:
        if voice not in self.voices():
            raise ValueError(f"Unknown voice '{voice}'")
        import torch

        with self._lock, torch.inference_mode():
            # Split at sentence ends (and the Devanagari danda) so the first sentence is sent
            # while the rest is still being generated. Kokoro's default splits only on newlines,
            # which made time-to-first-audio equal the whole line (5.5 s for the greeting on CPU).
            # One phrase per line; Kokoro then makes (and we send) one phrase at a time.
            for _, _, audio in self._pipe(voice)("\n".join(phrases(text)), voice=voice, speed=speed, split_pattern=r"\n+"):
                if audio is None:
                    continue
                if hasattr(audio, "detach"):
                    audio = audio.detach().cpu().numpy()
                pcm = np.asarray(audio, dtype=np.float32).reshape(-1)
                if len(pcm):
                    yield pcm
