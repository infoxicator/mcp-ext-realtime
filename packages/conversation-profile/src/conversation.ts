import {
  SOUND_RATE, cleanName, decodeSound, encodeSound,
  type Cut, type Participant, type ParticipantMessage, type Rules, type Said, type ServerMessage, type TurnRef,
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
        else if (member.kind === "person") this.pause(message.paused);
      },
      sound: (frame) => { if (current()) this.sound(member, frame); },
      lost: () => {
        if (!current()) return;
        member.outlet = undefined;
        if (member.open) this.endIfQuiet(member, this.options.graceMs, "left");
      },
      away: () => { if (current() && member.open) this.endIfQuiet(member, this.options.graceMs, "left"); },
    };
  }

  /** Agents stop now and start no more turns. */
  pause(paused: boolean): void {
    if (paused) {
      this.paused = "person";
      for (const member of this.members.values()) if (member.open && member.kind === "agent") this.cut(member, "paused");
    } else {
      this.paused = undefined;
      this.agentTurns = 0;
    }
    this.changed();
  }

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
      ...(this.paused && { paused: this.paused }), agentTurnsLeft: this.agentTurnsLeft, rules: this.rules,
      heard: { turn: member.turn, at: member.at, open: member.open }, ...(missed && { missed: true as const }),
    };
  }

  /** Changes that happen together are told once. */
  private changed() {
    if (this.stateDue) return;
    this.stateDue = true;
    queueMicrotask(() => {
      this.stateDue = false;
      for (const member of this.members.values()) member.outlet?.send(this.stateFor(member));
      this.options.onChange?.();
    });
  }

  private publish(message: Omit<Said, "seq"> | Omit<Cut, "seq">) {
    const numbered = { ...message, seq: ++this.seq } as Said | Cut;
    this.log.push(numbered);
    if (this.log.length > this.options.keep) this.log.splice(0, Math.ceil(this.options.keep / 10));
    for (const member of this.members.values()) {
      // A speaker knows what it said, but must hear that it was stopped.
      if (member.id !== message.from || message.type === "conversation/cut") member.outlet?.send(numbered);
    }
    this.options.onMessage?.(numbered);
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
      const refused = at > 0 ? "error" : this.refuse(member, message.interrupt);
      Object.assign(member, { turn, at: 0, samples: 0, open: !refused });
      if (refused) {
        member.outlet?.send({ type: "conversation/cut", from: member.id, turn, at: 0, soundMs: 0, reason: refused });
        this.options.onWasted?.(member.id, { chars: message.delta.length, ms: 0 });
        return;
      }
      if (member.kind === "person") {
        this.agentTurns = 0;
        if (this.paused === "limit") this.paused = undefined;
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
  private refuse(member: Member, interrupt?: true | TurnRef): Cut["reason"] | undefined {
    const person = member.kind === "person";
    if (this.paused && !person) return this.paused === "limit" ? "limit" : "paused";
    const others = [...this.members.values()].filter((other) => other.open && other.id !== member.id);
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
