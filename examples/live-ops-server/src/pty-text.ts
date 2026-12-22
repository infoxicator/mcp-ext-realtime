/// <reference path="./xterm-headless.d.ts" />
import { Terminal } from "@xterm/headless/lib-headless/xterm-headless.mjs";

// What a person would see in the terminal, as text for the model. A real emulator applies cursor
// movement and redraws, so full-screen programs and line editors read correctly.
export class TerminalScreen {
  private readonly terminal: Terminal;
  /** Characters written but not yet applied to the screen. */
  backlog = 0;

  constructor({ cols, rows }: { cols: number; rows: number }) {
    this.terminal = new Terminal({ cols, rows, scrollback: 200, allowProposedApi: true });
  }

  write(data: string, applied?: () => void): void {
    this.backlog += data.length;
    this.terminal.write(data, () => {
      this.backlog -= data.length;
      applied?.();
    });
  }

  resize({ cols, rows }: { cols: number; rows: number }): void {
    this.write("", () => this.terminal.resize(cols, rows));
  }

  /** The emulator applies writes asynchronously. Await this before reading the screen. */
  flush(): Promise<void> {
    return new Promise((resolve) => this.write("", resolve));
  }

  text(maxLines = 200, maxChars = 24_000): string {
    const buffer = this.terminal.buffer.active;
    const lines = this.lines(0, buffer.length - 1);
    while (lines.at(-1) === "") lines.pop();
    // Full-screen programs keep their headings at the top. Elsewhere the latest lines matter most.
    return buffer.type === "alternate"
      ? lines.join("\n").slice(0, maxChars)
      : lines.slice(-maxLines).join("\n").slice(-maxChars);
  }

  /** The last few lines ending at the cursor. */
  atCursor(count = 3): string {
    const { baseY, cursorY } = this.terminal.buffer.active;
    const row = baseY + cursorY;
    return this.lines(Math.max(0, row - 12), row).slice(-count).join("\n").slice(-500);
  }

  private lines(first: number, last: number): string[] {
    const buffer = this.terminal.buffer.active;
    const lines: string[] = [];
    for (let row = first; row <= last; row++) {
      const line = buffer.getLine(row);
      if (!line) break;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.map((line) => line.trimEnd());
  }
}
