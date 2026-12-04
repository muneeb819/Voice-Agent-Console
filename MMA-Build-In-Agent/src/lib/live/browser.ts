"use client";
/* Browser side of live mode: microphone -> 20 ms frames -> TurnTaker -> events, plus
 * capture of the caller's utterance (with 400 ms pre-roll so the first syllable is not lost)
 * encoded as 16 kHz mono WAV for the speech service.
 */
import { TurnTaker, type Kind, type TurnEvent } from "@/lib/live/turn-taking";
import { NeuralVad } from "@/lib/live/vad";

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("patchbay-tap", Tap);
`;

export interface LiveHandlers {
  onEvent: (e: TurnEvent) => void;
  onUtterance: (wav: Blob, info: { continued: boolean; speechMs: number }) => void;
  onLevel?: (rms: number) => void;
}

export class LiveMic {
  readonly engine = new TurnTaker();
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private pending = new Float32Array(0);
  private frameLen = 320;
  private sampleRate = 16000;
  private preroll: Float32Array[] = [];
  private utterance: Float32Array[] = [];
  private collecting = false;
  private t0 = 0;
  private vad: NeuralVad | null = null;

  constructor(private h: LiveHandlers) {}

  /** "neural" once the in-browser VAD is running, "energy" until then (or if it can't load). */
  get detector(): "neural" | "energy" {
    return this.vad ? "neural" : "energy";
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.ctx = new AudioContext();
    this.sampleRate = this.ctx.sampleRate;
    this.frameLen = Math.round(this.sampleRate * (this.engine.cfg.frameMs / 1000));
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await this.ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "patchbay-tap");
    this.node.port.onmessage = (ev: MessageEvent<Float32Array>) => this.push(ev.data);
    src.connect(this.node);
    this.t0 = performance.now();
    // load the neural VAD in the background; energy detection works meanwhile
    void NeuralVad.load().then((v) => {
      this.vad = v;
    });
  }

  stop(): void {
    this.engine.stop();
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
    this.ctx = null;
    this.collecting = false;
  }

  listen(kind: Kind): void {
    this.utterance = [];
    this.collecting = false;
    this.engine.listen(kind, this.now());
  }

  continueTurn(): void {
    this.collecting = true; // keep what we have, append the rest
    this.engine.continueTurn(this.now());
  }

  setAgentSpeaking(on: boolean): void {
    this.engine.setAgentSpeaking(on, this.now());
  }

  backchannelPlaying(ms: number): void {
    this.engine.backchannelPlaying(ms, this.now());
  }

  private now(): number {
    return performance.now() - this.t0;
  }

  private push(chunk: Float32Array): void {
    const merged = new Float32Array(this.pending.length + chunk.length);
    merged.set(this.pending);
    merged.set(chunk, this.pending.length);
    let off = 0;
    while (merged.length - off >= this.frameLen) {
      this.frame(merged.subarray(off, off + this.frameLen).slice());
      off += this.frameLen;
    }
    this.pending = merged.slice(off);
  }

  private frame(f: Float32Array): void {
    let s = 0;
    for (let i = 0; i < f.length; i++) s += f[i] * f[i];
    const rms = Math.sqrt(s / f.length);
    this.h.onLevel?.(rms);

    if (this.collecting) this.utterance.push(f);
    else {
      this.preroll.push(f);
      if (this.preroll.length > 20) this.preroll.shift(); // 400 ms
    }
    this.vad?.push(f, this.sampleRate);
    for (const e of this.engine.feed(rms, this.now(), this.vad?.prob)) {
      if (e.type === "speech-start" && !this.collecting) {
        this.utterance = [...this.preroll];
        this.collecting = true;
      }
      if (e.type === "end-of-turn") {
        this.collecting = false;
        const wav = encodeWav(this.utterance, this.sampleRate);
        this.h.onUtterance(wav, { continued: e.continued, speechMs: e.speechMs });
      }
      if (e.type === "no-speech") this.collecting = false;
      this.h.onEvent(e);
    }
  }
}

/** Float32 frames at `rate` -> 16 kHz mono 16-bit WAV. */
export function encodeWav(frames: Float32Array[], rate: number): Blob {
  const total = frames.reduce((n, f) => n + f.length, 0);
  const pcm = new Float32Array(total);
  let o = 0;
  for (const f of frames) {
    pcm.set(f, o);
    o += f.length;
  }
  const target = 16000;
  const ratio = rate / target;
  const n = Math.floor(pcm.length / ratio);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    // average over the source window (cheap low-pass) to avoid aliasing
    const a = Math.floor(i * ratio);
    const b = Math.min(pcm.length, Math.floor((i + 1) * ratio));
    let acc = 0;
    for (let j = a; j < b; j++) acc += pcm[j];
    const v = b > a ? acc / (b - a) : pcm[a] ?? 0;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  }
  const buf = new ArrayBuffer(44 + out.length * 2);
  const dv = new DataView(buf);
  const w = (p: number, s: string) => [...s].forEach((c, i) => dv.setUint8(p + i, c.charCodeAt(0)));
  w(0, "RIFF");
  dv.setUint32(4, 36 + out.length * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, target, true);
  dv.setUint32(28, target * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, "data");
  dv.setUint32(40, out.length * 2, true);
  new Int16Array(buf, 44).set(out);
  return new Blob([buf], { type: "audio/wav" });
}
