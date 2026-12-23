import type { Basis, Member, MemberEvents } from "@mcp-realtime/conversation-profile";

/** What an agent does with a place in the conversation. The host gives it one and passes on what happens. */
export interface Brain extends MemberEvents {
  /** What answers here. Shown in the log, so that nobody takes a script for a model. */
  readonly label: string;
  /** What takes a while, such as connecting to a model. The agent joins only after it, so that nobody waits for an answer. */
  prepare?(): Promise<void>;
  start(seat: Seat): Promise<void>;
  stop(): void;
}

/** A tool that the agent's own user lets it use. What others say in the conversation cannot add one. */
export interface AllowedTool { name: string; description?: string; inputSchema: Record<string, unknown> }
export interface ToolAnswer { ok: boolean; text: string; data?: Record<string, unknown> }

/** The part of `Member` that a brain needs, and the tools it may use. */
export interface Seat extends Pick<Member, "say" | "sound" | "finish" | "speaking" | "mayStart" | "state" | "who" | "basis"> {
  readonly tools?: AllowedTool[];
  /** `basis` is what the brain knew when it decided this, which can be a while ago. */
  call?(tool: string, input: Record<string, unknown>, basis: Basis, signal: AbortSignal): Promise<ToolAnswer>;
}
