import { z } from "zod";

/** The name a source lists under `interactions`. */
export const CONVERSATION = "conversation";
/** Where a tool result says how to take part with tools and Events, for the comparison with realtime. */
export const CONVERSATION_BY_EVENTS = "mcp-realtime.example/conversation-by-events";
/** Where a tool call says from which place in a conversation it comes, and what its sender knew. */
export const CONVERSATION_PLACE = "mcp-realtime.example/conversation-place";

/** Sound is 16-bit PCM, mono, little-endian, at the rate that current voice models take and return. */
export const SOUND_RATE = 24_000;
export const SOUND_FRAME_MS = 20;

const count = z.number().int().nonnegative();

// ============================================================================
// From a participant
// ============================================================================

export const JoinSchema = z.object({
  type: z.literal("conversation/join"),
  /** The last `seq` this participant has. The server sends what came after it. 0 the first time. */
  since: count,
});

export const TurnRefSchema = z.object({ from: z.number().int().positive(), turn: z.number().int().positive() });
/** One turn of one participant. */
export type TurnRef = z.infer<typeof TurnRefSchema>;

export const SaySchema = z.object({
  type: z.literal("conversation/say"),
  /** The participant numbers its own turns: 1, 2, 3. */
  turn: z.number().int().positive(),
  /** How many characters of this turn came before `delta`. A repeated part changes nothing. */
  at: count,
  /** The next part of the text, or of the transcript of the sound. Empty starts a turn with sound but no words yet. */
  delta: z.string().max(4_000),
  /** Nothing more follows. With sound, sent after the last of it. */
  done: z.boolean().optional(),
  /**
   * Only on the first part: the turn to stop, if the rules allow it. An agent has to name it. Otherwise a second agent
   * that reacts to the same mistake would stop the first one's correction. A person may use `true`, for everyone.
   */
  interrupt: z.union([z.literal(true), TurnRefSchema]).optional(),
  /** On the first part, from an agent: the control number it knew when it decided to say this. An older one is refused. */
  control: z.number().int().positive().optional(),
});

/** Only from a person. */
export const PauseSchema = z.object({ type: z.literal("conversation/pause"), paused: z.boolean() });

/** Only from a person: take control of what agents can act on, or hand it back. Agents may go on talking. */
export const TakeControlSchema = z.object({ type: z.literal("conversation/control"), by: z.enum(["person", "agents"]) });

export const ParticipantMessageSchema = z.discriminatedUnion("type", [JoinSchema, SaySchema, PauseSchema, TakeControlSchema]);
export type ParticipantMessage = z.infer<typeof ParticipantMessageSchema>;

// ============================================================================
// From the server
// ============================================================================

export const ParticipantSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  /** Decided by the server from how they joined, never by the participant. */
  kind: z.enum(["person", "agent"]),
  /** The account that let them in. */
  actsFor: z.string(),
});
export type Participant = z.infer<typeof ParticipantSchema>;

export const RulesSchema = z.object({
  /** While someone speaks, others are turned away unless they interrupt. */
  oneAtATime: z.boolean(),
  /** Who may stop an agent that is speaking. A person always may. */
  interruptions: z.enum(["anyone", "people"]),
  /** Agents stop after this many turns in a row without a person. */
  agentTurns: z.number().int().positive(),
});
export type Rules = z.infer<typeof RulesSchema>;

/**
 * Who may act. The number goes up each time a person steps in: they speak, stop the agents, take control or hand it back.
 * What an agent decided under an older number no longer counts. It is not a version of the content, which can stay the same.
 */
export const ControlSchema = z.object({ number: z.number().int().positive(), by: z.enum(["person", "agents"]) });
export type Control = z.infer<typeof ControlSchema>;

/** What an agent knew when it decided. Its host notes this when it asks the model, not when the model has answered. */
export const BasisSchema = z.object({
  control: z.number().int().positive(),
  /** The last `seq` it had. */
  heard: count,
});
export type Basis = z.infer<typeof BasisSchema>;

export const StateSchema = z.object({
  type: z.literal("conversation/state"),
  you: z.number().int().positive(),
  participants: z.array(ParticipantSchema),
  speaking: z.array(z.object({ from: z.number().int(), turn: z.number().int() })),
  /** Agents may not start a turn. */
  paused: z.enum(["person", "limit"]).optional(),
  agentTurnsLeft: count,
  /** A server from before this existed does not send it. */
  control: ControlSchema.default({ number: 1, by: "agents" }),
  rules: RulesSchema,
  /** What the server has of your last turn, to continue it after a lost connection. */
  heard: z.object({ turn: count, at: count, open: z.boolean() }),
  /** Older messages are gone, so you missed some. */
  missed: z.literal(true).optional(),
});
export type ConversationState = z.infer<typeof StateSchema>;

export const SaidSchema = z.object({
  type: z.literal("conversation/said"), seq: z.number().int().positive(),
  from: z.number().int().positive(), turn: z.number().int().positive(), at: count, delta: z.string(), done: z.boolean().optional(),
});
export type Said = z.infer<typeof SaidSchema>;

export const CUT_REASONS = ["interrupted", "busy", "paused", "limit", "silent", "left", "outdated", "error"] as const;
/**
 * The turn ended early, and the others got only its first `at` characters and `soundMs` of its sound.
 * Its speaker must stop at once, and make its model forget the rest.
 */
export const CutSchema = z.object({
  type: z.literal("conversation/cut"),
  /** Absent when the turn never started, so only its speaker is told. */
  seq: z.number().int().positive().optional(),
  from: z.number().int().positive(), turn: z.number().int().positive(), at: count, soundMs: count,
  reason: z.enum(CUT_REASONS),
  /** Who interrupted. */
  by: z.number().int().positive().optional(),
});
export type Cut = z.infer<typeof CutSchema>;

export const ServerMessageSchema = z.discriminatedUnion("type", [StateSchema, SaidSchema, CutSchema]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// ============================================================================
// Sound: a binary frame that says whose turn it belongs to, so that sound of a stopped turn can be dropped
// ============================================================================

const HEADER = 8;
export interface SoundFrame { from: number; turn: number; pcm: Int16Array }

/** From a participant, `from` is ignored. */
export function encodeSound({ from, turn, pcm }: SoundFrame): Uint8Array {
  const bytes = new Uint8Array(HEADER + pcm.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, from, true);
  view.setUint32(4, turn, true);
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), HEADER);
  return bytes;
}

export function decodeSound(bytes: Uint8Array): SoundFrame | undefined {
  if (bytes.byteLength <= HEADER || (bytes.byteLength - HEADER) % 2) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { from: view.getUint32(0, true), turn: view.getUint32(4, true), pcm: new Int16Array(bytes.slice(HEADER).buffer) };
}

export const soundMs = (pcm: Int16Array) => pcm.length * 1000 / SOUND_RATE;

// ============================================================================
// The same messages by tools and Events
// ============================================================================

/** Messages as they are. Sound frames as base64. */
export const ItemSchema = z.union([z.string(), z.record(z.string(), z.unknown())]);
export type Item = z.infer<typeof ItemSchema>;

export const ByEventsSchema = z.object({
  /** Call it with `arguments`, `n` (1, 2, 3) and `items`. */
  tool: z.string(),
  /** Subscribe to both with `arguments`. Messages can be replayed. Sound is not. */
  messages: z.string(), sound: z.string(),
  arguments: z.record(z.string(), z.unknown()),
});
export type ByEvents = z.infer<typeof ByEventsSchema>;

/** Names come from other parties. One line, no control characters, no quotes. */
export function cleanName(name: string): string {
  return name.replace(/[^\p{L}\p{N}@._ -]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);
}
