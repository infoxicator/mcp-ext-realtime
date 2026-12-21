import { z } from "zod";

export const APP_URI = "ui://live-ops/mcp-app.html";
export const TELEMETRY_CHANNEL = "ops-telemetry";
export const PROCESS_CHANNEL = "ops-process";
export const PROCESS_CHANNEL_ALIAS = "ops-processes";
export const TEMPERATURE_THRESHOLD = 88;

const actorSchema = z.enum(["human", "model"]);
const action = {
  actor: actorSchema,
  reason: z.string().max(1_000).optional(),
};

export const opsCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ops:sync") }),
  z.object({ type: z.literal("ops:inject_fault"), actor: actorSchema.default("human") }),
  z.object({ type: z.literal("ops:estop"), ...action }),
  z.object({ type: z.literal("ops:reset"), actor: actorSchema.default("human") }),
  z.object({
    type: z.literal("process:start"),
    preset: z.enum(["deploy-pipeline", "stress-test-runaway", "system-diagnostics"]),
  }),
  z.object({ type: z.literal("process:input"), text: z.string().min(1).max(4_096) }),
  z.object({ type: z.literal("process:interrupt"), ...action }),
]);

export type OpsCommand = z.input<typeof opsCommandSchema>;
export type ProcessPreset = Extract<OpsCommand, { type: "process:start" }>["preset"];
export type Actor = z.infer<typeof actorSchema>;
export type OpsStatus = "nominal" | "fault" | "estop";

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
  actor: Actor;
  reason?: string;
}

export const opsMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("telemetry:tick"),
    seq: z.number(),
    timestamp: z.number(),
    tempC: z.number(),
    rpm: z.number(),
    loadPercent: z.number(),
    cpuPercent: z.number(),
    memPercent: z.number(),
    status: z.enum(["nominal", "fault", "estop"]),
    fault: z.boolean(),
  }),
  z.object({
    type: z.literal("process:state"),
    timestamp: z.number(),
    preset: z.enum(["deploy-pipeline", "stress-test-runaway", "system-diagnostics"]),
    state: z.enum(["running", "exited", "interrupted"]),
    pid: z.number().optional(),
    exitCode: z.number().nullable().optional(),
    signal: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal("process:output"),
    timestamp: z.number(),
    preset: z.enum(["deploy-pipeline", "stress-test-runaway", "system-diagnostics"]),
    stream: z.enum(["stdout", "stderr"]),
    line: z.string(),
  }),
  z.object({
    type: z.literal("ops:event"),
    timestamp: z.number(),
    event: z.enum(["inject_fault", "estop", "reset", "interrupt"]),
    actor: actorSchema,
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("ops:snapshot"),
    status: z.enum(["nominal", "fault", "estop"]),
    process: z
      .object({
        type: z.literal("process:state"),
        timestamp: z.number(),
        preset: z.enum(["deploy-pipeline", "stress-test-runaway", "system-diagnostics"]),
        state: z.enum(["running", "exited", "interrupted"]),
        pid: z.number().optional(),
        exitCode: z.number().nullable().optional(),
        signal: z.string().nullable().optional(),
      })
      .nullable(),
  }),
  z.object({
    type: z.literal("ops:error"),
    message: z.string(),
  }),
]);

export const opsClientMessageSchema = z.toJSONSchema(opsCommandSchema) as Record<string, unknown>;
export const opsServerMessageSchema = z.toJSONSchema(opsMessageSchema) as Record<string, unknown>;

export type OpsMessage =
  | TelemetryTick
  | ProcessState
  | ProcessOutput
  | OpsEvent
  | { type: "ops:snapshot"; status: OpsStatus; process: ProcessState | null }
  | { type: "ops:error"; message: string };
