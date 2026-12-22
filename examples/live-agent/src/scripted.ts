import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { SOUND_RATE, type Cut, type Participant, type Said } from "@mcp-realtime/conversation-profile";
import { z } from "zod";
import type { Brain, Seat } from "./brain.js";
import { Player } from "./sound.js";

export const ScriptSchema = z.object({
  /** A voice of the macOS `say` command. Elsewhere the agent beeps once for each word. */
  voice: z.string().optional(),
  pitch: z.number().default(300),
  /** Without sound: how long one word takes. */
  msPerWord: z.number().default(60),
  /** Between the end of a turn and an answer to it. */
  thinkMs: z.number().default(300),
  lines: z.array(z.object({
    /** What someone else says that makes this agent speak. Also matched while they are still speaking. */
    when: z.string(),
    from: z.enum(["person", "agent"]).optional(),
    say: z.string(),
    /** Do not wait for the end of their turn. */
    interrupt: z.boolean().optional(),
  })),
});
export type Script = z.input<typeof ScriptSchema>;
type Line = z.infer<typeof ScriptSchema>["lines"][number];

/** Follows a script. It shows how agents share a conversation, and nothing about how well a model would do it. */
export class ScriptedBrain implements Brain {
  readonly label = "scripted";
  private readonly script: z.infer<typeof ScriptSchema>;
  private seat!: Seat;
  private readonly used = new Set<Line>();
  private readonly heard = new Map<number, string>();
  private readonly voices = new Map<Line, Int16Array>();
  private waiting?: Line;
  private timer?: ReturnType<typeof setTimeout>;
  private saying?: ReturnType<typeof setInterval>;
  private readonly player = new Player({
    words: (text) => this.seat.say(text), sound: (frame) => this.seat.sound(frame), end: () => this.seat.finish(),
  });

  constructor(script: Script, private readonly sound: boolean) { this.script = ScriptSchema.parse(script); }

  async start(seat: Seat) {
    this.seat = seat;
    if (this.sound) {
      await Promise.all(this.script.lines.map(async (line) => {
        this.voices.set(line, await speak(line.say, this.script.voice).catch(() => beeps(line.say, this.script.pitch)));
      }));
    }
  }

  onSaid({ from, at, delta, done }: Said, who?: Participant) {
    const text = at === 0 ? delta : (this.heard.get(from) ?? "") + delta;
    this.heard.set(from, text);
    const line = this.script.lines.find((line) => !this.used.has(line) && (line.interrupt || done)
      && (!line.from || line.from === who?.kind) && new RegExp(line.when, "i").test(text));
    if (line) this.plan(line, line.interrupt ? 0 : this.script.thinkMs);
  }
  onState() { if (this.waiting && !this.timer && this.seat.mayStart) this.plan(this.waiting, this.script.thinkMs); }
  onStopped({ reason, at }: Cut) {
    clearInterval(this.saying);
    this.saying = undefined;
    this.player.clear();
    // It never started: someone else was first, or agents may not speak now. Say it later.
    if (at === 0 && ["busy", "paused", "limit"].includes(reason) && this.last) this.waiting = this.last;
  }

  private last?: Line;
  private plan(line: Line, ms: number) {
    this.used.add(line);
    this.waiting = line;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.seat.speaking || (!this.seat.mayStart && !line.interrupt)) return;
      this.waiting = undefined;
      this.last = line;
      this.speak(line);
    }, ms);
  }

  private speak(line: Line) {
    const words = line.say.match(/\S+\s*/g) ?? [];
    this.seat.say(words.shift() ?? "", { interrupt: line.interrupt });
    const voice = this.voices.get(line);
    if (voice) {
      this.player.clear();
      this.player.addWords(words.join(""));
      this.player.add(voice);
      return this.player.close();
    }
    this.saying = setInterval(() => {
      const word = words.shift();
      if (word) return this.seat.say(word);
      clearInterval(this.saying);
      this.saying = undefined;
      this.seat.finish();
    }, this.script.msPerWord);
  }

  stop() { clearTimeout(this.timer); clearInterval(this.saying); this.player.clear(); }
}

async function speak(text: string, voice?: string): Promise<Int16Array> {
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
