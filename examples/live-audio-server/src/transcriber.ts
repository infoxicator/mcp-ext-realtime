import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { wav } from "./audio.js";
import { SPEECH_RATE } from "./speech.js";

/** Turns 16 kHz speech into words. */
export type Transcribe = (samples: Int16Array, signal: AbortSignal) => Promise<string>;

const run = promisify(execFile);

/**
 * Runs a local program on a WAV file and reads the words it prints. `command` is the program and its
 * arguments; the file's path is added at the end. The file is deleted at once.
 */
export function commandTranscriber([program, ...args]: string[]): Transcribe {
  return async (samples, signal) => {
    const folder = await mkdtemp(join(tmpdir(), "mcp-live-audio-"));
    try {
      const file = join(folder, "speech.wav");
      await writeFile(file, wav(samples, SPEECH_RATE), { mode: 0o600 });
      const { stdout } = await run(program, [...args, file], { signal, timeout: 30_000 });
      return stdout.replace(/\s+/g, " ").trim();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
}

/** LIVE_AUDIO_TRANSCRIBE is a JSON array, such as ["whisper-cli", "-m", "ggml-tiny.en.bin", "-nt", "-np", "-f"]. */
export function transcriberFromEnv(value = process.env.LIVE_AUDIO_TRANSCRIBE): Transcribe | undefined {
  return value ? commandTranscriber(z.array(z.string()).min(1).parse(JSON.parse(value))) : undefined;
}
