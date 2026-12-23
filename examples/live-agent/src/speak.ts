import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { SOUND_RATE } from "@mcp-realtime/conversation-profile";

/** Text as sound, with a voice of the macOS `say` command. */
export async function speak(text: string, voice?: string): Promise<Int16Array> {
  if (!voice || process.platform !== "darwin") throw new Error("No voice.");
  const directory = await mkdtemp(join(tmpdir(), "live-agent-"));
  try {
    const file = join(directory, "line.wav");
    await promisify(execFile)("say", ["-v", voice, "-o", file, `--data-format=LEI16@${SOUND_RATE}`, "--", text]);
    const wav = await readFile(file);
    const at = wav.indexOf("data") + 8;
    return new Int16Array(wav.buffer.slice(wav.byteOffset + at, wav.byteOffset + at + 2 * Math.floor((wav.length - at) / 2)));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** One short tone for each word. */
export function beeps(text: string, pitch: number): Int16Array {
  const words = text.split(/\s+/).filter(Boolean).length;
  const word = Math.round(SOUND_RATE * 0.33);
  return Int16Array.from({ length: words * word }, (_, i) => {
    const t = (i % word) / word;
    return t > 0.75 ? 0 : 5_000 * Math.sin(Math.PI * t / 0.75) * Math.sin(2 * Math.PI * pitch * i / SOUND_RATE);
  });
}
