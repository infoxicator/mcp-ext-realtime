import { CONVERSATION_RULES, attributed, type Cut, type Participant, type Said } from "@mcp-realtime/conversation-profile";
import type { Brain, Seat } from "./brain.js";

export interface TextModelOptions { url: string; model: string; key?: string; instructions: string; name: string }

const PASS = "PASS";
/** Wait this long for others before answering, so that two agents rarely start at the same moment. */
const SETTLE_MS = () => 100 + Math.random() * 200;

/** Any model with an OpenAI-compatible chat API that streams. Its words go out as they are made. */
export class TextModelBrain implements Brain {
  readonly label: string;
  private seat!: Seat;
  private readonly history: Array<{ role: "user" | "assistant"; content: string }> = [];
  private readonly heard = new Map<string, string>();
  private news = false;
  private answering?: AbortController;
  private said = "";
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: TextModelOptions) { this.label = options.model; }

  async start(seat: Seat) { this.seat = seat; }

  onSaid({ from, turn, delta, done }: Said, who?: Participant) {
    const key = `${from}/${turn}`;
    const text = (this.heard.get(key) ?? "") + delta;
    this.heard.set(key, text);
    if (done) this.learn(key, attributed(who, text));
  }
  onCut({ from, turn, at }: Cut, who?: Participant) {
    const key = `${from}/${turn}`;
    this.learn(key, attributed(who, (this.heard.get(key) ?? "").slice(0, at), true));
  }
  onState() { this.consider(); }
  onStopped({ at, reason }: Cut) {
    const said = this.said.slice(0, at);
    this.answering?.abort();
    this.answering = undefined;
    // The model must not believe that the others heard the rest.
    if (said) this.history.push({ role: "assistant", content: `${said} [you were stopped here: ${reason}]` });
    else this.news = true;
    this.said = "";
  }

  private learn(key: string, content: string) {
    this.heard.delete(key);
    this.history.push({ role: "user", content });
    this.news = true;
    this.consider();
  }

  private consider() {
    if (!this.news || this.timer || this.answering) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.news && !this.answering && this.seat.mayStart) void this.answer();
    }, SETTLE_MS());
  }

  private async answer() {
    this.news = false;
    const answering = this.answering = new AbortController();
    const { url, key, model, instructions, name } = this.options;
    this.said = "";
    try {
      const response = await fetch(`${url.replace(/\/$/, "")}/chat/completions`, {
        method: "POST", signal: answering.signal,
        headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) },
        body: JSON.stringify({
          model, stream: true,
          messages: [{
            role: "system",
            content: `Your name here is ${name}. ${CONVERSATION_RULES} To stay silent, answer only ${PASS}. Never write other people's turns.\n\n${instructions}`,
          }, ...this.history],
        }),
      });
      if (!response.ok || !response.body) throw new Error(`The model answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
      let held = "";
      for await (const delta of deltas(response.body)) {
        if (answering.signal.aborted) return;
        held += delta;
        // Do not start a turn before it is clear that this is one.
        if (!this.seat.speaking && PASS.startsWith(held.trim().slice(0, PASS.length))) continue;
        this.said += held;
        this.seat.say(held);
        held = "";
      }
      if (answering.signal.aborted || !this.seat.speaking) return;
      this.history.push({ role: "assistant", content: this.said });
      this.said = "";
      this.seat.finish();
    } catch (error) {
      if (!answering.signal.aborted) {
        console.error(`[${this.label}]`, error instanceof Error ? error.message : error);
        this.seat.finish();
      }
    } finally {
      if (this.answering === answering) this.answering = undefined;
      this.consider();
    }
  }

  stop() { clearTimeout(this.timer); this.answering?.abort(); }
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
