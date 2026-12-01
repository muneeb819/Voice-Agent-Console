"use client";
/* Neural voice-activity detection in the browser (own interruption detection, no cloud).
 *
 * Silero VAD (MIT, 2.2 MB ONNX) runs through transformers.js on WebAssembly. The model file is
 * served from /models/silero-vad/ and the ONNX Runtime from /ort/ (copied at build time), so
 * nothing is fetched from a CDN or the Hub at run time.
 *
 * Why: energy alone treats any loud sound as speech: a door, typing, a cough, line noise. During
 * the agent's turn that means a false barge-in that cuts the agent off. The turn-taking engine now
 * counts a frame as speech only when it is loud enough AND the VAD says it is a human voice.
 * Measured (tests/vad): speech peaks at 1.00; white noise 0.11, knocks 0.07, silence 0.04 (threshold
 * 0.5); about 8 ms of compute per second of audio.
 *
 * If the model can't load (old browser, blocked WASM), callers get null and energy-only detection
 * keeps working exactly as before.
 */

type Model = (inputs: Record<string, unknown>) => Promise<{ output: { data: Float32Array }; stateN: unknown }>;
type TensorCtor = new (type: string, data: unknown, dims: number[]) => unknown;

const WINDOW = 512; // samples at 16 kHz = 32 ms

export class NeuralVad {
  private state: unknown;
  private buf = new Float32Array(0);
  private busy = false;
  private pos = 0; // resampler phase
  /** Latest speech probability (0..1). */
  prob = 0;

  private constructor(
    private model: Model,
    private Tensor: TensorCtor,
    private sr: unknown,
  ) {
    this.state = new Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  }

  static async load(): Promise<NeuralVad | null> {
    try {
      const tf = await import("@huggingface/transformers");
      tf.env.allowRemoteModels = false;
      tf.env.allowLocalModels = true;
      tf.env.localModelPath = "/models/";
      const onnx = tf.env.backends.onnx as { wasm?: { wasmPaths?: string; numThreads?: number } };
      if (onnx.wasm) {
        onnx.wasm.wasmPaths = "/ort/";
        onnx.wasm.numThreads = 1; // no cross-origin isolation needed
      }
      const model = (await tf.AutoModel.from_pretrained("silero-vad", {
        config: { model_type: "custom" } as never,
        dtype: "fp32",
      })) as unknown as Model;
      const Tensor = tf.Tensor as unknown as TensorCtor;
      const vad = new NeuralVad(model, Tensor, new Tensor("int64", BigInt64Array.from([BigInt(16000)]), []));
      (globalThis as { __mmaVad?: NeuralVad }).__mmaVad = vad; // diagnostics (console / tests)
      return vad;
    } catch (e) {
      console.warn("Neural VAD unavailable, using energy detection only:", e);
      return null;
    }
  }

  /** Feed microphone audio at `rate` Hz. Inference runs per 32 ms window; `prob` updates async. */
  push(frame: Float32Array, rate: number): void {
    // linear-interpolation resample to 16 kHz
    const step = rate / 16000;
    const out: number[] = [];
    for (; this.pos < frame.length - 1; this.pos += step) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      out.push(frame[i] * (1 - f) + frame[i + 1] * f);
    }
    this.pos -= frame.length;
    const merged = new Float32Array(this.buf.length + out.length);
    merged.set(this.buf);
    merged.set(out, this.buf.length);
    this.buf = merged;
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.buf.length >= WINDOW) {
        const win = this.buf.slice(0, WINDOW);
        this.buf = this.buf.slice(WINDOW);
        const r = await this.model({ input: new this.Tensor("float32", win, [1, WINDOW]), sr: this.sr, state: this.state });
        this.state = r.stateN;
        this.prob = r.output.data[0];
      }
    } catch {
      this.prob = 1; // never block speech because the VAD failed
    } finally {
      this.busy = false;
    }
  }

  reset(): void {
    this.state = new this.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    this.buf = new Float32Array(0);
    this.prob = 0;
  }
}
