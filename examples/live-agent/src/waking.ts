import type { Cut, Participant, Said } from "@mcp-realtime/conversation-profile";
import type { Brain, Seat } from "./brain.js";

/**
 * Behaves like an agent that a finished message starts, as when a host starts a new run for each Event: it hears only
 * complete messages, takes `wakeMs` to start, and answers with one complete message. The start-up is simulated.
 */
export class WakingBrain implements Brain {
  readonly label: string;
  private seat!: Seat;
  private readonly partial = new Map<string, string>();
  private inbox: Array<{ said: Said; who?: Participant }> = [];
  private timer?: ReturnType<typeof setTimeout>;
  private sent?: number;
  private draft = "";
  private outbox: Array<{ text: string; control?: number }> = [];
  /** From when the agent decided what it is about to send. */
  private control?: number;

  constructor(private readonly brain: Brain, private readonly wakeMs: number) {
    this.label = `${brain.label}, woken by each message (${wakeMs / 1000} s simulated)`;
  }

  async prepare() { await this.brain.prepare?.(); }
  async start(seat: Seat) {
    this.seat = seat;
    const self = this;
    await this.brain.start({
      say(delta) { if (!self.draft) self.control = seat.basis.control; self.draft += delta; }, sound() {},
      finish() { self.outbox.push({ text: self.draft, control: self.control }); self.draft = ""; self.send(); },
      get speaking() { return self.draft !== ""; }, mayStart: true, get state() { return seat.state; }, get basis() { return seat.basis; }, who: (id) => seat.who(id),
      tools: seat.tools, call: seat.call,
    });
  }

  onSaid(said: Said, who?: Participant) {
    const key = `${said.from}/${said.turn}`;
    const text = (this.partial.get(key) ?? "") + said.delta;
    this.partial.set(key, text);
    if (said.done) this.deliver(key, { ...said, at: 0, delta: text }, who);
  }
  onCut({ from, turn, at, seq = 0 }: Cut, who?: Participant) {
    const key = `${from}/${turn}`;
    this.deliver(key, { type: "conversation/said", seq, from, turn, at: 0, delta: (this.partial.get(key) ?? "").slice(0, at), done: true }, who);
  }
  onStopped({ reason }: Cut, unsent: string) {
    // What a person said meanwhile will wake it again. The old answer is about something else.
    if (unsent && reason !== "outdated") this.outbox.unshift({ text: unsent, control: this.sent });
  }
  onState() { this.send(); }

  private deliver(key: string, said: Said, who?: Participant) {
    this.partial.delete(key);
    this.inbox.push({ said, who });
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      for (const { said, who } of this.inbox.splice(0)) this.brain.onSaid?.(said, who);
    }, this.wakeMs);
  }
  private send() {
    if (this.seat.speaking || !this.seat.mayStart) return;
    const next = this.outbox.shift();
    if (!next) return;
    this.sent = next.control;
    this.seat.say(next.text, { control: next.control });
    this.seat.finish();
  }
  stop() { clearTimeout(this.timer); this.brain.stop(); }
}
