import { ACTION_RULES, CONVERSATION_RULES, EARLY_RULES, SOUND_RATE, attributed, type Basis, type Cut, type TurnEnd } from "@mcp-realtime/conversation-profile";
import { LiveBrain, type LiveOptions, type Turn } from "./live-brain.js";
import { Player } from "./sound.js";

export interface TextModelOptions extends LiveOptions {
  url: string; model: string; key?: string; instructions: string; name: string;
  /** More fields for each request, such as a setting that turns off a model's long reasoning. */
  extra?: Record<string, unknown>;
  /** Turns a sentence into sound. Without it, the agent writes. */
  speak?: (text: string) => Promise<Int16Array>;
}

interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
type Message = { role: "user" | "assistant"; content: string } | { role: "assistant"; content: null; tool_calls: ToolCall[] } | { role: "tool"; tool_call_id: string; content: string };

const PASS = "PASS";
/** A first part this long, or a whole sentence, is spoken without waiting for the rest. */
const SENTENCE = /^[\s\S]{12,}?[.!?](?=\s)/;

/** Any model with an OpenAI-compatible chat API that streams. Its words go out as they are made. It reads, and does not hear. */
export class TextModelBrain extends LiveBrain {
  readonly label: string;
  private readonly history: Message[] = [];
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

  protected think(about: Turn | undefined, basis: Basis): void {
    const request = this.request = new AbortController();
    this.said = "";
    void this.write(request.signal, about, basis).catch((error: unknown) => {
      if (request.signal.aborted) return;
      console.error(`[${this.label}]`, error instanceof Error ? error.message : error);
      if (this.seat.speaking) this.finish(); else this.thought();
    });
  }

  private async write(signal: AbortSignal, about: Turn | undefined, basis: Basis) {
    const { url, key, model, instructions, name, extra, speak } = this.options;
    // Half a sentence of someone else is no reason to act.
    const tools = about ? [] : this.seat.tools ?? [];
    const response = await fetch(`${url.replace(/\/$/, "")}/chat/completions`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) },
      body: JSON.stringify({
        model, stream: true, ...extra,
        ...(tools.length && { tools: tools.map(({ name, description, inputSchema }) => ({ type: "function", function: { name, description, parameters: inputSchema } })) }),
        messages: [{
          role: "system",
          content: `Your name here is ${name}. ${CONVERSATION_RULES} To stay silent, answer only ${PASS}. Never write other people's turns.${this.seat.tools?.length ? ` ${ACTION_RULES}` : ""}\n\n${instructions}`,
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
    const calls: ToolCall[] = [];
    for await (const { content: delta, tool_calls } of deltas(response.body)) {
      if (signal.aborted) return;
      for (const { index = 0, id, function: part } of tool_calls ?? []) {
        const call = calls[index] ??= { id: id ?? `call_${index}`, type: "function", function: { name: "", arguments: "" } };
        call.function.name += part?.name ?? "";
        call.function.arguments += part?.arguments ?? "";
      }
      if (!delta) continue;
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
    this.next = tools.length && calls.length ? () => this.act(calls, basis, signal) : undefined;
    if (!this.seat.speaking) this.done();
    else if (speak) this.player.close();
    else this.finish();
  }

  /** What to do when it has said what it wants to say. */
  private next?: () => Promise<void>;
  private finish() {
    if (this.said) this.history.push({ role: "assistant", content: this.said });
    this.said = "";
    this.seat.finish();
    this.done();
  }
  private done() {
    const { next } = this;
    this.next = undefined;
    if (next) void next();
    else this.thought();
  }
  /** One at a time, on what the model knew when it was asked. It hears each result before it goes on. */
  private async act(calls: ToolCall[], basis: Basis, signal: AbortSignal) {
    for (const call of calls) {
      let input: Record<string, unknown> | undefined;
      try { input = JSON.parse(call.function.arguments || "{}"); } catch { /* The model hears of it. */ }
      const answer = !input ? { text: "These arguments are not valid JSON." }
        : signal.aborted ? { text: "You took this back." } : await this.seat.call!(call.function.name, input, basis, signal);
      // Together, because a chat API refuses a call without its result.
      this.history.push({ role: "assistant", content: null, tool_calls: [call] }, { role: "tool", tool_call_id: call.id, content: answer.text });
    }
    if (!signal.aborted) this.thought(true);
  }
  protected forget(): void { this.next = undefined; this.request?.abort(); this.player.clear(); this.said = ""; }
  protected stopped({ at, reason }: Cut): void {
    const heard = this.said.slice(0, at);
    this.forget();
    // The model must not believe that the others heard the rest.
    if (heard) this.history.push({ role: "assistant", content: `${heard} [you were stopped here: ${reason}]` });
  }

  async prepare() {
    if (this.options.speak) await this.options.speak("Ready.").then((pcm) => { if (pcm.length < SOUND_RATE / 20) throw new Error("The voice makes no sound."); });
  }
  override stop(): void { super.stop(); this.request?.abort(); this.player.clear(); }
}

interface Delta { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> }
async function* deltas(body: ReadableStream<Uint8Array>): AsyncGenerator<Delta> {
  let rest = "";
  for await (const chunk of body.pipeThrough(new TextDecoderStream() as never) as unknown as AsyncIterable<string>) {
    rest += chunk;
    const lines = rest.split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
      const delta = JSON.parse(line.slice(5)).choices?.[0]?.delta;
      if (delta) yield delta;
    }
  }
}
