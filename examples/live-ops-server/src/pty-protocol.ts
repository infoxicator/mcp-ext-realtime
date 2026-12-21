import { z } from "zod";

export const PTY_CHANNEL = "ops-pty";
export const ptyPresetSchema = z.enum(["shell", "deploy-wizard", "runaway-worker", "live-metrics"]);
export const ptyActorSchema = z.enum(["human", "agent"]);
export const ptySignalSchema = z.enum(["SIGINT", "SIGTERM", "EOF"]);

export const ptySizeFields = {
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(1).max(200),
};

export const ptyInputFields = {
  data: z.string().min(1).max(16_384),
  encoding: z.literal("base64").optional(),
};

export const ptyCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pty:start"), ...ptySizeFields, preset: ptyPresetSchema.optional() }),
  z.object({ type: z.literal("pty:input"), ...ptyInputFields, actor: ptyActorSchema.optional() }),
  z.object({ type: z.literal("pty:resize"), ...ptySizeFields }),
  z.object({ type: z.literal("pty:signal"), signal: ptySignalSchema, actor: ptyActorSchema.optional() }),
  z.object({ type: z.literal("pty:restart") }),
  z.object({ type: z.literal("pty:sync") }),
]);

const ptyStateSchema = z.object({
  type: z.literal("pty:state"),
  runId: z.number(),
  running: z.boolean(),
  pid: z.number().nullable(),
  ...ptySizeFields,
  cwd: z.string().nullable(),
  exitCode: z.number().nullable(),
  preset: ptyPresetSchema,
  lastActor: ptyActorSchema.nullable(),
});

export const ptyMessageSchema = z.discriminatedUnion("type", [
  ptyStateSchema,
  z.object({
    type: z.literal("pty:output"),
    data: z.string(),
    bytes: z.string().optional().describe("Base64 PTY bytes when data cannot represent this chunk losslessly."),
    plain: z.string(),
    seq: z.number(),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("pty:alert"),
    kind: z.enum(["prompt", "error", "runaway"]),
    message: z.string(),
    runId: z.number(),
    ts: z.number(),
  }),
  z.object({ type: z.literal("pty:error"), message: z.string() }),
]);

export type PtyCommand = z.infer<typeof ptyCommandSchema>;
export type PtyPreset = z.infer<typeof ptyPresetSchema>;
export type PtyState = z.infer<typeof ptyStateSchema>;
export type PtyMessage = z.infer<typeof ptyMessageSchema>;
