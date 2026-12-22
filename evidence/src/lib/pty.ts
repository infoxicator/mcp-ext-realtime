import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const bridge = fileURLToPath(new URL("../../../examples/live-ops-server/src/pty-bridge.py", import.meta.url));

export interface Pty {
  write: (bytes: Uint8Array | string) => void;
  resize: (size: { cols: number; rows: number }) => void;
  pause: () => void;
  resume: () => void;
  /** Ends the program and everything it started. */
  stop: () => Promise<void>;
}

/** A program in a real pseudo-terminal. */
export function openPty(command: string[], options: {
  cols?: number; rows?: number; cwd?: string; env?: Record<string, string>;
  onOutput: (bytes: Uint8Array) => void; onExit: (code: number) => void;
}): Pty {
  const { cols = 80, rows = 24, cwd, env = {}, onOutput, onExit } = options;
  const child = spawn("python3", ["-I", bridge, String(cols), String(rows), ...command], {
    cwd, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, TERM: "xterm-256color", LANG: "en_US.UTF-8", ...env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let pending: Buffer = Buffer.alloc(0);
  child.stdout.on("data", (chunk: Buffer) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let at = 0;
    while (pending.length - at >= 5) {
      const end = at + 5 + pending.readUInt32BE(at + 1);
      if (pending.length < end) break;
      const kind = pending[at];
      const data = pending.subarray(at + 5, end);
      at = end;
      if (kind === 2) onOutput(data);
      else if (kind === 3) onExit(Number(data));
    }
    pending = pending.subarray(at);
  });
  child.stdin.on("error", () => {});
  const send = (message: object) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`); };
  return {
    write: (bytes) => send({ type: "input", data: Buffer.from(bytes as string).toString("base64") }),
    resize: ({ cols, rows }) => send({ type: "resize", cols, rows }),
    pause: () => child.stdout.pause(),
    resume: () => child.stdout.resume(),
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("close", () => resolve());
      child.stdout.resume();
      child.stdin.end();
    }),
  };
}
