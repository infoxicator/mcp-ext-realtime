import { CONVERSATION_RULES, EARLY_RULES, SOUND_RATE, attributed, type Cut, type TurnEnd } from "@mcp-realtime/conversation-profile";
import type { Seat } from "./brain.js";
import { LiveBrain, type LiveOptions, type Turn } from "./live-brain.js";
import { Player } from "./sound.js";

export interface TextModelOptions extends LiveOptions {
  url: string; model: string; key?: string; instructions: string; name: string;
  /** More fields for each request, such as a setting that turns off a model's long reasoning. */
  extra?: Record<string, unknown>;
  /** Turns a sentence into sound. Without it, the agent writes. */
  speak?: (text: string) => Promise<Int16Array>;
}

const PASS = "PASS";
/** A first part this long, or a whole sentence, is spoken without waiting for the rest. */
const SENTENCE = /^[\s\S]{12,}?[.!?](?=\s)/;

/** Any model with an OpenAI-compatible chat API that streams. Its words go out as they are made. It reads, and does not hear. */
export class TextModelBrain extends LiveBrain {
  readonly label: string;
  private readonly history: Array<{ role: "user" | "assistant"; content: string }> = [];
  private request?: AbortController;
  private said = "";
  private readonly player = new Player({
    words: (text) => { if (this.seat.speaking) this.seat.say(text); },
    sound: (frame) => this.seat.sound(frame),
    end: () => this.finish(),
  });

  constructor(private readonly options: TextModelOptions) { super(options); this.label = options.model; }

  protected learn(turn: Turn, end: TurnEnd): void {
    const { who, text } = turn;
    // Someone may speak without words. This model cannot know what they said.
    this.history.push({ role: "user", content: text ? attributed(who, text, end) : attributed(who, "(sound without words)", end) });
    this.heard(turn);
  }

  protected think(about?: Turn): void {
    const request = this.request = new AbortController();
    this.said = "";
    void this.write(request.signal, about).catch((error: unknown) => {
      if (request.signal.aborted) return;
      console.error(`[${this.label}]`, error instanceof Error ? error.message : error);
      if (this.seat.speaking) this.finish(); else this.thought();
    });
  }

  private async write(signal: AbortSignal, about?: Turn) {
    const { url, key, model, instructions, name, extra, speak } = this.options;
    const response = await fetch(`${url.replace(/\/$/, "")}/chat/completions`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) },
      body: JSON.stringify({
        model, stream: true, ...extra,
        messages: [{
          role: "system",
          content: `Your name here is ${name}. ${CONVERSATION_RULES} To stay silent, answer only ${PASS}. Never write other people's turns.\n\n${instructions}`,
        }, ...this.history, ...(about ? [{ role: "user", content: `${attributed(about.who, about.text, "open")}\n\n${EARLY_RULES}` }] : [])],
      }),
    });
    if (!response.ok || !response.body) throw new Error(`The model answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    let held = "";
    let started = false;
    let spoken = Promise.resolve();
    const out = (text: string) => {
      started = true;
      if (!speak) {
        if (!this.begin()) return;
        this.said += text;
        this.seat.say(text);
        return;
      }
      const sound = speak(text);
      sound.catch(() => {});
      spoken = spoken.then(async () => {
        const pcm = await sound;
        // The floor is taken with the first sound, not while it is still being made.
        if (signal.aborted || !this.begin()) return;
        this.said += text;
        this.player.addWords(text);
        this.player.add(pcm);
      });
    };
    for await (const delta of deltas(response.body)) {
      if (signal.aborted) return;
      held += delta;
      // Do not start a turn before it is clear that this is one.
      if (!started && PASS.startsWith(held.trim().slice(0, PASS.length))) continue;
      if (!speak) { out(held); held = ""; continue; }
      for (let sentence; (sentence = SENTENCE.exec(held)?.[0]); held = held.slice(sentence.length)) out(sentence);
    }
    if (signal.aborted) return;
    const passed = !started && held.trim().startsWith(PASS);
    if (held.trim() && !passed) out(held);
    await spoken;
    if (signal.aborted) return;
    if (!this.seat.speaking) this.thought();
    else if (speak) this.player.close();
    else this.finish();
  }

  private finish() {
    if (this.said) this.history.push({ role: "assistant", content: this.said });
    this.said = "";
    this.seat.finish();
    this.thought();
  }
  protected forget(): void { this.request?.abort(); this.player.clear(); this.said = ""; }
  protected stopped({ at, reason }: Cut): void {
    const heard = this.said.slice(0, at);
    this.forget();
    // The model must not believe that the others heard the rest.
    if (heard) this.history.push({ role: "assistant", content: `${heard} [you were stopped here: ${reason}]` });
  }

  override async start(seat: Seat) {
    if (this.options.speak) await this.options.speak("Ready.").then((pcm) => { if (pcm.length < SOUND_RATE / 20) throw new Error("The voice makes no sound."); });
    await super.start(seat);
  }
  override stop(): void { super.stop(); this.request?.abort(); this.player.clear(); }
}

async function* deltas(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let rest = "";
  for await (const chunk of body.pipeThrough(new TextDecoderStream() as never) as unknown as AsyncIterable<string>) {
    rest += chunk;
    const lines = rest.split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
      const text = JSON.parse(line.slice(5)).choices?.[0]?.delta?.content;
      if (text) yield text;
    }
  }
}
