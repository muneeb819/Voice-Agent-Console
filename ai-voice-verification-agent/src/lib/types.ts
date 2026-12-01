import type {
  Call,
  CallEvent,
  Destination,
  Disposition,
  Flow,
  Member,
  Question,
} from "@/db/schema";

export type { Call, CallEvent, Destination, Disposition, Flow, Member, Question };

import type { SpeechCheck, SpeechMode, SpeechStatus } from "@/lib/speech";
export type { SpeechCheck, SpeechMode, SpeechStatus };

export interface Board {
  flow: Flow;
  questions: Question[];
  destinations: Destination[];
  dispositions: Disposition[];
  members: Member[];
  calls: Call[];
  speech: SpeechStatus;
}

export interface PromptPayload {
  provider: "custom" | "mock";
  text: string;
  audio?: string;
  mime?: string;
  latencyMs: number;
  detail: string;
}

export interface TurnResponse {
  call: Call;
  events: CallEvent[];
  member: Member | null;
  eval?: {
    pass: boolean;
    score: number;
    detail: string;
    attempt: number;
    max: number;
  };
  question: Question & { attempt?: number } | null;
  prompt: PromptPayload;
  transcript?: string;
  stt?: { provider: string; latencyMs: number; detail: string } | null;
  disposition?: Disposition | null;
  destination?: Destination | null;
  verdict?: string;
}

export type Phase = "idle" | "ringing" | "verifying" | "transferred" | "disposed";
