import { REFUSALS, type Conversation } from "@mcp-realtime/conversation-profile/server";
import type { Basis } from "@mcp-realtime/conversation-profile";
import type { ServiceView } from "./room-protocol.js";

export const VERSIONS = ["4.2", "4.1", "4.0"];
const KEEP = 5;

/** The thing that agents and the person can act on. It is made up: changing its version changes a word in memory. */
export class Payments {
  private version = VERSIONS[0]!;
  private actions: ServiceView["actions"] = [];

  constructor(private readonly conversation: Conversation, private readonly waitMs: number, private readonly onChange: () => void) {}

  view(): ServiceView {
    return { version: this.version, versions: VERSIONS, waitMs: this.waitMs, actions: this.actions };
  }

  /** Others can object for `waitMs`. Whether it may happen is up to the conversation, at the moment it would. */
  async install(id: number, version: string, basis: Basis, signal?: AbortSignal): Promise<{ done: boolean; reason?: string; text: string }> {
    const by = this.conversation.participants.find((participant) => participant.id === id)?.name ?? "Someone";
    const action: ServiceView["actions"][number] = { by, version, state: "waiting" };
    const waiting = this.conversation.attempt(id, basis, { waitMs: this.waitMs, signal, commit: () => { this.version = version; } });
    // A refusal that is already certain has never waited.
    const early = await Promise.race([waiting, new Promise<undefined>((resolve) => setTimeout(resolve, 0))]);
    if (!early) this.show(action);
    const attempt = early ?? await waiting;
    if (attempt.done) action.state = "done";
    else Object.assign(action, { state: "stopped", reason: attempt.reason });
    this.show(action);
    if (attempt.done) return { done: true, text: `Done. The payment service now runs ${version}. This is a simulation.` };
    return { done: false, reason: attempt.reason, text: `Not done, the payment service still runs ${this.version}. ${REFUSALS[attempt.reason]}.` };
  }

  private show(action: ServiceView["actions"][number]) {
    if (!this.actions.includes(action)) this.actions = [...this.actions, action].slice(-KEEP);
    this.onChange();
  }

  reset(): void {
    this.version = VERSIONS[0]!;
    this.actions = [];
  }

  describe(): string {
    const last = this.actions.at(-1);
    return `The simulated payment service runs ${this.version}.${last ? ` Last action: ${last.by} chose ${last.version}, ${
      last.state === "stopped" ? `which did not happen (${last.reason})` : last.state === "done" ? "done" : "which happens in a moment"}.` : ""}`;
  }
}
