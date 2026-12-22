import type { RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import type { RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import {
  RECEIVED_EVERY, TERMINAL, TerminalServerMessageSchema, type Control, type TerminalHostMessage, type TerminalSize, type TerminalState,
} from "./protocol.js";

export const isTerminal = (source: RealtimeSource): boolean => source.interactions?.includes(TERMINAL) ?? false;

const MAX_INPUT = 16_384;

export interface TerminalViewHandlers {
  onOutput: (bytes: Uint8Array) => void;
  onState?: (state: TerminalState) => void;
  /** Output was lost for good. Clear the screen: what follows does not continue it. */
  onMissing?: () => void;
}

/** What it needs of a connection. An App's view has the same. */
export type TerminalLink = Pick<RealtimeConnection, "sendApp" | "sendBinary" | "onApp" | "onBinary">;

/** The person's side of any terminal that follows the profile. */
export class TerminalView {
  state?: TerminalState;
  /** The position after the last byte received. A new view on a new connection takes it as `since` to continue. */
  position: number;
  private said = 0;
  private readonly stops: Array<() => void>;

  constructor(private readonly link: TerminalLink, { onOutput, onState, onMissing }: TerminalViewHandlers, since?: number) {
    this.position = since ?? 0;
    this.stops = [
      link.onApp((payload) => {
        const message = TerminalServerMessageSchema.safeParse(payload).data;
        if (message?.type === "terminal/state") {
          this.state = message;
          onState?.(message);
        } else if (message) {
          this.position = this.said = message.from;
          if (message.missing) onMissing?.();
        }
      }),
      link.onBinary((bytes) => {
        this.position += bytes.byteLength;
        onOutput(bytes);
        if (this.position - this.said >= RECEIVED_EVERY) this.send({ type: "terminal/received", position: this.said = this.position });
      }),
    ];
    this.send({ type: "terminal/attach", since });
  }

  /** Exactly what the person typed or pasted, and what their terminal answers to a program that asks it something. */
  type(input: Uint8Array | string): void {
    const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
    for (let at = 0; at < bytes.byteLength; at += MAX_INPUT) this.link.sendBinary(bytes.subarray(at, at + MAX_INPUT));
  }

  resize({ cols, rows }: TerminalSize): void {
    this.send({ type: "terminal/resize", cols, rows });
  }

  /** Asks. The server's next state says who has control. */
  setControl(control: Control): void {
    this.send({ type: "terminal/control", control });
  }

  stop(): void {
    for (const stop of this.stops) stop();
  }

  private send(message: TerminalHostMessage) {
    this.link.sendApp(message);
  }
}
