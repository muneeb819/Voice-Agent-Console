/* Turn-taking engine for live (hands-free) calls. Pure logic: feed it 20 ms frames of
 * microphone energy and it tells you WHEN to act. No DOM, so it is unit-testable.
 *
 *  barge-in       caller talks over the agent for ~180 ms -> stop agent audio NOW
 *  end-of-turn    caller stopped for long enough FOR THIS QUESTION -> send their answer
 *                 (yes/no is quick; dates, digits and codes get more room because people pause
 *                 between groups; a "continue" from the server extends it further)
 *  backchannel    caller has talked for a while and paused briefly -> a soft "mm-hmm"
 *  no-speech      nothing said for a long time -> re-prompt instead of dead air
 *
 * Echo safety: while the agent (or a backchannel) is playing, the bar for "that's the caller"
 * is raised, and backchannel audio itself is ignored. Use echoCancellation on the mic too.
 */

export type Kind = "confirm" | "dob" | "last4" | "otp" | "name" | "text" | string;

export interface TurnConfig {
  frameMs: number;
  minRms: number; // absolute floor for "speech"
  noiseMultiplier: number; // speech = rms > noiseFloor * this
  agentSpeakingMultiplier: number; // stricter while the agent talks (echo leakage)
  onsetMs: number; // sustained speech needed to call it speech
  echoLearnMs: number; // agent's first ms: learn its echo level, no barge-in yet
  echoMargin: number; // caller must be this much louder than the learned echo
  bargeInMs: number; // sustained speech over the agent needed to stop it
  endSilenceMs: Record<string, number>;
  defaultEndSilenceMs: number;
  continueExtraMs: number; // after the server says "unfinished"
  maxUtteranceMs: number;
  noSpeechMs: number;
  /** Neural VAD: a frame counts as speech only when its probability is at least this (when given). */
  vadThreshold: number;
  backchannel: { minTalkMs: number; minPauseMs: number; cooldownMs: number; maxPerTurn: number; enabledKinds: string[] };
}

export const DEFAULT_CONFIG: TurnConfig = {
  frameMs: 20,
  minRms: 0.012,
  noiseMultiplier: 3,
  agentSpeakingMultiplier: 2.2,
  onsetMs: 120,
  vadThreshold: 0.5,
  echoLearnMs: 250,
  echoMargin: 2.0,
  bargeInMs: 180,
  endSilenceMs: { confirm: 650, name: 900, dob: 1100, last4: 1300, otp: 1500, text: 900 },
  defaultEndSilenceMs: 850,
  continueExtraMs: 1800,
  maxUtteranceMs: 20000,
  noSpeechMs: 9000,
  backchannel: { minTalkMs: 3500, minPauseMs: 320, cooldownMs: 5000, maxPerTurn: 2, enabledKinds: ["text", "name", "confirm", "free"] },
};

export type TurnEvent =
  | { type: "barge-in"; agentSpokeMs: number }
  | { type: "speech-start" }
  | { type: "backchannel" }
  | { type: "end-of-turn"; speechMs: number; totalMs: number; continued: boolean }
  | { type: "no-speech" };

type State = "idle" | "listening" | "speaking" | "trailing";

export class TurnTaker {
  cfg: TurnConfig;
  private state: State = "idle";
  private now = 0;
  private noiseFloor = 0.004;
  private run = 0; // consecutive speech ms
  private silence = 0; // consecutive silence ms since speech
  private talkMs = 0; // speech ms this turn
  private turnStart = 0;
  private listenStart = 0;
  private kind: Kind = "confirm";
  private agentSpeaking = false;
  private agentSince = 0;
  private bcPlayingUntil = 0;
  private bcCount = 0;
  private lastBc = -1e9;
  private continued = false;
  private bargedThisTurn = false;
  private echoFloor = 0; // what our own voice sounds like in the mic while the agent talks

  constructor(cfg: Partial<TurnConfig> = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...cfg, backchannel: { ...DEFAULT_CONFIG.backchannel, ...(cfg.backchannel ?? {}) } };
  }

  /** Start listening for an answer to a question of this kind. */
  listen(kind: Kind, now = this.now) {
    this.kind = kind;
    this.state = "listening";
    this.run = this.silence = this.talkMs = 0;
    this.listenStart = this.turnStart = now;
    this.bcCount = 0;
    this.continued = false;
    this.bargedThisTurn = false;
  }

  /** Server said the answer is unfinished: keep the turn open a little longer. */
  continueTurn(now = this.now) {
    this.state = "trailing";
    this.continued = true;
    this.silence = -this.cfg.continueExtraMs; // extra patience
    this.listenStart = now;
  }

  stop() {
    this.state = "idle";
  }

  setAgentSpeaking(on: boolean, now = this.now) {
    if (on && !this.agentSpeaking) {
      this.agentSince = now;
      this.bargedThisTurn = false;
      this.run = 0;
    }
    this.agentSpeaking = on;
  }

  /** The agent is playing a backchannel clip of this length: ignore the mic meanwhile (echo). */
  backchannelPlaying(ms: number, now = this.now) {
    this.bcPlayingUntil = now + ms;
  }

  get endSilence(): number {
    return this.cfg.endSilenceMs[this.kind] ?? this.cfg.defaultEndSilenceMs;
  }

  get listening(): boolean {
    return this.state !== "idle";
  }

  /** Feed one frame; returns the events it triggers (usually none). `speechProb` comes from the
   *  neural VAD when it is loaded: then loud non-speech (doors, typing, line noise) is not speech. */
  feed(rms: number, now: number, speechProb?: number): TurnEvent[] {
    this.now = now;
    const out: TurnEvent[] = [];
    const f = this.cfg.frameMs;
    if (now < this.bcPlayingUntil) return out; // our own "mm-hmm" in the mic

    const bar = Math.max(this.cfg.minRms, this.noiseFloor * this.cfg.noiseMultiplier) * (this.agentSpeaking ? this.cfg.agentSpeakingMultiplier : 1);
    const voiced = rms > bar && (speechProb === undefined || speechProb >= this.cfg.vadThreshold);
    if (!voiced && this.state !== "speaking") {
      // learn the room: slow EMA on silence only
      this.noiseFloor = this.noiseFloor * 0.97 + Math.min(rms, this.cfg.minRms * 2) * 0.03;
    }

    // barge-in works even when we're not "listening" for an answer (e.g. during the greeting).
    // Echo guard: learn how loud our own voice is in the mic (fast for the first 250 ms, then
    // slowly, and never from frames that look like the caller), and only count clearly louder audio.
    if (this.agentSpeaking) {
      const since = now - this.agentSince;
      const echoBar = this.echoFloor * this.cfg.echoMargin;
      const callerLike = voiced && rms > echoBar;
      if (since < this.cfg.echoLearnMs) {
        this.echoFloor = this.echoFloor * 0.7 + rms * 0.3;
        this.run = 0;
        return out;
      }
      if (!callerLike) this.echoFloor = this.echoFloor * 0.98 + rms * 0.02;
      if (callerLike) {
        this.run += f;
        if (this.run >= this.cfg.bargeInMs && !this.bargedThisTurn) {
          this.bargedThisTurn = true;
          this.agentSpeaking = false;
          out.push({ type: "barge-in", agentSpokeMs: now - this.agentSince });
          if (this.state === "idle") this.listen(this.kind, now);
          this.state = "speaking";
          this.talkMs = this.run;
          this.silence = 0;
          out.push({ type: "speech-start" });
        }
      } else {
        this.run = 0;
      }
      return out;
    }
    this.echoFloor = 0;

    if (this.state === "idle") return out;

    if (voiced) {
      this.run += f;
      if (this.state === "speaking") {
        this.talkMs += f;
        this.silence = 0;
      } else if (this.run >= this.cfg.onsetMs) {
        if (this.state === "listening") out.push({ type: "speech-start" });
        this.state = "speaking";
        this.talkMs += this.run;
        this.silence = 0;
      }
    } else {
      this.run = 0;
      if (this.state === "speaking" || this.state === "trailing") {
        this.silence += f;
        const bc = this.cfg.backchannel;
        if (
          this.state === "speaking" &&
          bc.enabledKinds.includes(this.kind) &&
          this.talkMs >= bc.minTalkMs &&
          this.silence >= bc.minPauseMs &&
          this.silence < this.endSilence - 100 &&
          this.bcCount < bc.maxPerTurn &&
          now - this.lastBc >= bc.cooldownMs
        ) {
          this.bcCount += 1;
          this.lastBc = now;
          out.push({ type: "backchannel" });
        }
        if (this.silence >= this.endSilence) {
          out.push({ type: "end-of-turn", speechMs: this.talkMs, totalMs: now - this.turnStart, continued: this.continued });
          this.state = "idle";
          return out;
        }
      } else if (now - this.listenStart >= this.cfg.noSpeechMs) {
        out.push({ type: "no-speech" });
        this.state = "idle";
        return out;
      }
    }
    if (this.state === "speaking" && now - this.turnStart >= this.cfg.maxUtteranceMs) {
      out.push({ type: "end-of-turn", speechMs: this.talkMs, totalMs: now - this.turnStart, continued: this.continued });
      this.state = "idle";
    }
    return out;
  }
}
