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

// A text transcript for the model. The raw stream remains available for full terminal rendering.
export class TerminalTranscript {
  private lines: string[] = [];
  private line = "";
  private cursor = 0;

  append(data: string): void {
    for (const char of data) {
      if (char === "\n") {
        this.lines.push(this.line);
        if (this.lines.length > 200) this.lines.shift();
        this.line = "";
        this.cursor = 0;
      } else if (char === "\r") {
        this.cursor = 0;
      } else if (char === "\b") {
        this.cursor = Math.max(0, this.cursor - 1);
      } else if (this.cursor < 4_096) {
        const end = this.cursor + char.length;
        this.line = this.line.slice(0, this.cursor) + char + this.line.slice(end);
        this.cursor = end;
      }
    }
  }

  tail(maxLines = 200, maxChars = 24_000): string {
    return [...this.lines.slice(1 - maxLines), this.line].join("\n").slice(-maxChars);
  }
}
