export const SOURCE_ID = "roundtable";
export const STATE_URI = "roundtable://conversation";
export const RESOURCE_URI = "ui://roundtable/mcp-app.html";

export const DEMO_AGENTS = ["Logs", "Deploys", "Support"] as const;
export type Way = "realtime" | "events" | "wake";
export interface DemoSetup { way: Way; medium: "text" | "sound"; brains: "scripts" | "models" }

export interface RunSummary extends DemoSetup {
  id: number;
  turns: number;
  /** Median quiet time between the end of one agent's turn and the start of another's. */
  gapMs?: number;
  /** From the first turn of an agent to the end of the last. */
  tookMs?: number;
  interruptions: number;
  /** Characters and milliseconds of sound that a speaker still sent after it was stopped. */
  lateChars: number;
  lateMs: number;
}

/** What the App shows beyond the conversation itself. */
export interface RoomView {
  type: "roundtable:view";
  running?: DemoSetup & { ready: number; error?: string };
  modelsReady: boolean;
  runs: RunSummary[];
  invitations: Array<{ name: string; code: string }>;
  wakeMs: number;
}

/** From the person's App. An agent's connection cannot send these. */
export type RoomInput =
  | { type: "roundtable:start"; setup: DemoSetup }
  | { type: "roundtable:stop" }
  | { type: "roundtable:remove"; id: number }
  | { type: "roundtable:invite"; name: string }
  | { type: "roundtable:rules"; oneAtATime?: boolean; interruptions?: "anyone" | "people" };
