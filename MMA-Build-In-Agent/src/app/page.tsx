"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Instrument, { type TtsState } from "@/components/instrument";
import Ledger from "@/components/ledger";
import PatchPanel from "@/components/patch-panel";
import ScriptRail from "@/components/script-rail";
import SettingsDrawer from "@/components/settings-drawer";
import TopBar from "@/components/top-bar";
import { LiveMic } from "@/lib/live/browser";
import type { TurnEvent } from "@/lib/live/turn-taking";
import { reaskForm } from "@/lib/persona";
import type {
  Board,
  Call,
  CallEvent,
  Destination,
  Disposition,
  Member,
  Phase,
  PromptPayload,
  Question,
  TurnResponse,
} from "@/lib/types";

type EvalResult = NonNullable<TurnResponse["eval"]>;

export default function HomePage() {
  const [board, setBoard] = useState<Board | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [call, setCall] = useState<Call | null>(null);
  const [events, setEvents] = useState<CallEvent[]>([]);
  const [member, setMember] = useState<Member | null>(null);
  const [question, setQuestion] = useState<(Question & { attempt?: number }) | null>(null);
  const [disposition, setDisposition] = useState<Disposition | null>(null);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [lastEval, setLastEval] = useState<EvalResult | null>(null);

  const [tts, setTts] = useState<TtsState>({
    provider: null,
    latencyMs: 0,
    detail: "",
    speaking: false,
  });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [ringing, setRinging] = useState(false);
  const [listening, setListening] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recognitionRef = useRef<any>(null);
  const recorderRef = useRef<{ stop: () => void } | null>(null);
  // ---- live (hands-free) mode ----
  const [handsFree, setHandsFree] = useState(false);
  const liveRef = useRef<LiveMic | null>(null);
  const callRef = useRef<Call | null>(null);
  const questionRef = useRef<(Question & { attempt?: number }) | null>(null);
  const stopSpeakingRef = useRef<(() => void) | null>(null);
  const speechEpochRef = useRef(0); // bumps on barge-in: queued agent lines are dropped
  const bargeRef = useRef<number | null>(null);
  const silenceRef = useRef(0);
  const cuesRef = useRef<{ backchannel: string[]; thinking: string | null }>({ backchannel: [], thinking: null });
  useEffect(() => {
    callRef.current = call;
    questionRef.current = question;
  }, [call, question]);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  }, []);

  const refreshBoard = useCallback(async () => {
    try {
      const res = await fetch("/api/board", { cache: "no-store" });
      if (!res.ok) throw new Error(`board ${res.status}`);
      const data: Board = await res.json();
      setBoard(data);
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    // load the board after the first paint (no synchronous setState inside the effect)
    const t = setTimeout(() => void refreshBoard(), 0);
    return () => clearTimeout(t);
  }, [refreshBoard]);

  /* ---- speech playback ------------------------------------------- */

  /** After the agent finishes (or is cut off), open the answer window for the current question. */
  const armListening = useCallback(() => {
    const mic = liveRef.current;
    mic?.setAgentSpeaking(false);
    if (mic && callRef.current?.state === "verifying") mic.listen(questionRef.current?.kind ?? "confirm");
  }, []);

  const speakLocal = useCallback((text: string): Promise<void> => {
    return new Promise((resolve) => {
      let settled = false;
      liveRef.current?.setAgentSpeaking(true);
      const done = (barged = false) => {
        if (settled) return;
        settled = true;
        stopSpeakingRef.current = null;
        setTts((t) => ({ ...t, speaking: false }));
        // after a barge-in the caller is already mid-sentence: don't reset the capture
        if (!barged) armListening();
        resolve();
      };
      stopSpeakingRef.current = () => {
        window.speechSynthesis?.cancel();
        done(true);
      };
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 1.03;
        u.onend = () => done();
        u.onerror = () => done();
        window.speechSynthesis.speak(u);
        setTimeout(() => done(), Math.max(2400, text.split(/\s+/).length * 78));
      } else {
        done();
      }
    });
  }, []);

  /** Resolves when the utterance finishes (or the safety timeout fires). */
  const speak = useCallback(
    (p?: PromptPayload | null): Promise<void> => {
      if (!p) return Promise.resolve();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      setTts({
        provider: p.provider,
        latencyMs: p.latencyMs,
        detail: p.detail,
        speaking: true,
      });
      if (!p.audio) return speakLocal(p.text);

      return new Promise((resolve) => {
        let settled = false;
        liveRef.current?.setAgentSpeaking(true);
        const done = (barged = false) => {
          if (settled) return;
          settled = true;
          stopSpeakingRef.current = null;
          setTts((t) => ({ ...t, speaking: false }));
          if (!barged) armListening();
          resolve();
        };
        const src = p.audio!.startsWith("data:") || p.audio!.startsWith("http")
          ? p.audio!
          : `data:${p.mime ?? "audio/mpeg"};base64,${p.audio!}`;
        const el = new Audio(src);
        audioRef.current = el;
        // barge-in: stop at once (pause is immediate), then hand the turn to the caller
        stopSpeakingRef.current = () => {
          el.pause();
          done(true);
        };
        el.onended = () => done();
        el.onerror = () => speakLocal(p.text).then(resolve);
        el.play().catch(() => speakLocal(p.text).then(resolve));
        setTimeout(() => done(), 30000); // safety net only; onended normally fires first
      });
    },
    [speakLocal, armListening],
  );

  /* ---- call lifecycle --------------------------------------------- */

  const phase: Phase = ringing ? "ringing" : ((call?.state as Phase) ?? "idle");
  const live = phase === "verifying" || phase === "ringing";
  const failed = phase === "disposed";

  const answer = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/calls", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: "simulator" }),
      });
      if (!res.ok) throw new Error(`answer failed (${res.status})`);
      const data = (await res.json()) as TurnResponse & {
        followUp?: PromptPayload | null;
        destinations: Destination[];
      };
      setCall(data.call);
      setEvents(data.events);
      setMember(data.member);
      setQuestion(data.question ?? null);
      setDisposition(null);
      setDestination(null);
      setLastEval(null);
      setRinging(true);
      setTimeout(() => setRinging(false), 850);
      // greeting first, then the opening question of the ladder
      const epoch = speechEpochRef.current;
      void speak(data.prompt).then(() => {
        if (speechEpochRef.current === epoch) return speak(data.followUp ?? null);
      });
      await refreshBoard();
    } catch (err) {
      notify((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const applyOutcome = (data: TurnResponse) => {
    callRef.current = data.call;
    questionRef.current = data.question ?? null;
    if (data.call.state !== "verifying") liveRef.current?.engine.stop();
    setCall(data.call);
    setEvents(data.events);
    if (data.member !== undefined) setMember(data.member);
    setQuestion(data.question ?? null);
    setDisposition(data.disposition ?? null);
    setDestination(data.destination ?? null);
    setLastEval(data.eval ?? null);
    speak(data.prompt);
  };

  const send = async (text?: string) => {
    const utterance = (text ?? draft).trim();
    if (!utterance || !call || call.state !== "verifying" || busy) return;
    setBusy(true);
    setDraft("");
    try {
      const res = await fetch(`/api/calls/${call.id}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ utterance, channel: text ? "mic" : "typed" }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `turn failed (${res.status})`);
      }
      applyOutcome(await res.json());
      await refreshBoard();
    } catch (err) {
      notify((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** A recorded answer goes to the turn route, which transcribes it with the speech service. */
  const sendAudio = async (blob: Blob) => {
    if (!call || call.state !== "verifying") return;
    setBusy(true);
    try {
      const audioBase64 = await blobToBase64(blob);
      const res = await fetch(`/api/calls/${call.id}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ audioBase64, mime: blob.type || "audio/webm", channel: "mic" }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 422 && data?.retry) {
        // silence: nothing counted against the caller, just ask again
        notify(data.error);
        if (data.prompt) void speak(data.prompt);
        return;
      }
      if (!res.ok) throw new Error(data?.error ?? `turn failed (${res.status})`);
      if (data.transcript) setDraft("");
      applyOutcome(data);
      await refreshBoard();
    } catch (err) {
      notify(`${(err as Error).message} — type the answer instead`);
    } finally {
      setBusy(false);
    }
  };

  /* ---- live mode ---------------------------------------------------------------- */

  const playCue = (url: string | null, volume = 0.55): Promise<number> =>
    new Promise((resolve) => {
      if (!url) return resolve(0);
      const el = new Audio(url);
      el.volume = volume;
      el.onloadedmetadata = () => {
        const ms = Math.round((el.duration || 0.6) * 1000);
        liveRef.current?.backchannelPlaying(ms + 120);
        resolve(ms);
      };
      el.onerror = () => resolve(0);
      void el.play().catch(() => resolve(0));
    });

  const sendLive = async (wav: Blob, info: { continued: boolean }) => {
    const c = callRef.current;
    if (!c || c.state !== "verifying") return;
    setBusy(true);
    // dead air guard: if the server is slow, say a short "one moment" once
    const slow = setTimeout(() => void playCue(cuesRef.current.thinking, 0.8), 900);
    try {
      const audioBase64 = await blobToBase64(wav);
      const res = await fetch(`/api/calls/${c.id}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          audioBase64,
          mime: "audio/wav",
          channel: "mic",
          allowContinue: !info.continued,
          bargeInMs: bargeRef.current ?? undefined,
        }),
      });
      bargeRef.current = null;
      const data = await res.json().catch(() => null);
      if (res.status === 202 && data?.incomplete) {
        setDraft(data.transcript ?? "");
        liveRef.current?.continueTurn(); // they're mid-answer: keep listening
        return;
      }
      if (res.status === 422 && data?.prompt) {
        void speak(data.prompt);
        return;
      }
      if (!res.ok) throw new Error(data?.error ?? `turn failed (${res.status})`);
      silenceRef.current = 0;
      setDraft(data.transcript ?? "");
      applyOutcome(data);
      await refreshBoard();
    } catch (err) {
      notify(`${(err as Error).message}`);
      armListening();
    } finally {
      clearTimeout(slow);
      setBusy(false);
    }
  };

  const onLiveEvent = (e: TurnEvent) => {
    if (e.type === "barge-in") {
      bargeRef.current = e.agentSpokeMs;
      speechEpochRef.current += 1;
      stopSpeakingRef.current?.();
    } else if (e.type === "backchannel") {
      const cues = cuesRef.current.backchannel;
      if (cues.length) void playCue(cues[Math.floor(Math.random() * cues.length)]);
    } else if (e.type === "no-speech") {
      silenceRef.current += 1;
      const q = questionRef.current;
      if (silenceRef.current > 2 || !q) {
        notify("No answer heard — live listening paused. Tap live to resume.");
        return;
      }
      void fetch("/api/speech/tts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: `Are you still there? ${reaskForm(q.prompt)}` }),
      })
        .then((r) => r.json())
        .then((p: PromptPayload) => speak(p));
    }
  };

  const loadCues = async () => {
    const tts = async (text: string) => {
      const r = await fetch("/api/speech/tts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const p = (await r.json()) as PromptPayload;
      return p.audio ? (p.audio.startsWith("data:") ? p.audio : `data:${p.mime ?? "audio/mpeg"};base64,${p.audio}`) : null;
    };
    const [a, b, think] = await Promise.all([tts("Mm-hmm."), tts("I see."), tts("Okay, one moment.")]);
    cuesRef.current = { backchannel: [a, b].filter(Boolean) as string[], thinking: think };
  };

  const toggleLive = async () => {
    if (handsFree) {
      liveRef.current?.stop();
      liveRef.current = null;
      setHandsFree(false);
      return;
    }
    if (typeof AudioWorkletNode === "undefined" || typeof navigator.mediaDevices?.getUserMedia !== "function") {
      notify("Live mode needs a browser with AudioWorklet and microphone access.");
      return;
    }
    try {
      const mic = new LiveMic({ onEvent: onLiveEvent, onUtterance: (wav, info) => void sendLive(wav, info) });
      await mic.start();
      liveRef.current = mic;
      setHandsFree(true);
      silenceRef.current = 0;
      void loadCues();
      if (stopSpeakingRef.current) mic.setAgentSpeaking(true); // agent mid-sentence: barge-in armed
      else if (callRef.current?.state === "verifying") armListening();
    } catch {
      notify("Microphone permission denied — live mode is off.");
    }
  };

  const dispose = async (code: string) => {
    if (!call || !live || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/calls/${call.id}/hangup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `release failed (${res.status})`);
      }
      applyOutcome(await res.json());
      await refreshBoard();
    } catch (err) {
      notify((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openCall = async (id: number) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/calls/${id}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`call ${id} unavailable`);
      const data = await res.json();
      setCall(data.call);
      setEvents(data.events);
      setMember(data.member);
      setQuestion(null);
      setLastEval(null);
      const disp =
        board?.dispositions.find((d) => d.code === data.call.dispositionCode) ?? null;
      setDisposition(disp);
      setDestination(data.destination ?? null);
      setRinging(false);
      if (audioRef.current) audioRef.current.pause();
      window.speechSynthesis?.cancel();
      setTts((t) => ({ ...t, speaking: false }));
    } catch (err) {
      notify((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /* ---- microphone --------------------------------------------------- */

  const toggleMic = () => {
    if (listening) {
      recorderRef.current?.stop();
      recognitionRef.current?.stop?.();
      setListening(false);
      return;
    }
    if (board?.speech.sttConfigured && typeof MediaRecorder !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function") {
      // Stop the agent talking (barge-in), then record until the caller goes quiet.
      audioRef.current?.pause();
      window.speechSynthesis?.cancel();
      setTts((t) => ({ ...t, speaking: false }));
      setListening(true);
      recordAnswer({
        onReady: (ctl) => (recorderRef.current = ctl),
        onDone: (blob) => {
          recorderRef.current = null;
          setListening(false);
          if (blob) void sendAudio(blob);
          else notify("Didn't catch anything — tap mic and answer again.");
        },
        onError: (msg) => {
          recorderRef.current = null;
          setListening(false);
          notify(msg);
        },
      });
      return;
    }
    const SR =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      notify(
        "No Web Speech recognition in this browser — type the caller's answer, or point SPEECH_STT_URL at your own STT and stream audio.",
      );
      return;
    }
    try {
      const r = new SR();
      r.lang = board?.speech.language || "en-US";
      r.interimResults = false;
      r.maxAlternatives = 1;
      r.onresult = (ev: any) => {
        const text = ev?.results?.[0]?.[0]?.transcript ?? "";
        if (text) {
          setDraft(text);
          send(text);
        }
      };
      r.onend = () => setListening(false);
      r.onerror = () => {
        setListening(false);
        notify("Microphone recognition stopped — type the answer instead.");
      };
      recognitionRef.current = r;
      r.start();
      setListening(true);
    } catch {
      setListening(false);
      notify("Microphone unavailable.");
    }
  };

  /* ---- ladder edits -------------------------------------------------- */

  const patchQuestion = async (q: Question, patch: Partial<Question>) => {
    const res = await fetch("/api/questions", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: q.id, ...patch }),
    });
    if (!res.ok) notify("Could not save that check.");
    await refreshBoard();
  };

  const addQuestion = async (kind: string) => {
    const res = await fetch("/api/questions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind }),
    });
    if (!res.ok) notify("Could not append that check.");
    await refreshBoard();
  };

  const removeQuestion = async (id: number) => {
    const res = await fetch(`/api/questions?id=${id}`, { method: "DELETE" });
    if (!res.ok) notify("Could not delete that check.");
    await refreshBoard();
  };

  const moveQuestion = async (id: number, direction: "up" | "down") => {
    await fetch("/api/questions", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, direction }),
    });
    await refreshBoard();
  };

  /* ---- render -------------------------------------------------------- */

  if (loadError) {
    return (
      <div className="grid min-h-screen place-items-center px-6">
        <div className="max-w-md border border-hair bg-panel px-6 py-6">
          <p className="label text-lampred">Board unavailable</p>
          <p className="mt-2 font-mono text-[12px] leading-relaxed text-muted">
            {loadError}. Check DATABASE_URL in .env, then reload — the console seeds itself on
            first read.
          </p>
        </div>
      </div>
    );
  }

  if (!board) {
    return (
      <div className="grid min-h-screen place-items-center">
        <p className="label lamp-pulse text-amber">powering the board…</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col lg:h-screen lg:overflow-hidden">
      <TopBar
        speech={board.speech}
        state={phase}
        busy={busy}
        onAnswer={answer}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[276px_minmax(0,1fr)_336px] lg:overflow-hidden">
        <div className="min-h-0 lg:overflow-hidden">
          <ScriptRail
            flow={board.flow}
            questions={board.questions}
            step={call?.step ?? 0}
            state={phase}
            failed={failed}
            locked={live || busy}
            onPatch={patchQuestion}
            onAdd={addQuestion}
            onDelete={removeQuestion}
            onMove={moveQuestion}
          />
        </div>

        <div className="flex min-h-0 flex-col border-y border-hair lg:border-0">
          <Instrument
            call={call}
            events={events}
            member={member}
            question={question}
            state={phase}
            disposition={disposition}
            destination={destination}
            lastEval={lastEval}
            tts={tts}
            busy={busy}
            listening={listening}
            draft={draft}
            setDraft={setDraft}
            onAnswer={answer}
            onSend={() => send()}
            onMic={toggleMic}
            handsFree={handsFree}
            onHandsFree={toggleLive}
          />
        </div>

        <div className="min-h-0 lg:overflow-hidden">
          <PatchPanel
            destinations={board.destinations}
            dispositions={board.dispositions}
            call={call}
            state={phase}
            failed={failed}
            armedId={board.destinations.find((d) => d.enabled)?.id ?? null}
            onDispose={dispose}
          />
        </div>
      </main>

      <Ledger
        calls={board.calls}
        destinations={board.destinations}
        activeId={call?.id ?? null}
        onSelect={openCall}
      />

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        speech={board.speech}
      />

      {toast ? (
        <div className="fixed bottom-[190px] left-1/2 z-50 w-[min(560px,92vw)] -translate-x-1/2 border border-lampred/60 bg-bake px-4 py-2.5 shadow-[0_10px_30px_rgba(0,0,0,.6)]">
          <p className="font-mono text-[11.5px] leading-snug text-lampred">{toast}</p>
        </div>
      ) : null}
    </div>
  );
}

/* ---- recording helpers ------------------------------------------------ */

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error("could not read the recording"));
    r.readAsDataURL(blob);
  });
}

/**
 * Record one spoken answer. Stops by itself ~1.2 s after the caller stops talking, after 6 s of
 * initial silence, or after 15 s in total; `stop()` ends it early (tap mic again).
 */
function recordAnswer(cb: {
  onReady: (ctl: { stop: () => void }) => void;
  onDone: (blob: Blob | null) => void;
  onError: (msg: string) => void;
}) {
  const SILENCE_MS = 1200;
  const NO_SPEECH_MS = 6000;
  const MAX_MS = 15000;
  navigator.mediaDevices
    .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } })
    .then((stream) => {
      const mime = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((m) =>
        MediaRecorder.isTypeSupported(m),
      );
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: BlobPart[] = [];
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const started = performance.now();
      let heardSpeech = false;
      let lastLoud = started;
      let timer: ReturnType<typeof setInterval> | null = null;
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        if (timer) clearInterval(timer);
        if (rec.state !== "inactive") rec.stop();
      };
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        void ctx.close();
        cb.onDone(heardSpeech && chunks.length ? new Blob(chunks, { type: rec.mimeType || "audio/webm" }) : null);
      };
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        const rms = Math.sqrt(sum / buf.length);
        const now = performance.now();
        if (rms > 0.02) {
          heardSpeech = true;
          lastLoud = now;
        }
        if (heardSpeech && now - lastLoud > SILENCE_MS) finish();
        else if (!heardSpeech && now - started > NO_SPEECH_MS) finish();
        else if (now - started > MAX_MS) finish();
      }, 50);
      rec.start(250);
      cb.onReady({ stop: () => { heardSpeech = true; finish(); } });
    })
    .catch(() => cb.onError("Microphone permission denied or unavailable — type the answer instead."));
}
