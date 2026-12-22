import { z } from "zod";
import { actorSchema } from "./pty-protocol.js";

export const APP_URI = "ui://live-ops/mcp-app.html";
export const TELEMETRY_SOURCE = "ops-telemetry";
export const PROCESS_SOURCE = "ops-process";
export const PROCESS_SOURCE_ALIAS = "ops-processes";
/** The live states, as text. Each source needs its own URI, also when two describe the same job. */
export const REACTOR_STATE_URI = "live-ops://reactor/state";
export const JOB_STATE_URI = "live-ops://job/state";
export const JOB_STATE_URI_ALIAS = "live-ops://jobs/state";
export const TEMPERATURE_THRESHOLD = 88;
export const THRESHOLD_EVENT = "ops.temperature_threshold_crossed";

export const presetSchema = z.enum(["deploy-pipeline", "stress-test-runaway", "system-diagnostics"]);
export const reasonSchema = z.string().min(1).max(1_000);
const statusSchema = z.enum(["nominal", "fault", "estop"]);

export const thresholdCrossingSchema = z.object({
  direction: z.enum(["above", "below"]), tempC: z.number(), thresholdC: z.number(),
  status: statusSchema, at: z.iso.datetime(), stateResource: z.string(),
});
export type ThresholdCrossing = z.infer<typeof thresholdCrossingSchema>;

/** What the live view sends. A model acts with tools, so its actions have a result. */
export const opsCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ops:sync") }),
  z.object({ type: z.literal("ops:inject_fault") }),
  z.object({ type: z.literal("ops:estop"), reason: reasonSchema.optional() }),
  z.object({ type: z.literal("ops:reset") }),
  z.object({ type: z.literal("process:start"), preset: presetSchema }),
  z.object({ type: z.literal("process:input"), text: z.string().min(1).max(4_096) }),
  z.object({ type: z.literal("process:interrupt"), reason: reasonSchema.optional() }),
]);
export type OpsCommand = z.infer<typeof opsCommandSchema>;
export type ProcessPreset = z.infer<typeof presetSchema>;
export type OpsStatus = z.infer<typeof statusSchema>;

export interface TelemetryTick {
  type: "telemetry:tick";
  seq: number;
  timestamp: number;
  tempC: number;
  rpm: number;
  loadPercent: number;
  cpuPercent: number;
  memPercent: number;
  status: OpsStatus;
  fault: boolean;
}

export interface ProcessState {
  type: "process:state";
  timestamp: number;
  /** Counts the jobs since the server started. */
  jobId: number;
  preset: ProcessPreset;
  state: "running" | "exited" | "interrupted";
  pid?: number;
  exitCode?: number | null;
  signal?: string | null;
}

export interface ProcessOutput {
  type: "process:output";
  timestamp: number;
  preset: ProcessPreset;
  stream: "stdout" | "stderr";
  line: string;
}

export interface OpsEvent {
  type: "ops:event";
  timestamp: number;
  event: "inject_fault" | "estop" | "reset" | "interrupt";
  actor: z.infer<typeof actorSchema>;
  reason?: string;
}

export type OpsMessage =
  | TelemetryTick
  | ProcessState
  | ProcessOutput
  | OpsEvent
  | { type: "ops:snapshot"; status: OpsStatus; process: ProcessState | null }
  | { type: "ops:error"; message: string };
