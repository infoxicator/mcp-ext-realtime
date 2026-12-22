import type { RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import { TerminalView, type TerminalState } from "@mcp-realtime/terminal-profile";

const LEAVE_KEY = 0x1d; // Ctrl-]
/** What a program may have left on: the second screen, mouse and paste modes, application keys, a hidden cursor, colors. */
const RESET = "\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?1l\x1b>\x1b[?25h\x1b[0m";
const RETRY_MS = [250, 500, 1_000, 2_000, 4_000, 8_000, 8_000, 8_000];

export interface TerminalOptions {
  title: string;
  /** Opens the same source again after the connection was lost. */
  reconnect: () => Promise<RealtimeConnection>;
  /** Back to typing commands. */
  onLeave: (why: string) => void;
}

/** The person's own terminal as a view of a remote one. It follows the terminal profile and knows no server. */
export class PersonsTerminal {
  private view?: TerminalView;
  private state?: TerminalState;
  /** The person's keys go to the program. */
  active = false;
  private wanted = true;
  private clean = false;
  private stopped = false;

  constructor(private connection: RealtimeConnection, private readonly options: TerminalOptions) {
    process.stdout.on("resize", this.fit);
    this.attach();
  }

  /** Goes back in, on a clean screen. */
  enter(): void {
    this.wanted = true;
    if (this.state && !this.state.running) throw new Error("No program is running in this terminal.");
    this.attach();
  }

  /** Raw input from the person's keyboard. */
  input(bytes: Buffer): void {
    const leave = bytes.indexOf(LEAVE_KEY);
    const typed = leave < 0 ? bytes : bytes.subarray(0, leave);
    if (typed.length && this.connection.state === "open") this.view?.type(typed);
    if (leave < 0) return;
    // They stopped typing, so the agent may go on.
    if (this.connection.state === "open") this.view?.setControl("shared");
    this.wanted = false;
    this.view?.stop();
    this.leave('Left the terminal. The program still runs. Type "terminal" to go back.');
  }

  /** Returns false if the connection is gone for good. */
  async recover(): Promise<boolean> {
    if (!this.active) return false;
    const since = this.view?.position;
    this.view?.stop();
    process.stdout.write("\x1b]0;Connection lost. Reconnecting…\x07");
    for (const wait of RETRY_MS) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (!this.wanted || this.stopped) return false;
      const connection = await this.options.reconnect().catch(() => undefined);
      if (!connection) continue;
      this.connection = connection;
      this.attach(since);
      return true;
    }
    this.leave("The connection is lost.");
    return false;
  }

  stop(why = ""): void {
    this.stopped = true;
    this.view?.stop();
    process.stdout.off("resize", this.fit);
    this.leave(why);
  }

  private attach(since?: number) {
    this.view?.stop();
    this.view = new TerminalView(this.connection, {
      onOutput: (bytes) => process.stdout.write(bytes),
      onMissing: () => process.stdout.write("\x1bc"),
      onState: (state) => this.show(state),
    }, since);
    this.clean = since !== undefined;
    this.fit();
  }

  private readonly fit = () => {
    const { columns: cols, rows } = process.stdout;
    if (this.wanted && cols && rows && this.connection.state === "open") this.view?.resize({ cols, rows });
  };

  private show(state: TerminalState) {
    this.state = state;
    if (!state.running) {
      this.leave(state.exitCode === null ? "No program is running in this terminal." : `The program ended with exit code ${state.exitCode}.`);
      return;
    }
    if (!this.wanted) return;
    // The state comes before the output, so the program starts on a clean screen.
    if (!this.clean) process.stdout.write("\x1bc");
    this.clean = true;
    this.active = true;
    process.stdin.setRawMode(true);
    const who = state.control === "person" ? "you have control" : state.control === "agent" ? "the agent has control" : "you and the agent can type";
    process.stdout.write(`\x1b]0;${this.options.title}: ${who}. Ctrl-] for commands\x07`);
  }

  private leave(why: string) {
    if (this.active) {
      this.active = false;
      process.stdin.setRawMode(false);
      process.stdout.write(`${RESET}\r\n\x1b]0;\x07`);
    }
    if (why) this.options.onLeave(why);
  }
}
