import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import type { RealtimeServerConnection, RealtimeSourceHandlers } from "@mcp-realtime/ext-realtime/server";
import { ptyDemos } from "./pty-demos.js";
import { ptyCommandSchema, type PtyCommand, type PtyMessage, type PtyState } from "./pty-protocol.js";
import { AnsiText, TerminalScreen } from "./pty-text.js";

type TerminalSize = Pick<PtyState, "cols" | "rows">;
type Input = Extract<PtyCommand, { type: "pty:input" }>;
type Signal = Extract<PtyCommand, { type: "pty:signal" }>;
type Alert = Extract<PtyMessage, { type: "pty:alert" }>;
type Output = Extract<PtyMessage, { type: "pty:output" }>;

interface Bridge {
  child: ChildProcessWithoutNullStreams;
  done: Promise<void>;
}

const bridgePath = fileURLToPath(new URL("./pty-bridge.py", import.meta.url));

class PtySession {
  private state: PtyState = {
    type: "pty:state", runId: 0, running: false, pid: null, cols: 80, rows: 24,
    cwd: null, exitCode: null, preset: "shell", lastActor: null,
  };
  private terminal = new TerminalScreen(this.state);
  private ansi = new AnsiText();
  private alerts = new Map<Alert["kind"], { key: string; ts: number }>();
  private recentOutput: Output[] = [];
  private recentBytes = 0;
  private bridge: Bridge | undefined;
  private transition: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private cwd: string | undefined;
  private seq = 0;
  startedAt = 0;

  constructor(private readonly connection: RealtimeServerConnection) {
    this.publish(this.state);
  }

  get closed(): boolean {
    return this.closing !== undefined;
  }

  get running(): boolean {
    return this.state.running;
  }

  get id(): string {
    return this.connection.connectionId;
  }

  async screen() {
    await this.terminal.flush();
    return { connectionId: this.id, screen: this.terminal.text(), state: this.state };
  }

  async handle(command: PtyCommand): Promise<void> {
    switch (command.type) {
      case "pty:start":
        await this.start(command, command.preset ?? "shell");
        break;
      case "pty:restart":
        await this.start(this.state, this.state.preset);
        break;
      case "pty:input":
        this.input(command);
        break;
      case "pty:signal":
        this.signal(command);
        break;
      case "pty:resize":
        this.resize(command);
        break;
      case "pty:sync":
        this.publish(this.state);
        for (const output of this.recentOutput) this.publish(output);
        break;
    }
  }

  input({ data, encoding, actor = "human" }: Omit<Input, "type">): void {
    const bytes = Buffer.from(data, encoding ?? "utf8");
    if (encoding && (bytes.length === 0 || bytes.toString("base64") !== data)) {
      throw new Error("Invalid base64 terminal input.");
    }
    this.send({ type: "input", data: bytes.toString("base64") });
    if (this.state.lastActor !== actor) this.setState({ lastActor: actor });
  }

  signal({ signal, actor = "human" }: Omit<Signal, "type">): void {
    this.send({ type: "signal", signal });
    if (this.state.lastActor !== actor) this.setState({ lastActor: actor });
  }

  close(): Promise<void> {
    this.closing ??= (async () => {
      await this.transition?.catch(() => {});
      await this.stopBridge();
      if (this.cwd) await rm(this.cwd, { recursive: true, force: true });
    })();
    return this.closing;
  }

  private publish(message: PtyMessage): void {
    if (this.closed) return;
    if (this.connection.bufferedAmount > 1024 * 1024) {
      void this.connection.end("source_ended");
      return;
    }
    this.connection.sendApp(message);
  }

  private setState(patch: Partial<PtyState>): void {
    this.state = { ...this.state, ...patch };
    this.publish(this.state);
  }

  private send(command: object): void {
    const stdin = this.bridge?.child.stdin;
    if (this.closed || !this.running || !stdin?.writable || stdin.writableEnded) {
      throw new Error("No running terminal. Start a preset first.");
    }
    if (stdin.writableLength > 256 * 1024) throw new Error("Terminal input is busy. Try again shortly.");
    stdin.write(JSON.stringify(command) + "\n");
  }

  private resize({ cols, rows }: TerminalSize): void {
    if (this.state.cols === cols && this.state.rows === rows) return;
    if (this.running) this.send({ type: "resize", cols, rows });
    this.terminal.resize({ cols, rows });
    this.setState({ cols, rows });
  }

  private async start({ cols, rows }: TerminalSize, preset: PtyState["preset"]): Promise<void> {
    if (this.closed) return;
    if (this.transition) throw new Error("The terminal is already switching presets.");
    this.transition = this.launch({ cols, rows }, preset);
    try {
      await this.transition;
    } finally {
      this.transition = undefined;
    }
  }

  private async stopBridge(): Promise<void> {
    const bridge = this.bridge;
    if (!bridge) return;
    // The bridge cleans its entire PTY session before exiting when its control pipe closes.
    bridge.child.stdin.end();
    await bridge.done;
  }

  private async launch(size: TerminalSize, preset: PtyState["preset"]): Promise<void> {
    await this.stopBridge();
    if (this.closed) return;
    this.startedAt = Date.now();
    this.terminal = new TerminalScreen(size);
    this.ansi = new AnsiText();
    this.alerts.clear();
    this.recentOutput = [];
    this.recentBytes = 0;
    this.setState({ ...size, preset, runId: this.state.runId + 1, pid: null, exitCode: null, lastActor: null });

    if (!this.cwd) {
      this.cwd = await mkdtemp(join(tmpdir(), "live-ops-pty-"));
      const cwd = this.cwd;
      await Promise.all(Object.entries(ptyDemos).map(([name, script]) => writeFile(join(cwd, name + ".mjs"), script)));
    }
    if (this.closed) return;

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
          if (!this.closed && (this.state.cols !== cols || this.state.rows !== rows)) {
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
    const plain = this.ansi.strip(data);
    const output: Output = {
      type: "pty:output", data, plain, seq: ++this.seq, ts: Date.now(),
      bytes: raw.equals(Buffer.from(data)) ? undefined : raw.toString("base64"),
    };
    const cost = (data.length + plain.length + (output.bytes?.length ?? 0)) * 2 + 96;
    this.recentBytes += cost;
    this.recentOutput.push(output);
    while (this.recentBytes > 128 * 1024 && this.recentOutput.length > 1) {
      const oldest = this.recentOutput.shift()!;
      this.recentBytes -= (oldest.data.length + oldest.plain.length + (oldest.bytes?.length ?? 0)) * 2 + 96;
    }
    this.publish(output);
    const terminal = this.terminal;
    terminal.write(data, () => this.detectAlerts(terminal.atCursor()));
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

  constructor(private readonly authorize: () => boolean) {}

  readonly handlers: RealtimeSourceHandlers = {
    authorize: () => this.authorize(),
    onConnect: (connection) => {
      if (this.stopped) {
        void connection.end("source_ended");
        return;
      }
      this.sessions.set(connection.connectionId, new PtySession(connection));
    },
    onApp: async (connection, payload) => {
      const session = this.sessions.get(connection.connectionId);
      if (!session || session.closed) return;
      const decoded = ptyCommandSchema.safeParse(payload);
      try {
        if (!decoded.success) throw new Error("Unknown PTY command or invalid fields.");
        await session.handle(decoded.data);
      } catch (error) {
        connection.sendApp({ type: "pty:error", message: error instanceof Error ? error.message : String(error) } satisfies PtyMessage);
      }
    },
    onClose: async ({ connectionId }) => {
      try {
        await this.sessions.get(connectionId)?.close();
      } finally {
        this.sessions.delete(connectionId);
      }
    },
  };

  select(connectionId?: string, forWrite = false): PtySession {
    if (connectionId) {
      const session = this.sessions.get(connectionId);
      if (session && !session.closed) return session;
      throw new Error("No open PTY source has that session ID.");
    }
    const sessions = [...this.sessions.values()].filter((session) => !session.closed);
    const running = sessions.filter((session) => session.running);
    if (forWrite && running.length > 1) throw new Error("Several terminals are running. Specify a session ID.");
    const latest = (running.length ? running : sessions).sort((a, b) => b.startedAt - a.startedAt)[0];
    if (!latest) throw new Error("Open an ops-pty source first.");
    return latest;
  }

  async close(): Promise<void> {
    this.stopped = true;
    await Promise.all([...this.sessions.values()].map((session) => session.close()));
  }
}
