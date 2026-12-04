---
language:
- en
license: apache-2.0
tags:
- sentence-transformers
- sentence-similarity
- feature-extraction
- dense
- generated_from_trainer
- dataset_size:1790
- loss:BatchAllTripletLoss
base_model: sentence-transformers/all-MiniLM-L6-v2
widget:
- source_sentence: beats me
  sentences:
  - hold please
  - Yes indeed.
  - Jordan Ellis
- source_sentence: I sure am
  sentences:
  - yeah it's mine
  - ji main hi hoon
  - that isn't me
- source_sentence: hang tight
  sentences:
  - Mm-hm, correct.
  - that'd be right
  - ¿Habla español?
- source_sentence: It's 8841.
  sentences:
  - six six one zero
  - I'm in a meeting
  - August 30th, 1982
- source_sentence: Ugh, again?
  sentences:
  - you cut out there
  - zero four two six
  - that is indeed me
pipeline_tag: sentence-similarity
library_name: sentence-transformers
metrics:
- cosine_accuracy@1
- cosine_accuracy@3
- cosine_precision@1
- cosine_precision@10
- cosine_recall@1
- cosine_recall@10
- cosine_ndcg@10
- cosine_mrr@10
- cosine_map@100
model-index:
- name: MiniLM-L6 caller-intent embeddings for phone verification agents
  results:
  - task:
      type: information-retrieval
      name: Information Retrieval
    dataset:
      name: intent knn
      type: intent-knn
    metrics:
    - type: cosine_accuracy@1
      value: 0.9325842696629213
      name: Cosine Accuracy@1
    - type: cosine_accuracy@3
      value: 0.9325842696629213
      name: Cosine Accuracy@3
    - type: cosine_precision@1
      value: 0.9325842696629213
      name: Cosine Precision@1
    - type: cosine_precision@10
      value: 0.8932584269662921
      name: Cosine Precision@10
    - type: cosine_recall@1
      value: 0.008281044797898731
      name: Cosine Recall@1
    - type: cosine_recall@10
      value: 0.07923537137020284
      name: Cosine Recall@10
    - type: cosine_ndcg@10
      value: 0.9033040076362295
      name: Cosine Ndcg@10
    - type: cosine_mrr@10
      value: 0.9325842696629213
      name: Cosine Mrr@10
    - type: cosine_map@100
      value: 0.6917028411118517
      name: Cosine Map@100
---

# MiniLM-L6 caller-intent embeddings for phone verification agents

This is a [sentence-transformers](https://www.SBERT.net) model finetuned from [sentence-transformers/all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) on the json dataset. It maps inputs to a 384-dimensional dense vector space and can be used for semantic textual similarity, semantic search, paraphrase mining, classification, clustering, and more.

## Model Details

### Model Description
- **Model Type:** Sentence Transformer
- **Base model:** [sentence-transformers/all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) <!-- at revision 1110a243fdf4706b3f48f1d95db1a4f5529b4d41 -->
- **Maximum Sequence Length:** 256 tokens
- **Output Dimensionality:** 384 dimensions
- **Similarity Function:** Cosine Similarity
- **Supported Modality:** Text
- **Training Dataset:**
    - json
- **Language:** en
- **License:** apache-2.0

### Model Sources

- **Documentation:** [Sentence Transformers Documentation](https://sbert.net)
- **Repository:** [Sentence Transformers on GitHub](https://github.com/huggingface/sentence-transformers)
- **Hugging Face:** [Sentence Transformers on Hugging Face](https://huggingface.co/models?library=sentence-transformers)

### Full Model Architecture

```
SentenceTransformer(
  (0): Transformer({'transformer_task': 'feature-extraction', 'modality_config': {'text': {'method': 'forward', 'method_output_name': 'last_hidden_state'}}, 'module_output_name': 'token_embeddings', 'architecture': 'BertModel'})
  (1): Pooling({'embedding_dimension': 384, 'pooling_mode': 'mean', 'include_prompt': True})
  (2): Normalize({'module_input_name': 'sentence_embedding', 'module_output_name': 'sentence_embedding'})
)
```

## Usage

### Direct Usage (Sentence Transformers)

First install the Sentence Transformers library:

```bash
pip install -U sentence-transformers
```
Then you can load this model and run inference.
```python
from sentence_transformers import SentenceTransformer

# Download from the 🤗 Hub
model = SentenceTransformer("sentence_transformers_model_id")
# Run inference
queries = [
    'Ugh, again?',
]
documents = [
    'that is indeed me',
    'you cut out there',
    'zero four two six',
]
query_embeddings = model.encode_query(queries)
document_embeddings = model.encode_document(documents)
print(query_embeddings.shape, document_embeddings.shape)
# [1, 384] [3, 384]

# Get the similarity scores for the embeddings
similarities = model.similarity(query_embeddings, document_embeddings)
print(similarities)
# tensor([[ 0.3940,  0.4153, -0.0941]])
```

<!--
### Downstream Usage (Sentence Transformers)

You can finetune this model on your own dataset.

<details><summary>Click to expand</summary>

</details>
-->

<!--
### Out-of-Scope Use

*List how the model may foreseeably be misused and address what users ought not to do with the model.*
-->

## Evaluation

### Metrics

#### Information Retrieval

* Dataset: `intent-knn`
* Evaluated with [<code>InformationRetrievalEvaluator</code>](https://sbert.net/docs/package_reference/sentence_transformer/evaluation.html#sentence_transformers.sentence_transformer.evaluation.InformationRetrievalEvaluator)

| Metric              | Value      |
|:--------------------|:-----------|
| cosine_accuracy@1   | 0.9326     |
| cosine_accuracy@3   | 0.9326     |
| cosine_precision@1  | 0.9326     |
| cosine_precision@10 | 0.8933     |
| cosine_recall@1     | 0.0083     |
| cosine_recall@10    | 0.0792     |
| **cosine_ndcg@10**  | **0.9033** |
| cosine_mrr@10       | 0.9326     |
| cosine_map@100      | 0.6917     |

<!--
## Bias, Risks and Limitations

*What are the known or foreseeable issues stemming from this model? You could also flag here known failure cases or weaknesses of the model.*
-->

<!--
### Recommendations

*What are recommendations with respect to the foreseeable issues? For example, filtering explicit content.*
-->

## Training Details

### Training Dataset

#### json

* Dataset: json
* Size: 1,790 training samples
* Columns: <code>text</code> and <code>label</code>
* Approximate statistics based on the first 100 samples:
  |          | text                                                                             | label                                                                                                                                                                                                                                                                                                            |
  |:---------|:---------------------------------------------------------------------------------|:-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
  | type     | string                                                                           | int                                                                                                                                                                                                                                                                                                              |
  | modality | text                                                                             |                                                                                                                                                                                                                                                                                                                  |
  | details  | <ul><li>min: 4 tokens</li><li>mean: 9.15 tokens</li><li>max: 17 tokens</li></ul> | <ul><li>0: ~5.77%</li><li>1: ~5.77%</li><li>2: ~3.85%</li><li>3: ~5.77%</li><li>4: ~6.73%</li><li>5: ~8.65%</li><li>6: ~4.81%</li><li>7: ~8.65%</li><li>8: ~10.58%</li><li>9: ~5.77%</li><li>10: ~4.81%</li><li>11: ~6.73%</li><li>12: ~4.81%</li><li>13: ~4.81%</li><li>14: ~5.77%</li><li>15: ~6.73%</li></ul> |
* Samples:
  | text                                        | label           |
  |:--------------------------------------------|:----------------|
  | <code>punjabi mein baat ho sakti hai</code> | <code>14</code> |
  | <code>okay it's four four one seven</code>  | <code>10</code> |
  | <code>this is ridiculous</code>             | <code>7</code>  |
* Loss: [<code>BatchAllTripletLoss</code>](https://sbert.net/docs/package_reference/sentence_transformer/losses.html#batchalltripletloss) with these parameters:
  ```json
  {
      "distance_metric": "cosine_distance",
      "margin": 0.3
  }
  ```

### Evaluation Dataset

#### json

* Dataset: json
* Size: 89 evaluation samples
* Columns: <code>text</code> and <code>label</code>
* Approximate statistics based on the first 89 samples:
  |          | text                                                                             | label                                                                                                                                                                                                                                                                                                             |
  |:---------|:---------------------------------------------------------------------------------|:------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
  | type     | string                                                                           | int                                                                                                                                                                                                                                                                                                               |
  | modality | text                                                                             |                                                                                                                                                                                                                                                                                                                   |
  | details  | <ul><li>min: 4 tokens</li><li>mean: 8.62 tokens</li><li>max: 14 tokens</li></ul> | <ul><li>0: ~11.24%</li><li>1: ~7.87%</li><li>2: ~6.74%</li><li>3: ~5.62%</li><li>4: ~4.49%</li><li>5: ~6.74%</li><li>6: ~6.74%</li><li>7: ~6.74%</li><li>8: ~5.62%</li><li>9: ~5.62%</li><li>10: ~10.11%</li><li>11: ~4.49%</li><li>12: ~4.49%</li><li>13: ~4.49%</li><li>14: ~4.49%</li><li>15: ~4.49%</li></ul> |
* Samples:
  | text                                         | label          |
  |:---------------------------------------------|:---------------|
  | <code>ji main hi hoon</code>                 | <code>0</code> |
  | <code>Sí, soy la titular.</code>             | <code>0</code> |
  | <code>Yes, I'm the one who opened it.</code> | <code>0</code> |
* Loss: [<code>BatchAllTripletLoss</code>](https://sbert.net/docs/package_reference/sentence_transformer/losses.html#batchalltripletloss) with these parameters:
  ```json
  {
      "distance_metric": "cosine_distance",
      "margin": 0.3
  }
  ```

### Training Hyperparameters
#### Non-Default Hyperparameters

- `per_device_train_batch_size`: 64
- `num_train_epochs`: 5
- `learning_rate`: 2e-05
- `warmup_steps`: 0.1
- `weight_decay`: 0.01
- `per_device_eval_batch_size`: 64
- `seed`: 12
- `batch_sampler`: group_by_label

#### All Hyperparameters
<details><summary>Click to expand</summary>

- `per_device_train_batch_size`: 64
- `num_train_epochs`: 5
- `max_steps`: -1
- `learning_rate`: 2e-05
- `lr_scheduler_type`: linear
- `lr_scheduler_kwargs`: None
- `warmup_steps`: 0.1
- `optim`: adamw_torch_fused
- `optim_args`: None
- `weight_decay`: 0.01
- `adam_beta1`: 0.9
- `adam_beta2`: 0.999
- `adam_epsilon`: 1e-08
- `optim_target_modules`: None
- `gradient_accumulation_steps`: 1
- `average_tokens_across_devices`: True
- `max_grad_norm`: 1.0
- `label_smoothing_factor`: 0.0
- `bf16`: False
- `fp16`: False
- `bf16_full_eval`: False
- `fp16_full_eval`: False
- `tf32`: None
- `activation_checkpointing`: False
- `activation_checkpointing_kwargs`: None
- `gradient_checkpointing`: False
- `gradient_checkpointing_kwargs`: None
- `torch_compile`: False
- `torch_compile_backend`: None
- `torch_compile_mode`: None
- `use_liger_kernel`: False
- `liger_kernel_config`: None
- `use_cache`: False
- `neftune_noise_alpha`: None
- `torch_empty_cache_steps`: None
- `auto_find_batch_size`: False
- `log_on_each_node`: True
- `logging_nan_inf_filter`: True
- `include_num_input_tokens_seen`: no
- `log_level`: passive
- `log_level_replica`: warning
- `disable_tqdm`: False
- `project`: huggingface
- `trackio_space_id`: None
- `trackio_bucket_id`: None
- `trackio_static_space_id`: None
- `per_device_eval_batch_size`: 64
- `prediction_loss_only`: True
- `eval_on_start`: False
- `eval_do_concat_batches`: True
- `eval_use_gather_object`: False
- `eval_accumulation_steps`: None
- `include_for_metrics`: []
- `batch_eval_metrics`: False
- `save_only_model`: False
- `save_on_each_node`: False
- `enable_jit_checkpoint`: False
- `push_to_hub`: False
- `hub_private_repo`: None
- `hub_model_id`: None
- `hub_strategy`: every_save
- `hub_always_push`: False
- `hub_revision`: None
- `load_best_model_at_end`: False
- `ignore_data_skip`: False
- `restore_callback_states_from_checkpoint`: False
- `full_determinism`: False
- `seed`: 12
- `data_seed`: None
- `use_cpu`: False
- `accelerator_config`: {'split_batches': False, 'dispatch_batches': None, 'even_batches': True, 'use_seedable_sampler': True, 'non_blocking': False, 'gradient_accumulation_kwargs': None}
- `parallelism_config`: None
- `dataloader_drop_last`: False
- `dataloader_num_workers`: 0
- `dataloader_pin_memory`: True
- `dataloader_persistent_workers`: False
- `dataloader_prefetch_factor`: None
- `dataloader_multiprocessing_context`: None
- `dataloader_in_order`: True
- `remove_unused_columns`: True
- `label_names`: None
- `train_sampling_strategy`: random
- `length_column_name`: length
- `ddp_find_unused_parameters`: None
- `ddp_bucket_cap_mb`: None
- `ddp_broadcast_buffers`: False
- `ddp_static_graph`: None
- `ddp_backend`: None
- `ddp_timeout`: 1800
- `fsdp`: None
- `fsdp_config`: None
- `deepspeed`: None
- `debug`: []
- `skip_memory_metrics`: True
- `do_predict`: False
- `resume_from_checkpoint`: None
- `local_rank`: -1
- `prompts`: None
- `batch_sampler`: group_by_label
- `multi_dataset_batch_sampler`: proportional
- `router_mapping`: {}
- `learning_rate_mapping`: {}
- `warmup_ratio`: None

</details>

### Training Logs
| Epoch  | Step | Training Loss | Validation Loss | intent-knn_cosine_ndcg@10 |
|:------:|:----:|:-------------:|:---------------:|:-------------------------:|
| -1     | -1   | -             | -               | 0.7913                    |
| 0.0357 | 1    | 0.2176        | -               | -                         |
| 0.25   | 7    | 0.2113        | -               | -                         |
| 0.5    | 14   | 0.2099        | -               | -                         |
| 0.75   | 21   | 0.1928        | -               | -                         |
| 1.0    | 28   | 0.1853        | -               | -                         |
| 1.25   | 35   | 0.1895        | 0.1963          | 0.8668                    |
| 1.5    | 42   | 0.1818        | -               | -                         |
| 1.75   | 49   | 0.1807        | -               | -                         |
| 2.0    | 56   | 0.1834        | -               | -                         |
| 2.25   | 63   | 0.1681        | -               | -                         |
| 2.5    | 70   | 0.1580        | 0.1922          | 0.9009                    |
| 2.75   | 77   | 0.1615        | -               | -                         |
| 3.0    | 84   | 0.1556        | -               | -                         |
| 3.25   | 91   | 0.1528        | -               | -                         |
| 3.5    | 98   | 0.1481        | -               | -                         |
| 3.75   | 105  | 0.1479        | 0.1919          | 0.9024                    |
| 4.0    | 112  | 0.1509        | -               | -                         |
| 4.25   | 119  | 0.1448        | -               | -                         |
| 4.5    | 126  | 0.1393        | -               | -                         |
| 4.75   | 133  | 0.1299        | -               | -                         |
| 5.0    | 140  | 0.1370        | 0.1940          | 0.9033                    |
| -1     | -1   | -             | -               | 0.9033                    |


### Training Time
- **Training**: 1.2 minutes
- **Evaluation**: 11.4 seconds
- **Total**: 1.4 minutes

### Framework Versions
- Python: 3.13.18
- Sentence Transformers: 6.3.0
- Transformers: 5.24.1
- PyTorch: 2.15.0+cu132
- Accelerate: 1.16.0
- Datasets: 5.2.0
- Tokenizers: 0.23.3

## Additional Resources

- [Training and Finetuning Embedding Models with Sentence Transformers](https://huggingface.co/blog/train-sentence-transformers): the end-to-end guide for training or finetuning Sentence Transformer models.
- [Introduction to Matryoshka Embedding Models](https://huggingface.co/blog/matryoshka): variable-size embeddings that can be truncated with minimal quality loss.
- [Binary and Scalar Embedding Quantization for Significantly Faster & Cheaper Retrieval](https://huggingface.co/blog/embedding-quantization): post-training compression of embedding vectors.
- [Multimodal Embedding & Reranker Models with Sentence Transformers](https://huggingface.co/blog/multimodal-sentence-transformers): use text, image, audio, and video models through the same API.
- [Training and Finetuning Multimodal Embedding & Reranker Models with Sentence Transformers](https://huggingface.co/blog/train-multimodal-sentence-transformers): train multimodal embedding models, with a Visual Document Retrieval walkthrough.

## Citation

### BibTeX

#### Sentence Transformers
```bibtex
@inproceedings{reimers-2019-sentence-bert,
    title = "Sentence-BERT: Sentence Embeddings using Siamese BERT-Networks",
    author = "Reimers, Nils and Gurevych, Iryna",
    booktitle = "Proceedings of the 2019 Conference on Empirical Methods in Natural Language Processing",
    month = "11",
    year = "2019",
    publisher = "Association for Computational Linguistics",
    url = "https://arxiv.org/abs/1908.10084",
}
```

#### BatchAllTripletLoss
```bibtex
@misc{hermans2017defense,
    title={In Defense of the Triplet Loss for Person Re-Identification},
    author={Alexander Hermans and Lucas Beyer and Bastian Leibe},
    year={2017},
    eprint={1703.07737},
    archivePrefix={arXiv},
    primaryClass={cs.CV}
}
```

<!--
## Glossary

*Clearly define terms in order to be accessible across audiences.*
-->

<!--
## Model Card Authors

*Lists the people who create the model card, providing recognition and accountability for the detailed work that goes into its construction.*
-->

<!--
## Model Card Contact

*Provides a way for people who have updates to the Model Card, suggestions, or questions, to contact the Model Card authors.*
-->