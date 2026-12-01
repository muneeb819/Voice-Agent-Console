# Running the speech service on CPU (no GPU)

The service runs fine on a plain CPU server. Kokoro TTS and Faster-Whisper STT both run on CPU;
a GPU only makes them faster. Chatterbox voice cloning also runs on CPU, but it is slow, so keep it
as an offline job (`/v1/clone/...` jobs), not something done live on a call.

## Start it

```bash
cp .env.example .env              # set SPEECH_ADMIN_KEYS etc.
docker compose -f docker-compose.yml -f docker-compose.cpu.yml up -d --build
python scripts/speechctl.py create my-app --scopes stt,tts      # make an API key
```

`docker-compose.cpu.yml` installs the CPU build of torch and sets:

| Setting | CPU value | Why |
|---|---|---|
| `SPEECH_STT_DEVICE` / `SPEECH_TTS_DEVICE` | `cpu` | no CUDA |
| `SPEECH_STT_COMPUTE_TYPE` | `int8` | 3–4× faster than float32 on CPU, same accuracy on these tests |
| `SPEECH_STT_MODEL` | `small` (default) | best speed/accuracy on CPU; see table |
| `SPEECH_STT_CPU_THREADS` | number of cores | |
| `SPEECH_STT_BATCH_SIZE` | `0` | batching only helps on GPU |

Without Docker: Python **3.12** (Kokoro does not support 3.13 yet), then
`pip install --index-url https://download.pytorch.org/whl/cpu torch==2.7.1 && pip install -r requirements.txt`.
`espeak-ng` must be installed (the Docker image does this).

## Measured on a 2 vCPU / 8 GB cloud box (real engines, real audio)

**Text to speech (Kokoro, voice af_heart, streaming)**

| Line | First audio | Full line | Audio length |
|---|---|---|---|
| Greeting (34 words) | 1.7 s | 6.7 s | 13.8 s |
| OTP question (27 words) | 0.8 s | 4.1 s | 8.8 s |

Generates about 2.5× faster than real time for English (RTF ≈ 0.4), about 1.6× for Spanish and Hindi.
The first audio arrives after the first sentence, so the caller hears speech well before the line is done.
Fixed lines (greeting, standard questions) are cached by the agent, so they cost 0 s after the first call.

**Speech to text (Faster-Whisper, int8, 8 kHz phone audio, short caller answers)**

| Model | Time per answer | Correct (7 test clips) | Notes |
|---|---|---|---|
| `base.en` | 0.5 s | 7/7 | fastest; English only |
| `small` | 1.9 s | 7/7 | **default**; handles Hindi/Urdu code-mixing ("Haan ji") and Spanish |
| `small.en` | 1.8 s | 7/7 | English only |
| `distil-small.en` | 1.8 s | 6/7 | missed digits |
| `large-v3-turbo` | 7.7 s | 7/7 | too slow on 2 cores; use with 8+ cores or a GPU |

Intent classification (caller-intent model): about 30 ms.

**Full agent turns over real audio** (caller audio → STT → intent → verification → reply TTS):
3.3–6.9 s per turn on 2 vCPU with `small`. Most of that is STT (≈2 s) plus synthesizing the whole reply.

## Sizing advice

- **2 vCPU**: fine for testing and 1 call at a time. Use `base.en` if callers speak English only.
- **4–8 vCPU**: a few calls at once with `small`. Set `SPEECH_STT_CPU_THREADS` to the core count.
- **Many simultaneous calls or `large-v3-turbo`**: add a GPU; the same image works (`docker-compose.yml` alone).
- Stream the reply (`/v1/stream/tts` or `/v1/realtime`) on live calls so the caller hears the first sentence
  in about 1 s instead of waiting for the full line.

## Voice cloning on CPU (Chatterbox Multilingual, measured on the same 2 vCPU / 8 GB box)

| | |
|---|---|
| Memory | about 5 GB for the clone worker alone. With Whisper + Kokoro + the app on the same machine, plan **16 GB** (8 GB ran out of memory). |
| Generation speed | 40–55 s for one 4–7 s sentence (8–12× slower than real time). |
| After pre-rendering | 0.1 s to first audio for any pre-rendered sentence. |
| Quality | Speaker similarity 0.90–0.92 (English, Spanish, Hindi). English and Spanish transcribe correctly. |

So on CPU:
1. Pre-render every fixed line of the playbook (`POST /v1/voices/{id}/prerender`, or the agent's `POST /api/playbooks/:id/prerender`). A 100-sentence playbook takes about an hour on 2 cores and minutes on a GPU.
2. Keep names, amounts and dates in short sentences of their own. Only those are generated live.
3. For fully live cloned speech, use a GPU (about real time or faster) or many more cores.
