"""Caller-intent classification for voice agents (POST /v1/intents/classify).

A fine-tuned sentence-transformers bi-encoder embeds the utterance; the label comes from a
k-nearest-neighbour vote over the labelled exemplars shipped with the model
(intent_exemplars.json). Training: training/caller_intent/ (train-sentence-transformers skill).

Below the similarity floor the result is "answer": the safe default for a verification agent,
because an answer is simply scored (and retried if wrong), while action intents such as
request_human or opt_out change the call.
"""
from __future__ import annotations

import json
import logging
import re
import threading
from collections import defaultdict
from pathlib import Path

log = logging.getLogger("intents")


class IntentUnavailable(Exception):
    pass


class KnnIntentClassifier:
    name = "knn-sentence-transformer"

    def __init__(self, model_dir: Path, device: str = "cpu", k: int = 5, floor: float = 0.45):
        from sentence_transformers import SentenceTransformer

        meta = json.loads((model_dir / "intent_exemplars.json").read_text())
        self.intents: list[str] = meta["intents"]
        self.k, self.floor = k, floor
        self.model = SentenceTransformer(str(model_dir), device=device)
        texts = [e["text"] for e in meta["exemplars"]]
        self.labels = [e["intent"] for e in meta["exemplars"]]
        self.emb = self.model.encode(texts, normalize_embeddings=True, convert_to_tensor=True, batch_size=256)
        self._lock = threading.Lock()  # torch inference on one model instance, one at a time
        log.info("intent model loaded", extra={"event": "intent_model", "exemplars": len(texts)})

    def classify(self, texts: list[str]) -> list[dict]:
        with self._lock:
            q = self.model.encode(texts, normalize_embeddings=True, convert_to_tensor=True)
            sims = q @ self.emb.T
        out = []
        for row in sims:
            top = row.topk(min(self.k, row.shape[0]))
            votes: dict[str, float] = defaultdict(float)
            for s, i in zip(top.values.tolist(), top.indices.tolist()):
                votes[self.labels[i]] += s
            intent, score = max(votes.items(), key=lambda kv: kv[1])
            top1 = float(top.values[0])
            if top1 < self.floor:
                intent = "answer"
            out.append({
                "intent": intent,
                "confidence": round(score / len(top.values), 4),
                "top_similarity": round(top1, 4),
                "votes": {k: round(v, 4) for k, v in sorted(votes.items(), key=lambda kv: -kv[1])},
            })
        return out


class KeywordIntentClassifier:
    """Dependency-free fallback (and the test double for SPEECH_BACKEND=fake)."""

    name = "keywords"
    RULES: list[tuple[str, str]] = [
        ("report_fraud", r"\b(fraud|scam|stole|stolen|hacked|didn'?t make|don'?t recogni[sz]e|unauthori[sz]ed|skimmed|phishing)\b"),
        ("complex_request", r"\b(passed away|died|power of attorney|executor|estate|complaint|hard of hearing|guardian|court order)\b"),
        ("language_switch", r"\b(spanish|espa[nñ]ol|urdu|hindi|punjabi|arabic|no hablo|another language|mein baat)\b"),
        ("opt_out", r"\b(stop calling|remove (me|my number)|do not call|don't call|take me off)\b"),
        ("request_human", r"\b(representative|operator|agent|real person|a person|human|someone|somebody|supervisor|teller)\b"),
        ("ask_if_bot", r"\b(robot|a bot|computer|automated|machine|recording|artificial|are you (real|human))\b"),
        ("repeat", r"^(what|huh|pardon|sorry what|come again)\??$|\b(repeat|say (that|it) again|didn'?t catch|missed that)\b"),
        ("callback", r"\b(call me (back|later|tomorrow)|busy right now|not a good time|i'?m driving|can'?t talk)\b"),
        ("wait", r"\b(hold on|hang on|one (second|sec|moment)|just a (second|sec|moment)|give me a (minute|second))\b"),
        ("frustrated", r"\b(ridiculous|already told you|frustrat|waste of (my )?time|fed up|useless|seriously)\b"),
        ("unsure", r"\b(don'?t know|not sure|don'?t remember|can'?t remember|forgot|no idea)\b"),
        ("deny", r"^(no|nope|nah|negative|nahi|nahin|ji nahi)\b|\b(not me|isn'?t me|not the (primary|main))\b"),
        ("affirm", r"^(yes|yeah|yep|yup|correct|speaking|that'?s (me|right|correct)|right|sure|absolutely|definitely|i am|haan|ji haan|jee|ji|bilkul|s[ií]|claro)\b"),
        ("account_request", r"\b(balance|payment|statement|debit card|new card|address|routing number|loan|mortgage|credit limit)\b"),
        ("distress", r"\b(worried|scared|terrified|anxious|panicking|stressed|overwhelmed|upset)\b"),
    ]

    def classify(self, texts: list[str]) -> list[dict]:
        out = []
        for t in texts:
            low = re.sub(r"[^\w\s'?]", "", t.lower()).strip()
            intent = next((name for name, rx in self.RULES if re.search(rx, low)), "answer")
            out.append({"intent": intent, "confidence": 1.0 if intent != "answer" else 0.0, "top_similarity": None, "votes": {}})
        return out


def build_classifier(model_dir: str, backend: str):
    """Returns a classifier or None. A configured-but-broken model is logged, not fatal."""
    path = Path(model_dir) if model_dir else None
    if path and (path / "intent_exemplars.json").is_file():
        try:
            return KnnIntentClassifier(path)
        except Exception:  # noqa: BLE001
            log.exception("intent model failed to load; falling back to keyword rules")
            return KeywordIntentClassifier()
    if backend == "fake" or model_dir == "keywords":
        return KeywordIntentClassifier()
    if model_dir:
        log.warning("SPEECH_INTENT_MODEL=%s has no intent_exemplars.json; /v1/intents disabled", model_dir)
    return None
