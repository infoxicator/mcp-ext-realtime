import { z } from "zod";

/** A host says what it received after this many bytes, and a server gets this far ahead of it. */
export const RECEIVED_EVERY = 64 * 1024;
export const MAX_AHEAD = 256 * 1024;

/** A source lists this in `interactions` when a host can use it as a terminal. */
export const TERMINAL = "terminal";

// Binary frames are the terminal's own bytes: what it prints one way, and what the person types the other.
// Ctrl-C, arrows and full-screen programs are only bytes, so they need nothing more. The messages below are
// what bytes can't say. They travel as `app` messages, and a host ignores any it doesn't know, so a server
// can send its own App more on the same connection.

const size = { cols: z.number().int().min(1).max(1_000), rows: z.number().int().min(1).max(1_000) };
export const TerminalSizeSchema = z.object(size);
export type TerminalSize = z.infer<typeof TerminalSizeSchema>;

/** Who may type now. The server decides what each means; a host shows it and asks for a change. */
export const ControlSchema = z.enum(["shared", "person", "agent"]);
export type Control = z.infer<typeof ControlSchema>;

export const TerminalStateSchema = z.object({
  type: z.literal("terminal/state"),
  ...size,
  running: z.boolean(),
  /** Set when a program ended and none is running. */
  exitCode: z.number().int().nullable(),
  control: ControlSchema,
});
export type TerminalState = z.infer<typeof TerminalStateSchema>;

/** The answer to `terminal/attach`. The bytes that follow start at this position in all the terminal ever printed. */
export const TerminalReplaySchema = z.object({
  type: z.literal("terminal/replay"),
  from: z.number().int().nonnegative(),
  /** The server no longer has everything since the position the host asked for. */
  missing: z.boolean(),
});

export const TerminalServerMessageSchema = z.discriminatedUnion("type", [TerminalStateSchema, TerminalReplaySchema]);

export const TerminalHostMessageSchema = z.discriminatedUnion("type", [
  /** Asks for the state and what is on the screen. Nothing is sent before it, so a view that opens late misses nothing. */
  z.object({
    type: z.literal("terminal/attach"),
    /** Continue after a lost connection: the position the host has already shown. */
    since: z.number().int().nonnegative().optional(),
  }),
  /**
   * How far the host has shown the output. Send it after every 64 KB. A server that is 256 KB ahead waits for it, so
   * that Ctrl-C works at once instead of after everything that is already on its way.
   */
  z.object({ type: z.literal("terminal/received"), position: z.number().int().nonnegative() }),
  z.object({ type: z.literal("terminal/resize"), ...size }),
  z.object({ type: z.literal("terminal/control"), control: ControlSchema }),
]);
export type TerminalHostMessage = z.infer<typeof TerminalHostMessageSchema>;
