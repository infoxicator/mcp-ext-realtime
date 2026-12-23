import {
  SOUND_RATE, cleanName, decodeSound, encodeSound,
  type Basis, type Control, type Cut, type Participant, type ParticipantMessage, type Rules, type Said, type ServerMessage, type TurnRef,
} from "./protocol.js";

/** Where a participant's messages go. */
export interface Outlet {
  send(message: ServerMessage): void;
  sound?(frame: Uint8Array): void;
}

export interface Joined {
  receive(message: ParticipantMessage): void;
  sound(frame: Uint8Array): void;
  /** The connection closed. The participant can join again. */
  lost(): void;
  /** The participant seems to be gone, but what is sent now can still reach it later. */
  away(): void;
}

export interface ConversationOptions {
  rules?: Partial<Rules>;
  maxTurnChars?: number;
  maxTurnMs?: number;
  /** An open turn without words or sound for this long is ended. */
  silentMs?: number;
  /** How long a participant whose connection was lost keeps its open turn. */
  graceMs?: number;
  /** How many messages a participant can catch up on. */
  keep?: number;
  /** Someone joined or left, a turn started or ended, or the rules or the pause changed. */
  onChange?: () => void;
  onMessage?: (message: Said | Cut) => void;
  onSound?: (from: number, turn: number) => void;
  /** Words or sound that arrived after the turn had been stopped. */
  onWasted?: (from: number, wasted: { chars: number; ms: number }) => void;
}

/** Why an action did not happen. */
export type Refusal =
  | "outdated" | "person" | "paused" | "speaking" | "tried" | "unheard" | "busy" | "replaced" | "withdrawn" | "left";
export const REFUSALS: Record<Refusal, string> = {
  outdated: "A person stepped in after you decided this, so it no longer counts",
  person: "A person has control, and has not handed it back",
  paused: "The agents are stopped until a person lets them go on",
  speaking: "Someone is speaking. Hear them first",
  tried: "Someone wanted to say something while others spoke. Hear them first",
  unheard: "Someone said more after you decided this. Read it, and decide again",
  busy: "Another agent is about to act",
  replaced: "You started another action instead",
  withdrawn: "You took it back",
  left: "Your connection to the conversation was lost",
};
export type Attempt<T> = { done: true; result: T } | { done: false; reason: Refusal };

interface Pending { by: number; basis: Basis; settle: (reason: Refusal) => void }

interface Member extends Participant {
  outlet?: Outlet;
  since: number;
  turn: number;
  at: number;
  samples: number;
  open: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export const DEFAULT_RULES: Rules = { oneAtATime: true, interruptions: "anyone", agentTurns: 12 };

/** One live conversation. It decides who may speak, and passes on words and sound. It does not know how they travel. */
export class Conversation {
  private readonly members = new Map<number, Member>();
  private readonly options: Required<Omit<ConversationOptions, "rules" | "onChange" | "onMessage" | "onSound" | "onWasted">> & ConversationOptions;
  private log: Array<Said | Cut> = [];
  private seq = 0;
  private nextId = 1;
  private agentTurns = 0;
  private stateDue = false;
  private pending?: Pending;
  /** The number of the last message of each participant. */
  private readonly lastFrom = new Map<number, number>();
  control: Control = { number: 1, by: "agents" };
  rules: Rules;
  paused?: "person" | "limit";

  constructor(options: ConversationOptions = {}) {
    this.options = { maxTurnChars: 4_000, maxTurnMs: 90_000, silentMs: 10_000, graceMs: 3_000, keep: 20_000, ...options };
    this.rules = { ...DEFAULT_RULES, ...options.rules };
  }

  get participants(): Participant[] {
    return [...this.members.values()].map(({ id, name, kind, actsFor }) => ({ id, name, kind, actsFor }));
  }
  get speaking() {
    return [...this.members.values()].filter(({ open }) => open).map(({ id, turn }) => ({ from: id, turn }));
  }
  get agentTurnsLeft() { return Math.max(0, this.rules.agentTurns - this.agentTurns); }

  /** They get only what is said from now on. */
  add(participant: Omit<Participant, "id">): Participant {
    const base = cleanName(participant.name) || "Unnamed";
    const taken = new Set(this.participants.map(({ name }) => name.toLowerCase()));
    // Two with one name could pass for each other.
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    const member: Member = {
      ...participant, name, id: this.nextId++, since: this.seq, turn: 0, at: 0, samples: 0, open: false,
    };
    this.members.set(member.id, member);
    this.changed();
    return { id: member.id, name, kind: member.kind, actsFor: member.actsFor };
  }

  remove(id: number): void {
    const member = this.members.get(id);
    if (!member) return;
    if (member.open) this.cut(member, "left");
    clearTimeout(member.timer);
    this.members.delete(id);
    this.gone(id);
    this.changed();
  }

  /** The number of the last turn they started. */
  lastTurn(id: number) { return this.members.get(id)?.turn ?? 0; }
  has(id: number) { return this.members.has(id); }

  /** Takes part from now on. A second connection of the same participant replaces the first. */
  join(id: number, outlet: Outlet): Joined {
    const member = this.members.get(id);
    if (!member) throw new Error("This participant is not in the conversation.");
    member.outlet = undefined;
    const current = () => this.members.get(id) === member && member.outlet === outlet;
    return {
      receive: (message) => {
        if (message.type === "conversation/join") {
          if (this.members.get(id) === member) this.catchUp(member, outlet, message.since);
        } else if (!current()) return;
        else if (message.type === "conversation/say") this.say(member, message);
        else if (member.kind !== "person") return;
        else if (message.type === "conversation/control") this.take(message.by);
        else this.pause(message.paused);
      },
      sound: (frame) => { if (current()) this.sound(member, frame); },
      lost: () => {
        if (!current()) return;
        member.outlet = undefined;
        this.gone(id);
        if (member.open) this.endIfQuiet(member, this.options.graceMs, "left");
      },
      away: () => {
        if (!current()) return;
        this.gone(id);
        if (member.open) this.endIfQuiet(member, this.options.graceMs, "left");
      },
    };
  }

  /** Agents stop now and start no more turns. */
  pause(paused: boolean): void {
    // To let agents go on who never stopped changes nothing for them, so what they are about to say still counts.
    const steps = paused || this.paused !== undefined || this.control.by === "person";
    if (paused) {
      this.paused = "person";
      for (const member of this.members.values()) if (member.open && member.kind === "agent") this.cut(member, "paused");
    } else {
      this.paused = undefined;
      this.agentTurns = 0;
    }
    if (steps) this.stepIn(paused ? "person" : "agents");
    else this.tell();
  }

  /** A person takes control of what agents can act on, or hands it back. */
  take(by: Control["by"]): void { if (this.control.by !== by) this.stepIn(by); }

  /** A person did something that ends what agents had decided before. They learn the new number before anything else. */
  private stepIn(by = this.control.by) {
    this.control = { number: this.control.number + 1, by };
    this.pending?.settle(by === "person" ? "person" : "outdated");
    this.tell();
  }

  // ---- Actions --------------------------------------------------------------------------------------------------------

  /** Why this participant may not act now on what it knew then. */
  private refusal(id: number, basis: Basis): Refusal | undefined {
    const member = this.members.get(id);
    if (!member?.outlet) return "left";
    if (this.control.by === "person") return "person";
    if (this.paused) return "paused";
    if (basis.control !== this.control.number) return "outdated";
    if (this.speaking.some(({ from }) => from !== id)) return "speaking";
    const heard = Math.max(basis.heard, member.since);
    return [...this.lastFrom].some(([from, seq]) => from !== id && seq > heard) ? "unheard" : undefined;
  }

  /**
   * An action of an agent that can still be stopped for `waitMs`. It happens only if nobody said or tried to say anything and no person
   * stepped in since the agent decided. This is checked when it is asked for, and again at the moment `commit` runs, so it
   * does not matter how late the request or an objection arrives. A person needs no wait, and takes control by acting.
   */
  attempt<T>(id: number, basis: Basis, { waitMs = 0, signal, commit }: { waitMs?: number; signal?: AbortSignal; commit: () => T }): Promise<Attempt<T>> {
    if (this.members.get(id)?.kind === "person") {
      this.take("person");
      return Promise.resolve({ done: true, result: commit() });
    }
    const reason = signal?.aborted ? "withdrawn" : this.refusal(id, basis) ?? (this.pending && this.pending.by !== id ? "busy" : undefined);
    if (reason) return Promise.resolve({ done: false, reason });
    this.pending?.settle("replaced");
    return new Promise((resolve, reject) => {
      const end = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", withdraw);
        this.pending = undefined;
      };
      const settle = (reason: Refusal) => { end(); resolve({ done: false, reason }); };
      const withdraw = () => settle("withdrawn");
      signal?.addEventListener("abort", withdraw, { once: true });
      const timer = setTimeout(() => {
        const late = this.refusal(id, basis);
        if (late) return settle(late);
        end();
        try { resolve({ done: true, result: commit() }); } catch (error) { reject(error as Error); }
      }, waitMs);
      this.pending = { by: id, basis, settle };
    });
  }

  /** Nobody can tell an agent that is gone to stop. */
  private gone(id: number) { if (this.pending?.by === id) this.pending.settle("left"); }

  setRules(rules: Partial<Rules>): void {
    this.rules = { ...this.rules, ...rules };
    this.changed();
  }

  private catchUp(member: Member, outlet: Outlet, since: number) {
    member.outlet = outlet;
    if (member.open) this.endIfQuiet(member, this.options.silentMs, "silent");
    const from = Math.max(since, member.since);
    const missed = this.log.length > 0 && this.log[0]!.seq! > from + 1;
    outlet.send(this.stateFor(member, missed));
    for (const message of this.log) if (message.seq! > from) outlet.send(message);
  }

  private stateFor(member: Member, missed = false): ServerMessage {
    return {
      type: "conversation/state", you: member.id, participants: this.participants, speaking: this.speaking,
      ...(this.paused && { paused: this.paused }), agentTurnsLeft: this.agentTurnsLeft, control: this.control, rules: this.rules,
      heard: { turn: member.turn, at: member.at, open: member.open }, ...(missed && { missed: true as const }),
    };
  }

  /** Changes that happen together are told once. */
  private changed() {
    if (this.stateDue) return;
    this.stateDue = true;
    queueMicrotask(() => { if (this.stateDue) this.tell(); });
  }
  private tell() {
    this.stateDue = false;
    for (const member of this.members.values()) member.outlet?.send(this.stateFor(member));
    this.options.onChange?.();
  }

  private publish(message: Omit<Said, "seq"> | Omit<Cut, "seq">) {
    const numbered = { ...message, seq: ++this.seq } as Said | Cut;
    this.log.push(numbered);
    this.lastFrom.set(message.from, this.seq);
    if (this.log.length > this.options.keep) this.log.splice(0, Math.ceil(this.options.keep / 10));
    for (const member of this.members.values()) {
      // A speaker knows what it said, but must hear that it was stopped.
      if (member.id !== message.from || message.type === "conversation/cut") member.outlet?.send(numbered);
    }
    this.options.onMessage?.(numbered);
    // Whatever it was, the agent that is about to act has not taken it into account.
    if (this.pending && this.pending.by !== message.from) this.pending.settle("unheard");
  }

  private say(member: Member, message: Extract<ParticipantMessage, { type: "conversation/say" }>) {
    const { turn, at, done } = message;
    if (turn < member.turn || (turn === member.turn && !member.open)) {
      if (message.delta && turn === member.turn && at + message.delta.length > member.at) {
        this.options.onWasted?.(member.id, { chars: message.delta.length, ms: 0 });
      }
      return;
    }
    if (turn > member.turn) {
      if (member.open) this.cut(member, "error");
      const refused = at > 0 ? "error" : this.refuse(member, message);
      Object.assign(member, { turn, at: 0, samples: 0, open: !refused });
      if (refused) {
        member.outlet?.send({ type: "conversation/cut", from: member.id, turn, at: 0, soundMs: 0, reason: refused });
        // It may have been an objection. Its words have to wait for their turn, and so does the action.
        if (refused === "busy" && this.pending?.by !== member.id) this.pending?.settle("tried");
        this.options.onWasted?.(member.id, { chars: message.delta.length, ms: 0 });
        return;
      }
      if (member.kind === "person") {
        this.agentTurns = 0;
        if (this.paused === "limit") this.paused = undefined;
        this.stepIn();
      } else this.agentTurns += 1;
      this.changed();
    }
    if (at > member.at) return this.cut(member, "error");
    const delta = message.delta.slice(member.at - at);
    const allowed = delta.slice(0, this.options.maxTurnChars - member.at);
    const first = member.at === 0;
    if (allowed || done || first) {
      this.publish({ type: "conversation/said", from: member.id, turn, at: member.at, delta: allowed, ...(done && { done }) });
    }
    member.at += allowed.length;
    if (allowed.length < delta.length) return this.cut(member, "limit");
    if (done) this.end(member);
    else this.endIfQuiet(member, this.options.silentMs, "silent");
  }

  /** Why this participant may not start now. Stops others if it may interrupt them. */
  private refuse(member: Member, { interrupt, control }: { interrupt?: true | TurnRef; control?: number }): Cut["reason"] | undefined {
    const person = member.kind === "person";
    if (this.paused && !person) return this.paused === "limit" ? "limit" : "paused";
    const others = [...this.members.values()].filter((other) => other.open && other.id !== member.id);
    // It was decided before a person last stepped in, and waited somewhere since.
    if (!person && control !== this.control.number) return others.some(({ kind }) => kind === "person") ? "busy" : "outdated";
    const meant = (other: Member) => typeof interrupt === "object" && interrupt.from === other.id && interrupt.turn === other.turn;
    if (interrupt && others.every((other) => person || (other.kind === "agent" && this.rules.interruptions === "anyone" && meant(other)))) {
      for (const other of others) this.cut(other, "interrupted", member.id);
      return undefined;
    }
    return others.length && this.rules.oneAtATime ? "busy" : undefined;
  }

  private cut(member: Member, reason: Cut["reason"], by?: number) {
    if (!member.open) return;
    member.open = false;
    this.publish({
      type: "conversation/cut", from: member.id, turn: member.turn, at: member.at, soundMs: this.playedMs(member), reason, ...(by && { by }),
    });
    this.end(member);
  }

  private end(member: Member) {
    member.open = false;
    clearTimeout(member.timer);
    if (member.kind === "agent" && this.agentTurns >= this.rules.agentTurns) this.paused ??= "limit";
    this.changed();
  }

  private playedMs(member: Member) { return Math.round(member.samples * 1000 / SOUND_RATE); }

  private endIfQuiet(member: Member, ms: number, reason: Cut["reason"]) {
    clearTimeout(member.timer);
    member.timer = setTimeout(() => this.cut(member, reason), ms);
    member.timer.unref?.();
  }

  private sound(member: Member, bytes: Uint8Array) {
    const frame = decodeSound(bytes);
    if (!frame) return;
    if (!member.open || frame.turn !== member.turn) {
      if (frame.turn === member.turn) this.options.onWasted?.(member.id, { chars: 0, ms: frame.pcm.length * 1000 / SOUND_RATE });
      return;
    }
    member.samples += frame.pcm.length;
    const relayed = encodeSound({ ...frame, from: member.id });
    for (const other of this.members.values()) if (other.id !== member.id) other.outlet?.sound?.(relayed);
    this.options.onSound?.(member.id, member.turn);
    if (this.playedMs(member) > this.options.maxTurnMs) return this.cut(member, "limit");
    this.endIfQuiet(member, this.options.silentMs, "silent");
  }

  close(): void {
    for (const id of [...this.members.keys()]) this.remove(id);
  }
}
