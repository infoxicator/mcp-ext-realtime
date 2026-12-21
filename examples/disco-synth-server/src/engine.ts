import { activeChord, applyArrangement, defaultArrangement, summarizePatch } from "./arrangement.js";
import { position, stepDurationMs, STEPS_PER_BAR, STEPS_PER_BEAT } from "./music.js";
import type { Arrangement, PatchInput, QueuedChange, SynthClock, SynthEvent, SynthMessage, SynthPatch } from "./protocol.js";

const MAX_PENDING_CHANGES = 64;
const MAX_RECENT_EVENTS = 12;
type Send = (message: SynthMessage) => void;
type Change = QueuedChange & { patch: SynthPatch; prompt?: string };

export class DiscoEngine {
  private arrangement: Arrangement = structuredClone(defaultArrangement);
  private readonly clients = new Map<string, Send>();
  private readonly recentEvents: SynthEvent[] = [];
  private pending: Change[] = [];
  private nextChangeId = 0;
  private revision = 0;
  private tick = 0;
  private stepAt: number;
  private nextStepAt: number | null = null;
  private pausedPhase = 0;

  constructor(private readonly now = () => performance.timeOrigin + performance.now()) {
    this.stepAt = now();
  }

  connect(id: string, send: Send): void {
    this.clients.set(id, send);
    this.sync(id);
  }

  disconnect(id: string): void {
    this.clients.delete(id);
  }

  sync(id: string, clientTime?: number): void {
    this.advance();
    const send = this.clients.get(id);
    if (!send) return;
    send({ type: "synth:state", revision: this.revision, snapshot: true, patch: this.arrangement, pending: this.queue() });
    send(this.clock(clientTime));
    for (const event of this.recentEvents) send(event);
  }

  getState() {
    this.advance();
    const { type: _, ...clock } = this.clock();
    return { ...this.arrangement, ...position(this.tick), activeChord: clock.chord, clock, revision: this.revision, pending: this.queue() };
  }

  submit(input: PatchInput): { change: QueuedChange; status: "applied" | "queued" } {
    const now = this.now();
    this.advance(now);
    const { actor = "human", quantize = this.defaultQuantize(input), prompt, ...patch } = input;
    const summary = summarizePatch(patch);
    if (!summary) throw new Error("Specify at least one arrangement change.");
    const immediate = !this.arrangement.transport.playing || quantize === "immediate";
    if (!immediate && this.pending.length >= MAX_PENDING_CHANGES) throw new Error("The transition queue is full.");
    const interval = quantize === "next-bar" ? STEPS_PER_BAR : STEPS_PER_BEAT;
    const targetTick = immediate ? this.tick : (Math.floor(this.tick / interval) + 1) * interval;
    const change = { id: ++this.nextChangeId, targetTick, quantize, summary, actor };
    const entry = { ...change, patch, prompt };
    if (prompt) this.record(entry, "voice.prompt", now);
    if (immediate) {
      const previous = this.arrangement;
      this.applyAll([entry], now);
      this.publishState(previous);
      this.broadcast(this.clock());
      return { change, status: "applied" };
    }
    this.pending.push(entry);
    this.publishState(this.arrangement);
    return { change, status: "queued" };
  }

  advance(now = this.now()): void {
    while (this.nextStepAt !== null && this.nextStepAt <= now) {
      const at = this.nextStepAt;
      this.tick += 1;
      this.stepAt = at;
      this.nextStepAt = at + this.duration();
      const due = this.pending.filter(({ targetTick }) => targetTick === this.tick);
      if (due.length) {
        const previous = this.arrangement;
        this.pending = this.pending.filter(({ targetTick }) => targetTick !== this.tick);
        this.applyAll(due, at);
        this.publishState(previous);
      }
      const recentBeat = this.tick % STEPS_PER_BEAT === 0 && now - at < 60_000 / this.arrangement.transport.bpm;
      if (due.length || recentBeat) this.broadcast(this.clock());
    }
  }

  private defaultQuantize(patch: SynthPatch): QueuedChange["quantize"] {
    if (patch.bars || patch.preset) return "next-bar";
    return patch.transport?.playing !== undefined ? "immediate" : "next-beat";
  }

  private applyAll(changes: Change[], at: number): void {
    for (const change of changes) this.apply(change, at);
    if (this.arrangement.transport.playing || !this.pending.length) return;
    // A paused clock never reaches a queued boundary. Land those edits now, or they
    // would overwrite newer paused edits on resume. A queued "play" must not undo the pause.
    const held = this.pending;
    this.pending = [];
    for (const change of held) {
      const { playing: _, ...transport } = change.patch.transport ?? {};
      this.apply({ ...change, patch: { ...change.patch, transport } }, at);
    }
  }

  private apply(change: Change, at: number): void {
    const previous = this.arrangement.transport;
    const phase = previous.playing ? Math.min(1, (at - this.stepAt) / this.duration()) : this.pausedPhase;
    this.arrangement = applyArrangement(this.arrangement, change.patch, position(this.tick).bar);
    const { playing, bpm, swing } = this.arrangement.transport;
    if (playing !== previous.playing || bpm !== previous.bpm || swing !== previous.swing) {
      this.pausedPhase = phase;
      this.stepAt = at - this.duration() * phase;
      this.nextStepAt = playing ? this.stepAt + this.duration() : null;
    }
    this.record(change, change.actor === "agent" ? "agent.patch" : "human.patch", at);
  }

  private duration(): number {
    const { bpm, swing } = this.arrangement.transport;
    return stepDurationMs(this.tick, bpm, swing);
  }

  private clock(clientTime?: number): SynthClock {
    const { bpm, swing, playing } = this.arrangement.transport;
    const musicalPosition = position(this.tick);
    return {
      type: "synth:clock", timestamp: this.now(), stepAt: this.stepAt, nextStepAt: this.nextStepAt,
      tick: this.tick, ...musicalPosition, chord: activeChord(this.arrangement, musicalPosition.bar),
      bpm, swing, playing, ...(clientTime === undefined ? {} : { clientTime }),
    };
  }

  private queue(): QueuedChange[] {
    return this.pending.map(({ patch: _, prompt: _prompt, ...change }) => change);
  }

  private publishState(previous: Arrangement): void {
    const patch = Object.fromEntries(Object.entries(this.arrangement).filter(([key, value]) => previous[key as keyof Arrangement] !== value));
    this.broadcast({ type: "synth:state", snapshot: false, revision: ++this.revision, patch, pending: this.queue() });
  }

  private record(change: Change, event: SynthEvent["event"], timestamp: number): void {
    const { id, actor, summary, patch, prompt, quantize, targetTick } = change;
    const message: SynthEvent = {
      type: "synth:event", id, timestamp, actor, event, summary,
      intent: { ...patch, prompt, quantize, targetTick },
    };
    this.recentEvents.push(message);
    if (this.recentEvents.length > MAX_RECENT_EVENTS) this.recentEvents.shift();
    this.broadcast(message);
  }

  private broadcast(message: SynthMessage): void {
    for (const send of this.clients.values()) send(message);
  }
}
