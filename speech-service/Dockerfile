# syntax=docker/dockerfile:1
# On AWS, pass --build-arg PYTHON_IMAGE=public.ecr.aws/docker/library/python:3.11-slim (no Docker Hub rate limits).
ARG PYTHON_IMAGE=python:3.11-slim
FROM ${PYTHON_IMAGE} AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/models
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg libsndfile1 espeak-ng curl ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 10001 speech
WORKDIR /srv

# ---- Main STT + TTS API target ----
FROM base AS api
# torch >= 2.6 is required by sentence-transformers/transformers 5 (caller-intent model).
# GPU (default): CUDA 12.6 wheels.  CPU-only host:  --build-arg TORCH_INDEX=https://download.pytorch.org/whl/cpu
ARG TORCH_INDEX=https://download.pytorch.org/whl/cu126
ARG TORCH_VERSION=2.7.1
COPY requirements.txt .
RUN pip install --no-cache-dir --index-url ${TORCH_INDEX} torch==${TORCH_VERSION} \
    && pip install --no-cache-dir -r requirements.txt
COPY app ./app
COPY speech_client ./speech_client
COPY speech_mcp ./speech_mcp
# Fine-tuned caller-intent model (training/caller_intent). CPU inference, ~90 MB.
COPY models/caller-intent /srv/models/caller-intent
COPY deploy/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh && mkdir -p /data /models && chown -R speech:speech /data /models /srv
USER speech
EXPOSE 8000
HEALTHCHECK --interval=20s --timeout=5s --start-period=120s --retries=3 \
  CMD curl -fsS http://localhost:8000/healthz || exit 1
ENTRYPOINT ["/entrypoint.sh"]
CMD ["uvicorn", "--factory", "app.main:app_factory", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--ws-max-size", "1048576", "--limit-concurrency", "100"]

# ---- Isolated Chatterbox voice-cloning worker target (Turbo English, or Multilingual) ----
# GPU by default; for CPU build with --build-arg CLONE_TORCH_INDEX=https://download.pytorch.org/whl/cpu
# (docker-compose.cpu.yml does this). torch 2.6 is what chatterbox-tts pins; setuptools<81 keeps
# pkg_resources, which the Perth watermarker still imports.
FROM base AS clone
ARG CHATTERBOX_SPEC="chatterbox-tts"
ARG CLONE_TORCH_INDEX=https://download.pytorch.org/whl/cu124
RUN pip install --no-cache-dir --index-url ${CLONE_TORCH_INDEX} torch==2.6.0 torchaudio==2.6.0 \
    && pip install --no-cache-dir "setuptools<81" wheel cython numpy \
    && pip install --no-cache-dir --no-build-isolation fastapi==0.162.0 starlette==1.10.0 "uvicorn[standard]==0.34.0" soundfile "${CHATTERBOX_SPEC}"
COPY clone_service ./clone_service
RUN mkdir -p /data /models && chown -R speech:speech /data /models /srv
USER speech
EXPOSE 8100
HEALTHCHECK --interval=20s --timeout=5s --start-period=120s --retries=3 \
  CMD curl -fsS http://localhost:8100/healthz || exit 1
CMD ["uvicorn", "clone_service.app:app", "--host", "0.0.0.0", "--port", "8100", "--workers", "1", "--ws-max-size", "1048576", "--limit-concurrency", "100"]
