import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { MAX_AHEAD, TerminalHostMessageSchema, type Control, type TerminalSize, type TerminalState } from "./protocol.js";
import { isReply, withoutQueries } from "./queries.js";

export interface TerminalProgram {
  /** Type into it. Throw if nothing is running. */
  write(bytes: Uint8Array): void;
  resize?(size: TerminalSize): void;
}

export interface SharedTerminalOptions {
  size?: TerminalSize;
  /** How much output a host can catch up on. Default: 256 KB. */
  keepBytes?: number;
  /** How long a person who is gone keeps control, so that a lost connection does not hand over a half-typed line. Default: 15 s. */
  keepControlMs?: number;
  /** After a change of state. */
  onChange?: () => void;
  onError?: (connection: RealtimeServerConnection, error: Error) => void;
}

/** A view that takes nothing for this long is ended, so that it can't stop the program for everyone. */
const STUCK_MS = 10_000;

/**
 * One terminal that several live views and an agent's tools use. The views follow the profile. The agent's
 * tools are the server's own: they call `requireAgent`, which refuses while a person has control.
 */
export class SharedTerminal {
  state: TerminalState;
  /** How far each view has shown the output. */
  private readonly views = new Map<RealtimeServerConnection, number>();
  /** The one view whose terminal answers the program's questions. */
  private main?: RealtimeServerConnection;
  private kept: Uint8Array[] = [];
  private keptBytes = 0;
  /** Position after the last byte. */
  private position = 0;
  private handBack?: ReturnType<typeof setTimeout>;
  private draining?: Promise<void>;

  constructor(private readonly program: TerminalProgram, private readonly options: SharedTerminalOptions = {}) {
    this.state = { type: "terminal/state", cols: 80, rows: 24, ...options.size, running: false, exitCode: null, control: "shared" };
  }

  /** Returns false for a message that is not part of the profile, so that the server can look at it. */
  receive(connection: RealtimeServerConnection, payload: unknown): boolean {
    const message = TerminalHostMessageSchema.safeParse(payload).data;
    if (!message) return false;
    if (message.type === "terminal/attach") this.attach(connection, message.since);
    else if (message.type === "terminal/received") {
      const before = this.views.get(connection);
      if (before !== undefined && message.position <= this.position) this.views.set(connection, Math.max(before, message.position));
    } else if (message.type === "terminal/control") this.update({ control: message.control });
    else this.attempt(connection, () => this.resize(message));
    return true;
  }

  /** A key takes control, so that the agent can't type into the middle of the person's line. */
  receiveBytes(connection: RealtimeServerConnection, bytes: Uint8Array): void {
    const reply = isReply(bytes);
    // Every view's terminal answers a question, but the program expects one answer.
    if (reply && connection !== this.main) return;
    this.attempt(connection, () => {
      this.program.write(bytes);
      if (reply) return;
      if (this.views.has(connection)) this.main = connection;
      if (this.state.control !== "person") this.update({ control: "person" });
    });
  }

  detach(connection: RealtimeServerConnection): void {
    if (!this.views.delete(connection)) return;
    if (this.main === connection) this.main = this.views.keys().next().value;
    if (this.views.size || this.state.control !== "person") return;
    this.handBack = setTimeout(() => this.update({ control: "shared" }), this.options.keepControlMs ?? 15_000);
    this.handBack.unref?.();
  }

  /** Call before each thing the agent does. */
  requireAgent(): void {
    if (this.state.control === "person") {
      throw new Error("A person has control of this terminal. Wait until they hand it back, then read the screen again.");
    }
  }

  output(bytes: Uint8Array): void {
    if (!bytes.byteLength) return;
    const copy = new Uint8Array(bytes);
    this.position += copy.byteLength;
    this.keptBytes += copy.byteLength;
    this.kept.push(copy);
    while (this.keptBytes > (this.options.keepBytes ?? 256 * 1024) && this.kept.length > 1) this.keptBytes -= this.kept.shift()!.byteLength;
    for (const view of this.views.keys()) view.sendBinary(copy);
  }

  /** A view can't keep up. Read no more of the program's output until `drained`, so that Ctrl-C stays quick. */
  get busy(): boolean {
    return [...this.views.values()].some((shown) => this.position - shown > MAX_AHEAD);
  }

  drained(): Promise<void> {
    return this.draining ??= (async () => {
      const progress = new Map<RealtimeServerConnection, { shown: number; at: number }>();
      while (this.busy) {
        for (const [view, shown] of this.views) {
          const last = progress.get(view);
          if (!last || shown > last.shown || this.position - shown <= MAX_AHEAD) progress.set(view, { shown, at: Date.now() });
          else if (Date.now() - last.at > STUCK_MS) {
            this.detach(view);
            void view.end("source_ended");
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      this.draining = undefined;
    })();
  }

  /** A new program. It starts on an empty screen, and nobody has taken control of it yet. */
  started(): void {
    this.kept = [];
    this.keptBytes = 0;
    if (this.position) this.output(new TextEncoder().encode("\x1bc"));
    this.update({ running: true, exitCode: null, control: "shared" });
  }

  ended(exitCode: number | null): void {
    this.update({ running: false, exitCode, control: "shared" });
  }

  resize({ cols, rows }: TerminalSize): void {
    if (cols === this.state.cols && rows === this.state.rows) return;
    this.program.resize?.({ cols, rows });
    this.update({ cols, rows });
  }

  private attach(connection: RealtimeServerConnection, since?: number): void {
    const oldest = this.position - this.keptBytes;
    const known = since !== undefined && since >= oldest && since <= this.position;
    const from = known ? since : oldest;
    connection.sendApp({ type: "terminal/replay", from, missing: since === undefined ? oldest > 0 : !known });
    connection.sendApp(this.state);
    const missed = Buffer.concat(this.kept).subarray(from - oldest);
    if (missed.byteLength) connection.sendBinary(withoutQueries(missed));
    this.views.set(connection, from);
    this.main ??= connection;
    clearTimeout(this.handBack);
  }

  private update(patch: Partial<TerminalState>): void {
    clearTimeout(this.handBack);
    this.state = { ...this.state, ...patch };
    for (const view of this.views.keys()) view.sendApp(this.state);
    this.options.onChange?.();
  }

  private attempt(connection: RealtimeServerConnection, action: () => void): void {
    try {
      action();
    } catch (error) {
      this.options.onError?.(connection, error as Error);
    }
  }
}
