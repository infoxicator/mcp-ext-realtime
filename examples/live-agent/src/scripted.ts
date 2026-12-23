import { type Cut, type Participant, type Said, type TurnRef } from "@mcp-realtime/conversation-profile";
import { z } from "zod";
import type { Brain, Seat } from "./brain.js";
import { Player } from "./sound.js";
import { beeps, speak } from "./speak.js";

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
    say: z.string().default(""),
    /** Do not wait for the end of their turn. */
    interrupt: z.boolean().optional(),
    /** A tool to call when it has said this. If others only made a remark meanwhile, it calls again. */
    call: z.object({ tool: z.string(), arguments: z.record(z.string(), z.unknown()).default({}), /** What to say once it has happened. */ done: z.string().optional() }).optional(),
    /** Take back the call that is running, as soon as these words are heard. */
    takeBack: z.boolean().optional(),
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
  /** The turn that a line answers, and may stop. */
  private about?: TurnRef;
  private timer?: ReturnType<typeof setTimeout>;
  private saying?: ReturnType<typeof setInterval>;
  private readonly player = new Player({
    words: (text) => this.seat.say(text), sound: (frame) => this.seat.sound(frame), end: () => this.finish(),
  });

  constructor(script: Script, private readonly sound: boolean) { this.script = ScriptSchema.parse(script); }

  async start(seat: Seat) { this.seat = seat; }
  async prepare() {
    if (this.sound) {
      await Promise.all(this.script.lines.filter(({ say }) => say).map(async (line) => {
        this.voices.set(line, await speak(line.say, this.script.voice).catch(() => beeps(line.say, this.script.pitch)));
      }));
    }
  }

  onSaid({ from, turn, at, delta, done }: Said, who?: Participant) {
    const text = at === 0 ? delta : (this.heard.get(from) ?? "") + delta;
    this.heard.set(from, text);
    const matching = (line: Line) => !this.used.has(line) && (!line.from || line.from === who?.kind) && new RegExp(line.when, "i").test(text);
    for (const line of this.script.lines) {
      if (!line.takeBack || !this.acting || !matching(line)) continue;
      this.used.add(line);
      this.acting.abort();
    }
    const line = this.script.lines.find((line) => !line.takeBack && (line.interrupt || done) && matching(line));
    if (!line) return;
    this.about = { from, turn };
    this.plan(line, line.interrupt ? 0 : this.script.thinkMs);
  }
  onState() { if (this.waiting && !this.timer && this.seat.mayStart) this.plan(this.waiting, this.script.thinkMs); }
  onStopped({ reason, at }: Cut) {
    this.next = undefined;
    clearInterval(this.saying);
    this.saying = undefined;
    this.player.clear();
    // It never started: someone else was first, or agents may not speak now. Say it later.
    if (at === 0 && ["busy", "paused", "limit"].includes(reason) && this.last) this.waiting = this.last;
  }

  private last?: Line;
  /** The call to make when this turn is over. */
  private next?: Line["call"];
  private acting?: AbortController;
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
    this.next = line.call;
    const words = line.say.match(/\S+\s*/g) ?? [];
    this.seat.say(words.shift() ?? "", line.interrupt ? { interrupt: this.about } : {});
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
      this.finish();
    }, this.script.msPerWord);
  }

  private finish() {
    this.seat.finish();
    const { next } = this;
    this.next = undefined;
    if (next) void this.act(next);
  }
  private async act({ tool, arguments: input, done }: NonNullable<Line["call"]>) {
    this.acting?.abort();
    const acting = this.acting = new AbortController();
    const { seat } = this;
    while (!acting.signal.aborted) {
      const answer = await seat.call?.(tool, input, seat.basis, acting.signal);
      if (answer?.ok && done) this.plan(ScriptSchema.shape.lines.element.parse({ when: "", say: done }), this.script.thinkMs);
      if (!["unheard", "speaking", "tried"].includes(String(answer?.data?.reason))) break;
      // Someone spoke. If a line of the script answers it, that decides. Otherwise this still stands when they are done.
      do await new Promise((resolve) => setTimeout(resolve, this.script.thinkMs)); while (seat.state.speaking.length || this.timer);
    }
    if (this.acting === acting) this.acting = undefined;
  }

  stop() { this.acting?.abort(); clearTimeout(this.timer); clearInterval(this.saying); this.player.clear(); }
}
