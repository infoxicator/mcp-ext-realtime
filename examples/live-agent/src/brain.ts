import type { Member, MemberEvents } from "@mcp-realtime/conversation-profile";

/** What an agent does with a place in the conversation. The host gives it one and passes on what happens. */
export interface Brain extends MemberEvents {
  /** What answers here. Shown in the log, so that nobody takes a script for a model. */
  readonly label: string;
  /** What takes a while, such as connecting to a model. The agent joins only after it, so that nobody waits for an answer. */
  prepare?(): Promise<void>;
  start(seat: Seat): Promise<void>;
  stop(): void;
}

/** The part of `Member` that a brain needs. */
export type Seat = Pick<Member, "say" | "sound" | "finish" | "speaking" | "mayStart" | "state" | "who">;
