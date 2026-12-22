import { z } from "zod";

export const PTY_SOURCE = "ops-pty";
/** The live state of the caller's own terminal, as text. */
export const PTY_STATE_URI = "live-ops://terminal/state";
export const ptyPresetSchema = z.enum(["shell", "deploy-wizard", "runaway-worker", "live-metrics"]);
/** Who used the terminal last, and by which path. */
export const actorSchema = z.object({ name: z.string(), via: z.enum(["tool", "live view"]) });
export const ptySignalSchema = z.enum(["SIGINT", "SIGTERM", "EOF"]);

export const ptySizeFields = {
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(1).max(200),
};

export const ptyInputSchema = z.string().min(1).max(16_384);

/**
 * What this server's own view sends besides the terminal profile, which has the keys, output, size and control.
 * A model uses the terminal with tools, so its actions have a result.
 */
export const ptyCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pty:start"), ...ptySizeFields, preset: ptyPresetSchema.optional() }),
  z.object({ type: z.literal("pty:signal"), signal: ptySignalSchema }),
  z.object({ type: z.literal("pty:restart") }),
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
  lastActor: actorSchema.nullable(),
});

export const ptyMessageSchema = z.discriminatedUnion("type", [
  ptyStateSchema,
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
