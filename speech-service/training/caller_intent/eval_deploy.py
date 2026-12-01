"""Deployment-style evaluation: k-NN vote over exemplars with a confidence floor (what the speech service runs)."""
import json, sys
from collections import Counter, defaultdict
from sentence_transformers import SentenceTransformer

def classify(model, ex_emb, ex_int, texts, k=5, floor=0.45):
    q = model.encode(texts, normalize_embeddings=True, convert_to_tensor=True)
    sims = q @ ex_emb.T
    out = []
    for row in sims:
        top = row.topk(k)
        votes = defaultdict(float)
        for s, i in zip(top.values.tolist(), top.indices.tolist()):
            votes[ex_int[i]] += s
        intent, score = max(votes.items(), key=lambda kv: kv[1])
        conf = score / k
        out.append((intent if top.values[0].item() >= floor else "answer", round(conf, 3), round(top.values[0].item(), 3)))
    return out

for path in sys.argv[1:]:
    model = SentenceTransformer(path)
    ex = json.load(open("models/caller-intent-minilm/final/intent_exemplars.json"))
    ex_emb = model.encode([e["text"] for e in ex["exemplars"]], normalize_embeddings=True, convert_to_tensor=True)
    ex_int = [e["intent"] for e in ex["exemplars"]]
    test = [json.loads(l) for l in open("data/test.jsonl")]
    preds = classify(model, ex_emb, ex_int, [t["text"] for t in test])
    ok = sum(p[0] == t["intent"] for p, t in zip(preds, test))
    per = Counter(t["intent"] for t in test); hit = Counter(t["intent"] for p, t in zip(preds, test) if p[0] == t["intent"])
    print(f"\n== {path}: kNN-5 accuracy {ok}/{len(test)} = {ok/len(test):.3f}")
    print("   per intent:", {k: f"{hit[k]}/{v}" for k, v in per.items()})
    for p, t in zip(preds, test):
        if p[0] != t["intent"]:
            print(f"   MISS  {t['text']!r:52} want={t['intent']:<14} got={p[0]:<14} top1={p[2]}")
