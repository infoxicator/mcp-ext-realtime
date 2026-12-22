import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { displayName, RecentChanges, type Actor } from "@mcp-realtime/demo-state";
import type { RealtimeServerConnection, RealtimeSourceHandlers } from "@mcp-realtime/ext-realtime/server";
import { ptyDemos } from "./pty-demos.js";
import { ptyCommandSchema, type PtyCommand, type PtyMessage, type PtyPreset, type PtyState } from "./pty-protocol.js";
import { TerminalScreen } from "./pty-text.js";

type TerminalSize = Pick<PtyState, "cols" | "rows">;
type Signal = Extract<PtyCommand, { type: "pty:signal" }>["signal"];
type Alert = Extract<PtyMessage, { type: "pty:alert" }>;
type Output = Extract<PtyMessage, { type: "pty:output" }>;

interface Bridge {
  child: ChildProcessWithoutNullStreams;
  done: Promise<void>;
}

const bridgePath = fileURLToPath(new URL("./pty-bridge.py", import.meta.url));
/** A terminal that no live view shows ends after this long without use. */
const IDLE_MS = 10 * 60_000;

const notStarted = "Your terminal has not been started.\n\nRecent changes: none.";

/** One caller's terminal. Their live views share it, and their tools use it with or without a live view. */
class PtySession {
  private state: PtyState = {
    type: "pty:state", runId: 0, running: false, pid: null, cols: 80, rows: 24,
    cwd: null, exitCode: null, preset: "shell", lastActor: null,
  };
  private readonly connections = new Map<string, RealtimeServerConnection>();
  private readonly changes: RecentChanges;
  private terminal = new TerminalScreen(this.state);
  private alerts = new Map<Alert["kind"], { key: string; ts: number }>();
  private recentOutput: Output[] = [];
  private recentBytes = 0;
  private bridge: Bridge | undefined;
  /** Starts and stops run one after another. */
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;
  private startedFromLiveView = false;
  private cwd: string | undefined;
  private seq = 0;
  private outputAt = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly caller: string, private readonly onChange: () => void) {
    this.changes = new RecentChanges(onChange);
  }

  attach(connection: RealtimeServerConnection): void {
    this.connections.set(connection.connectionId, connection);
    clearTimeout(this.idle);
    connection.sendApp(this.state);
  }

  async detach(connectionId: string): Promise<void> {
    this.connections.delete(connectionId);
    if (this.connections.size) return;
    // A person who closes their terminal expects it to end. A model's terminal has no window to close.
    if (this.startedFromLiveView) await this.halt();
    else this.keepAwhile();
  }

  /** The state for a model: the screen as a person sees it, not the bytes that drew it. */
  describe(): string {
    const { runId, preset, running, exitCode } = this.state;
    if (!runId) return notStarted;
    // Program output is untrusted, so each line is marked as part of the screen.
    const lines = this.terminal.text(40, 4_000).split("\n").map((line) => `  | ${line.slice(0, 300)}`);
    return [
      `Your terminal, run ${runId}: ${preset}, ${running ? "running" : exitCode === null ? "starting" : `ended with exit code ${exitCode}`}.`,
      "Its screen:", ...lines,
      "",
      this.changes.describe(),
    ].join("\n");
  }

  /** The whole screen with recent scrollback, for a tool. */
  async read() {
    this.keepAwhile();
    await this.terminal.flush();
    const { runId, preset, running, exitCode, pid, cols, rows, cwd } = this.state;
    return { runId, preset, running, exitCode, pid, cols, rows, cwd, screen: this.terminal.text() };
  }

  /** Waits until the program has answered: it wrote something and is quiet, it ended, or it keeps writing. */
  async settle(patienceMs = 600): Promise<void> {
    const start = Date.now();
    while (this.state.running) {
      const now = Date.now();
      const answered = this.outputAt >= start && now - this.outputAt >= 200;
      if (answered || now - start >= (this.outputAt >= start ? 1_500 : patienceMs)) return;
      await delay(25);
    }
  }

  async handle(connection: RealtimeServerConnection, command: PtyCommand): Promise<void> {
    const actor: Actor = { caller: this.caller, via: "live view" };
    switch (command.type) {
      case "pty:start":
        await this.start(actor, command.preset ?? "shell", command);
        break;
      case "pty:restart":
        await this.start(actor, this.state.preset);
        break;
      case "pty:input": {
        const { data, encoding } = command;
        const bytes = Buffer.from(data, encoding ?? "utf8");
        if (encoding && (bytes.length === 0 || bytes.toString("base64") !== data)) throw new Error("Invalid base64 terminal input.");
        this.input(actor, bytes);
        break;
      }
      case "pty:signal":
        this.signal(actor, command.signal);
        break;
      case "pty:resize":
        this.resize(command);
        break;
      case "pty:sync":
        connection.sendApp(this.state);
        for (const output of this.recentOutput) connection.sendApp(output);
        break;
    }
  }

  start(actor: Actor, preset: PtyPreset, size: TerminalSize = this.state): Promise<void> {
    const { cols, rows } = size;
    return this.inTurn(async () => {
      // A person may replace their program. A tool may not, because it can't know what the person would lose.
      if (actor.via === "tool") this.requireIdle();
      await this.stopBridge();
      if (this.disposed) return;
      this.startedFromLiveView = actor.via === "live view";
      this.changes.add(actor, `started ${preset}`);
      await this.launch({ cols, rows }, preset);
      this.keepAwhile();
    });
  }

  /** A tool passes the run it saw. The person may have started another program since. */
  requireRun(runId: number): void {
    const { runId: now, running, exitCode, preset } = this.state;
    if (!now) throw new Error("Your terminal has not been started. Use pty_start.");
    if (runId !== now) throw new Error(`Run ${runId} is over. Your terminal is at run ${now}, ${preset}.`);
    if (!running) throw new Error(`Run ${now} ended with exit code ${exitCode}.`);
  }

  private requireIdle(): void {
    if (this.state.running) throw new Error(`Run ${this.state.runId}, ${this.state.preset}, is still running. Use it, or end it with pty_stop.`);
  }

  /** Applies the output so far to the screen, so that the next check sees it. */
  flush(): Promise<void> {
    return this.terminal.flush();
  }

  requireText(expected: string): void {
    const line = this.terminal.atCursor(1);
    if (!line.includes(expected)) throw new Error(`The line with the cursor now reads ${JSON.stringify(line)}.`);
  }

  input(actor: Actor, bytes: Buffer): void {
    this.send({ type: "input", data: bytes.toString("base64") });
    // Not what was typed: it can be a password, which the program does not show either.
    this.used(actor, "typed in the terminal", "typed");
  }

  signal(actor: Actor, signal: Signal): void {
    this.send({ type: "signal", signal });
    this.used(actor, `sent ${signal}`);
  }

  async stop(actor: Actor): Promise<void> {
    this.changes.add(actor, `ended ${this.state.preset}`);
    await this.halt();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.idle);
    this.changes.close();
    await this.halt();
  }

  private inTurn(action: () => Promise<void>): Promise<void> {
    const result = this.queue.then(action);
    this.queue = result.catch(() => {});
    return result;
  }

  private halt(): Promise<void> {
    return this.inTurn(async () => {
      clearTimeout(this.idle);
      await this.stopBridge();
      if (this.cwd) await rm(this.cwd, { recursive: true, force: true });
      this.cwd = undefined;
    });
  }

  private keepAwhile(): void {
    clearTimeout(this.idle);
    if (this.disposed || this.connections.size || !this.state.running) return;
    this.idle = setTimeout(() => void this.halt(), IDLE_MS).unref();
  }

  private used(actor: Actor, what: string, mergeKey?: string): void {
    this.keepAwhile();
    this.changes.add(actor, what, mergeKey);
    const { lastActor } = this.state;
    if (lastActor?.via === actor.via) this.onChange();
    else this.setState({ lastActor: { name: displayName(actor.caller), via: actor.via } });
  }

  private publish(message: PtyMessage): void {
    for (const connection of this.connections.values()) {
      if (connection.bufferedAmount > 1024 * 1024) void connection.end("source_ended");
      else connection.sendApp(message);
    }
  }

  private setState(patch: Partial<PtyState>): void {
    this.state = { ...this.state, ...patch };
    this.publish(this.state);
    this.onChange();
  }

  private send(command: object): void {
    const stdin = this.bridge?.child.stdin;
    if (!this.state.running || !stdin?.writable || stdin.writableEnded) {
      throw new Error("No running terminal. Start a preset first.");
    }
    if (stdin.writableLength > 256 * 1024) throw new Error("Terminal input is busy. Try again shortly.");
    stdin.write(JSON.stringify(command) + "\n");
  }

  private resize({ cols, rows }: TerminalSize): void {
    if (this.state.cols === cols && this.state.rows === rows) return;
    if (this.state.running) this.send({ type: "resize", cols, rows });
    this.terminal.resize({ cols, rows });
    this.setState({ cols, rows });
  }

  private async stopBridge(): Promise<void> {
    const bridge = this.bridge;
    if (!bridge) return;
    // The bridge cleans its entire PTY session before exiting when its control pipe closes.
    bridge.child.stdin.end();
    await bridge.done;
  }

  private async launch(size: TerminalSize, preset: PtyState["preset"]): Promise<void> {
    this.terminal = new TerminalScreen(size);
    this.alerts.clear();
    this.recentOutput = [];
    this.recentBytes = 0;
    this.setState({ ...size, preset, runId: this.state.runId + 1, pid: null, exitCode: null, lastActor: null });

    if (!this.cwd) {
      this.cwd = await mkdtemp(join(tmpdir(), "live-ops-pty-"));
      const cwd = this.cwd;
      await Promise.all(Object.entries(ptyDemos).map(([name, script]) => writeFile(join(cwd, name + ".mjs"), script)));
    }
    if (this.disposed) return;

    const program = preset === "shell"
      ? ["/bin/bash", "--noprofile", "--norc", "-i"]
      : [process.execPath, join(this.cwd, preset + ".mjs")];
    const path = [dirname(process.execPath), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
    const { cols, rows } = this.state;
    const child = spawn("python3", ["-I", bridgePath, String(cols), String(rows), ...program], {
      cwd: this.cwd,
      env: {
        PATH: path.join(delimiter), HOME: this.cwd, TMPDIR: this.cwd,
        TERM: "xterm-256color", LANG: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
        PS1: "live-ops:\\W\\$ ", HISTFILE: "/dev/null", BASH_SILENCE_DEPRECATION_WARNING: "1",
      },
    });
    let started: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const decoder = new StringDecoder("utf8");
    let pending = Buffer.alloc(0);
    let exitCode: number | null = null;
    const done = new Promise<void>((resolve) => {
      child.once("close", async (code) => {
        // Report alerts from the final output before the exit state.
        await this.terminal.flush();
        this.bridge = undefined;
        this.setState({ running: false, exitCode: exitCode ?? code });
        started?.();
        resolve();
      });
    });
    this.bridge = { child, done };
    const error = (message: string) => this.publish({ type: "pty:error", message });
    child.on("error", (cause) => error(`Could not start python3 PTY bridge: ${cause.message}`));
    child.stdin.on("error", (cause: NodeJS.ErrnoException) => {
      if (cause.code !== "EPIPE" && cause.code !== "ERR_STREAM_DESTROYED") error(cause.message);
    });
    child.stderr.setEncoding("utf8").on("data", (message: string) => error(message.trim()));
    child.stdout.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5) {
        const size = pending.readUInt32BE(1);
        if (pending.length < size + 5) break;
        const kind = pending[0];
        const frame = pending.subarray(5, size + 5);
        pending = pending.subarray(size + 5);
        if (kind === 1) {
          this.setState({ running: true, pid: Number(frame), cwd: this.cwd! });
          if ((this.state.cols !== cols || this.state.rows !== rows)) {
            this.send({ type: "resize", cols: this.state.cols, rows: this.state.rows });
          }
          started?.();
        } else if (kind === 2) {
          this.output(decoder.write(frame), frame);
        } else if (kind === 3) {
          exitCode = Number(frame);
          const remainder = decoder.end();
          if (remainder) this.output(remainder, Buffer.alloc(0));
        } else if (kind === 4) {
          error(frame.toString("utf8"));
        }
      }
      if (this.terminal.backlog > 1024 * 1024 && !child.stdout.isPaused()) {
        child.stdout.pause();
        void this.terminal.flush().then(() => child.stdout.resume());
      }
    });
    await ready;
  }

  private output(data: string, raw: Buffer): void {
    this.outputAt = Date.now();
    const output: Output = {
      type: "pty:output", data, seq: ++this.seq, ts: Date.now(),
      bytes: raw.equals(Buffer.from(data)) ? undefined : raw.toString("base64"),
    };
    const cost = (data.length + (output.bytes?.length ?? 0)) * 2 + 96;
    this.recentBytes += cost;
    this.recentOutput.push(output);
    while (this.recentBytes > 128 * 1024 && this.recentOutput.length > 1) {
      const oldest = this.recentOutput.shift()!;
      this.recentBytes -= (oldest.data.length + (oldest.bytes?.length ?? 0)) * 2 + 96;
    }
    this.publish(output);
    const terminal = this.terminal;
    terminal.write(data, () => {
      this.detectAlerts(terminal.atCursor());
      this.onChange();
    });
  }

  private detectAlerts(recent: string): void {
    const alerts = [
      { kind: "prompt", match: recent.match(/[^\n]*[[(](?:y\s*\/\s*n|yes\s*\/\s*no)[\])][ \t]*$/i) },
      { kind: "runaway", match: recent.match(/^\s*RUNAWAY(?: FAULT)?\b[^\n]*/im) },
      { kind: "error", match: recent.match(/^\s*(?:fatal\b|\w*error:|\w*exception:|FAULT:)\s*[^\n]*/im) },
    ] as const;
    for (const { kind, match } of alerts) {
      if (!match) continue;
      const message = match[0].trim();
      const key = message.replace(/\d+/g, "#");
      const ts = Date.now();
      const last = this.alerts.get(kind);
      if (last?.key === key && ts - last.ts < 3_000) continue;
      this.alerts.set(kind, { key, ts });
      this.publish({ type: "pty:alert", kind, message, runId: this.state.runId, ts });
    }
  }
}

export class PtySessionManager {
  private readonly sessions = new Map<string, PtySession>();
  private stopped = false;

  /** `onChange` runs after each change to what `of(caller).describe()` says. */
  constructor(private readonly onChange: () => void) {}

  /** Callers only ever get their own terminal. */
  of(caller: string): PtySession {
    if (this.stopped) throw new Error("The server is shutting down.");
    let session = this.sessions.get(caller);
    if (!session) this.sessions.set(caller, session = new PtySession(caller, this.onChange));
    return session;
  }

  describe(caller: string): string {
    return this.sessions.get(caller)?.describe() ?? notStarted;
  }

  readonly handlers: RealtimeSourceHandlers = {
    describeState: ({ caller }) => [{ type: "text", text: this.describe(caller) }],
    onConnect: (connection) => this.of(connection.caller).attach(connection),
    onApp: async (connection, payload) => {
      const decoded = ptyCommandSchema.safeParse(payload);
      try {
        if (!decoded.success) throw new Error("Unknown PTY command or invalid fields.");
        await this.of(connection.caller).handle(connection, decoded.data);
      } catch (error) {
        connection.sendApp({ type: "pty:error", message: error instanceof Error ? error.message : String(error) } satisfies PtyMessage);
      }
    },
    onClose: ({ caller, connectionId }) => this.sessions.get(caller)?.detach(connectionId),
  };

  async close(): Promise<void> {
    this.stopped = true;
    await Promise.all([...this.sessions.values()].map((session) => session.dispose()));
  }
}
