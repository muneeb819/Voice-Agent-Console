#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "sentence-transformers[train]>=5.0",
#     "datasets>=2.19.0",
#     "accelerate>=0.26.0",
# ]
# ///
"""Caller-intent embedding model for the PATCHBAY voice verification agent.

Adapted from the train-sentence-transformers production template
(scripts/train_sentence_transformer_example.py).

Task: classify one transcribed caller utterance into an intent (affirm, deny, request_human,
ask_if_bot, opt_out, repeat, unsure, frustrated, callback, wait, answer). At inference the
speech service embeds the utterance and takes the nearest labelled exemplars (kNN), so the
model is a [SentenceTransformer] bi-encoder trained so that same-intent utterances cluster.

- Base: sentence-transformers/all-MiniLM-L6-v2 (continue from a retriever; small enough for CPU)
- Data: (text, label) single column + integer class -> BatchAllTripletLoss (cosine distance)
        with BatchSamplers.GROUP_BY_LABEL (losses_sentence_transformer.md, dataset_formats.md)
- Evaluator: InformationRetrievalEvaluator with queries = hand-written held-out test utterances,
        corpus = training exemplars, relevant = exemplars of the same intent.
        accuracy@1 == 1-nearest-neighbour intent accuracy.
- The test set is used for reporting only (load_best_model_at_end=False), so the reported
  score is not inflated by checkpoint selection on it.

    python build_dataset.py
    SMOKE_TEST=1 python train_caller_intent.py      # max_steps=1, no push
    python train_caller_intent.py                    # full run
    PUSH_TO_HUB=1 python train_caller_intent.py      # also push (private) to your HF account
"""

from __future__ import annotations

import argparse
import json
import logging
import os
from contextlib import nullcontext

import torch
from datasets import load_dataset

from sentence_transformers import (
    SentenceTransformer,
    SentenceTransformerModelCardData,
    SentenceTransformerTrainer,
    SentenceTransformerTrainingArguments,
)
from sentence_transformers.base.sampler import BatchSamplers
from sentence_transformers.sentence_transformer.evaluation import InformationRetrievalEvaluator
from sentence_transformers.sentence_transformer.losses import (
    BatchAllTripletLoss,
    BatchHardTripletLossDistanceFunction,
)


def autocast_ctx():
    """bf16/fp16 autocast for evaluator calls outside the trainer (which has its own autocast)."""
    if not torch.cuda.is_available():
        return nullcontext()
    dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    return torch.autocast("cuda", dtype=dtype)


MODEL_NAME = "sentence-transformers/all-MiniLM-L6-v2"
TRAIN_FILE = "data/train.jsonl"
TEST_FILE = "data/test.jsonl"
OUTPUT_DIR = "models/caller-intent-minilm"
RUN_NAME = "patchbay-caller-intent-minilm"
SMOKE_TEST = os.environ.get("SMOKE_TEST") == "1"
PUSH_TO_HUB = os.environ.get("PUSH_TO_HUB") == "1"


def setup_logging():
    """Configure logging + TF32. Tees to logs/{RUN_NAME}.log and silences HTTP spam."""
    os.makedirs("logs", exist_ok=True)
    logging.basicConfig(
        format="%(asctime)s - %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
        level=logging.INFO,
        handlers=[logging.StreamHandler(), logging.FileHandler(f"logs/{RUN_NAME}.log")],
        force=True,
    )
    for noisy in ("httpx", "httpcore", "huggingface_hub", "urllib3", "filelock", "fsspec"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    if torch.cuda.is_available():
        torch.set_float32_matmul_precision("high")  # TF32 on Ampere+, no quality loss


def build_evaluator(train_rows, test_rows) -> InformationRetrievalEvaluator:
    corpus = {f"t{i}": r["text"] for i, r in enumerate(train_rows)}
    by_label: dict[int, set[str]] = {}
    for i, r in enumerate(train_rows):
        by_label.setdefault(r["label"], set()).add(f"t{i}")
    queries = {f"q{i}": r["text"] for i, r in enumerate(test_rows)}
    relevant = {f"q{i}": by_label[r["label"]] for i, r in enumerate(test_rows)}
    return InformationRetrievalEvaluator(
        queries=queries,
        corpus=corpus,
        relevant_docs=relevant,
        name="intent-knn",
        accuracy_at_k=[1, 3],
        precision_recall_at_k=[1, 10],
        mrr_at_k=[10],
        ndcg_at_k=[10],
        map_at_k=[100],
        main_score_function="cosine",
        show_progress_bar=False,
        batch_size=128,
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--eval-only", type=str, default=None, help="Skip training; evaluate this saved model.")
    cli, _ = parser.parse_known_args()

    setup_logging()

    train_dataset = load_dataset("json", data_files=TRAIN_FILE, split="train")
    test_dataset = load_dataset("json", data_files=TEST_FILE, split="train")
    if SMOKE_TEST:
        train_dataset = train_dataset.select(range(64))
        logging.info("SMOKE_TEST=1: trimmed dataset; will run max_steps=1 and skip Hub push")
    train_rows = list(train_dataset)
    test_rows = list(test_dataset)
    intents = json.load(open("data/intents.json"))
    logging.info(f"  train: {len(train_dataset):,} examples, test: {len(test_dataset):,}, intents: {len(intents)}")

    evaluator = build_evaluator(train_rows, test_rows)

    if cli.eval_only:
        model = SentenceTransformer(cli.eval_only)
        with autocast_ctx():
            logging.info(evaluator(model))
        return

    logging.info(f"Loading base model: {MODEL_NAME}")
    model = SentenceTransformer(
        MODEL_NAME,
        model_card_data=SentenceTransformerModelCardData(
            language="en",
            license="apache-2.0",
            model_name="MiniLM-L6 caller-intent embeddings for phone verification agents",
        ),
    )

    # ST treats every non-label column as an input: keep only (text, label), text first.
    train_dataset = train_dataset.select_columns(["text", "label"])
    eval_dataset = test_dataset.select_columns(["text", "label"])

    loss = BatchAllTripletLoss(
        model,
        distance_metric=BatchHardTripletLossDistanceFunction.cosine_distance,
        margin=0.3,  # embeddings are L2-normalised: cosine distance lives in [0, 2]
    )

    logging.info("Baseline evaluation (before training):")
    with autocast_ctx():
        # Must run before deriving metric_key: evaluator(model) mutates primary_metric to add the name_ prefix.
        baseline_metrics = evaluator(model)
    primary = evaluator.primary_metric
    acc_key = next(k for k in baseline_metrics if k.endswith("cosine_accuracy@1"))
    baseline_eval = baseline_metrics[acc_key]
    logging.info(f"  baseline 1-NN intent accuracy ({acc_key}) = {baseline_eval:.4f}  (primary: {primary})")

    use_bf16 = torch.cuda.is_available() and torch.cuda.is_bf16_supported()
    args = SentenceTransformerTrainingArguments(
        output_dir=OUTPUT_DIR,
        num_train_epochs=5,
        max_steps=1 if SMOKE_TEST else -1,
        per_device_train_batch_size=64,
        per_device_eval_batch_size=64,
        learning_rate=2e-5,
        weight_decay=0.01,
        warmup_steps=0.1,
        lr_scheduler_type="linear",
        bf16=use_bf16,
        batch_sampler=BatchSamplers.GROUP_BY_LABEL,  # batch-triplet losses need several rows per label per batch
        eval_strategy="steps",
        eval_steps=0.25,
        save_strategy="steps",
        save_steps=0.25,
        save_total_limit=1,
        logging_steps=0.05,
        logging_first_step=True,
        load_best_model_at_end=False,  # test set is report-only; never select checkpoints on it
        report_to="none",  # trackio needs an HF token, which this environment does not have
        run_name=RUN_NAME,
        seed=12,
    )

    trainer = SentenceTransformerTrainer(
        model=model,
        args=args,
        train_dataset=train_dataset,
        eval_dataset=eval_dataset,
        loss=loss,
        evaluator=evaluator,
    )
    trainer.train()

    logging.info("Post-training evaluation:")
    with autocast_ctx():
        score = evaluator(model)[acc_key]
    delta = score - baseline_eval
    verdict = "WIN" if delta >= 0.005 else "MARGINAL" if delta >= 0 else "REGRESSION"
    logging.info(f"VERDICT: {verdict} | score={score:.4f} | baseline={baseline_eval:.4f} | delta={delta:+.4f}")

    final_dir = f"{OUTPUT_DIR}/final"
    model.save_pretrained(final_dir)
    # Ship the labelled exemplars with the model: the speech service classifies by kNN over them.
    with open(f"{final_dir}/intent_exemplars.json", "w") as f:
        json.dump({"intents": intents, "exemplars": [{"text": r["text"], "intent": r["intent"]} for r in train_rows]}, f)
    logging.info(f"Saved final model to {final_dir}")

    if SMOKE_TEST:
        logging.info("SMOKE_TEST=1: skipping Hub push")
        return
    if not PUSH_TO_HUB:
        logging.info("Hub push skipped (set PUSH_TO_HUB=1 to push privately to your account)")
        return
    try:
        commit_url = model.push_to_hub(RUN_NAME, private=True)
        logging.info(f"Pushed model to {commit_url.rsplit('/commit/', 1)[0]}")
    except Exception:
        import traceback

        logging.error(f"Hub push failed:\n{traceback.format_exc()}")


if __name__ == "__main__":
    main()
