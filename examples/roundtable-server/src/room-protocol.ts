export const SOURCE_ID = "roundtable";
export const STATE_URI = "roundtable://conversation";
export const RESOURCE_URI = "ui://roundtable/mcp-app.html";

export const DEMO_AGENTS = ["Logs", "Deploys", "Support"] as const;
export type Way = "realtime" | "events" | "wake";
/** Scripts, a text model that the server was started with, or a new session with each vendor's live voice model. */
export type Brains = "scripts" | "text-model" | "voice-models";
export interface DemoSetup { way: Way; medium: "text" | "sound"; brains: Brains }

export interface RunSummary extends DemoSetup {
  id: number;
  turns: number;
  /** From the end of the person's first question to the first sound or word of an answer. For speech, from the last sound. */
  replyMs?: number;
  /** From the end of that question to the end of the last answer before the person speaks again. */
  tookMs?: number;
  /** How much of this was only the simulated start of agents that a message wakes. */
  simulatedMs?: number;
  /** Median quiet time between the end of one agent's turn and the start of another's. */
  gapMs?: number;
  interruptions: number;
  /** Characters and milliseconds of sound that a speaker still sent after it was stopped. */
  lateChars: number;
  lateMs: number;
}

/** The simulated payment service, and what agents and the person did to it. */
export interface ServiceView {
  version: string;
  versions: string[];
  /** How long an agent's action waits for objections. */
  waitMs: number;
  /** The last few. `reason` says why one did not happen. */
  actions: Array<{ by: string; version: string; state: "waiting" | "done" | "stopped"; reason?: string }>;
}

/** What the App shows beyond the conversation itself. */
export interface RoomView {
  type: "roundtable:view";
  running?: DemoSetup & { ready: number; error?: string };
  /** Who can answer here. The text model has a name. */
  brains: { textModel?: string; voiceModels: boolean };
  /** Whether what a person says aloud is written down, for those who only read. */
  hearing: { words: boolean; problem?: string };
  service: ServiceView;
  runs: RunSummary[];
  invitations: Array<{ name: string; code: string }>;
  wakeMs: number;
}

/** The person's own spoken turn. The conversation does not tell speakers what they said, but here the server made the turn. */
export interface Spoken { type: "roundtable:spoke"; turn: number; words?: string }

/** From the person's App. An agent's connection cannot send these. */
export type RoomInput =
  | { type: "roundtable:start"; setup: DemoSetup }
  | { type: "roundtable:stop" }
  | { type: "roundtable:remove"; id: number }
  | { type: "roundtable:install"; version: string }
  | { type: "roundtable:invite"; name: string }
  | { type: "roundtable:rules"; oneAtATime?: boolean; interruptions?: "anyone" | "people" };
