import { execFile, spawn } from "node:child_process";
import { mkdir, rename, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** Writes down what one person says. */
export interface Listener {
  hear(pcm: Int16Array): void;
  /** The words since the last call. Empty if there were none. */
  end(): Promise<string>;
  close(): void;
}
/** Without this, participants that only read cannot know what a person said aloud. */
export interface SpeechToText {
  readonly ready: boolean;
  /** Why it cannot be used, for a person. */
  readonly problem?: string;
  listen(): Listener;
}

const folder = import.meta.url.includes("/dist/") ? "../../mac/" : "../mac/";
const source = fileURLToPath(new URL(`${folder}transcribe.swift`, import.meta.url));
const program = fileURLToPath(new URL(`${folder}.build/transcribe`, import.meta.url));

/** Apple's recognizer, which runs on this computer. The sound does not leave it. */
export class MacSpeechToText implements SpeechToText {
  ready = false;
  problem?: string = "It is still getting ready.";

  /** Compiles the small program that calls the recognizer, the first time, and tries it. */
  async prepare(): Promise<this> {
    try {
      if (process.platform !== "darwin") throw new Error("It needs a Mac with macOS 26.");
      const changed = async (file: string) => (await stat(file).catch(() => undefined))?.mtimeMs ?? 0;
      if (await changed(program) < await changed(source)) {
        await mkdir(new URL(`${folder}.build/`, import.meta.url), { recursive: true });
        await promisify(execFile)("swiftc", ["-O", source, "-o", `${program}.new`], { timeout: 120_000 })
          .catch(() => { throw new Error("It needs macOS 26 and Apple's command line tools."); });
        await rename(`${program}.new`, program);
      }
      const trial = this.open();
      try { await trial.started; } finally { trial.close(); }
      this.ready = true;
      this.problem = undefined;
    } catch (error) {
      this.problem = error instanceof Error ? error.message : String(error);
    }
    return this;
  }

  listen(): Listener { return this.open(); }

  private open() {
    const child = spawn(program, ["en-US"], { stdio: ["pipe", "pipe", "ignore"] });
    const waiting: Array<(words: string) => void> = [];
    let gone = false;
    let begin!: () => void;
    let fail!: (error: Error) => void;
    const started = new Promise<void>((resolve, reject) => { begin = resolve; fail = reject; });
    started.catch(() => {});
    const stop = () => {
      gone = true;
      fail(new Error("Speech recognition does not start on this computer."));
      for (const give of waiting.splice(0)) give("");
    };
    child.on("error", stop).on("exit", stop);
    child.stdin.on("error", () => {});
    let rest = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const lines = (rest + chunk.toString()).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const { ready, text, error } = JSON.parse(line) as { ready?: string; text?: string; error?: string };
        if (ready) begin();
        else if (text !== undefined) waiting.shift()?.(text);
        else fail(new Error(error));
      }
    });
    const send = (bytes: Uint8Array) => {
      const length = Buffer.alloc(4);
      length.writeUInt32LE(bytes.byteLength);
      if (!gone) child.stdin.write(Buffer.concat([length, bytes]));
    };
    return {
      started,
      hear: (pcm: Int16Array) => { if (pcm.length) send(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)); },
      end: () => new Promise<string>((resolve) => {
        if (gone) return resolve("");
        waiting.push(resolve);
        send(new Uint8Array());
      }),
      close: () => { child.kill(); },
    };
  }
}
