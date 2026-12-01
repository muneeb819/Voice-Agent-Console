"""Pitch shifting for SSML <prosody pitch>, done after synthesis.

Kokoro and Chatterbox have no pitch input, so a segment is synthesized normally and then moved up or
down with Praat's PSOLA (overlap-add on pitch periods). PSOLA keeps the formants (the "who is
speaking" part of the voice) and the duration, so a 1-3 semitone shift sounds like the same person
speaking a little higher or lower, not like a sped-up tape. Larger shifts start to sound processed,
which is why app/ssml.py clamps to +/-4 semitones.

If praat-parselmouth is not installed the audio passes through unchanged (pitch is a nicety, never a
reason to fail a request); GET / reports "pitch" in features only when it is available.
"""
from __future__ import annotations

import logging

import numpy as np

log = logging.getLogger(__name__)

try:  # optional dependency
    import parselmouth
    from parselmouth.praat import call

    AVAILABLE = True
except Exception:  # pragma: no cover - depends on the install
    AVAILABLE = False


def shift_pitch(audio: np.ndarray, sr: int, semitones: float) -> np.ndarray:
    """Return audio with its pitch moved by `semitones`; same length, same voice character."""
    if not AVAILABLE or abs(semitones) < 0.05 or audio.size < sr // 20:
        return audio
    try:
        snd = parselmouth.Sound(audio.astype(np.float64), sampling_frequency=sr)
        # 75-600 Hz covers adult male and female speaking voices.
        manip = call(snd, "To Manipulation", 0.01, 75, 600)
        tier = call(manip, "Extract pitch tier")
        call(tier, "Multiply frequencies", snd.xmin, snd.xmax, 2 ** (semitones / 12))
        call([tier, manip], "Replace pitch tier")
        out = call(manip, "Get resynthesis (overlap-add)").values[0]
        out = out.astype(np.float32)
        # PSOLA can add a sample or two; keep the length exact so pauses stay exact.
        if out.size != audio.size:
            out = np.resize(out, audio.size) if out.size > audio.size else np.pad(out, (0, audio.size - out.size))
        peak = float(np.max(np.abs(out))) if out.size else 0.0
        if peak > 0.99:
            out *= 0.99 / peak
        return out
    except Exception as exc:  # never fail synthesis because of a pitch effect
        log.warning("pitch shift skipped: %s", exc)
        return audio
