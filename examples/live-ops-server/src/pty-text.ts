/// <reference path="./xterm-headless.d.ts" />
import { Terminal } from "@xterm/headless/lib-headless/xterm-headless.mjs";

// Escape sequences can span PTY reads. Keep parser state across chunks, including OSC and DCS strings.
export class AnsiText {
  private state: "text" | "escape" | "intermediate" | "csi" | "osc" | "string" | "string-escape" = "text";

  strip(data: string): string {
    let plain = "";
    for (const char of data) {
      switch (this.state) {
        case "text":
          if (char === "\x1b") this.state = "escape";
          else if (char === "\x9b") this.state = "csi";
          else if (char === "\x9d") this.state = "osc";
          else if ("\x90\x98\x9e\x9f".includes(char)) this.state = "string";
          else if (char >= " " && (char < "\x7f" || char > "\x9f") || "\r\n\t\b".includes(char)) plain += char;
          break;
        case "escape":
          if (char === "[") this.state = "csi";
          else if (char === "]") this.state = "osc";
          else if ("PX^_".includes(char)) this.state = "string";
          else this.state = char >= " " && char <= "/" ? "intermediate" : "text";
          break;
        case "intermediate":
        case "csi":
          if (char === "\x1b") this.state = "escape";
          else if (char >= (this.state === "csi" ? "@" : "0") && char <= "~") this.state = "text";
          break;
        case "osc":
        case "string":
          if (char === "\x9c" || (this.state === "osc" && char === "\x07")) this.state = "text";
          else if (char === "\x1b") this.state = "string-escape";
          break;
        case "string-escape":
          this.state = char === "\\" ? "text" : "escape";
          break;
      }
    }
    return plain;
  }
}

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
  atCursor(): string {
    const { baseY, cursorY } = this.terminal.buffer.active;
    const row = baseY + cursorY;
    return this.lines(Math.max(0, row - 12), row).slice(-3).join("\n").slice(-500);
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
