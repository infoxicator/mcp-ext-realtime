import { displayName, quote, RecentChanges, type Actor } from "@mcp-realtime/demo-state";
import { activeChord, applyArrangement, defaultArrangement, summarizePatch } from "./arrangement.js";
import { position, stepDurationMs, STEPS_PER_BAR, STEPS_PER_BEAT } from "./music.js";
import type { Arrangement, PatchInput, QueuedChange, SynthClock, SynthEvent, SynthMessage, SynthPatch } from "./protocol.js";

const MAX_PENDING_CHANGES = 64;
const MAX_RECENT_EVENTS = 12;
type Send = (message: SynthMessage) => void;
type Change = Omit<QueuedChange, "actor"> & { actor: Actor; patch: SynthPatch; prompt?: string };
type Touch = { setting: string; revision: number; actor: Actor };

/** The settings a patch changes, such as "stems.bass.level". A preset changes all of them. */
function settingsOf(patch: SynthPatch): string[] {
  if (patch.preset) return ["*"];
  const { bars, stems, ...groups } = patch;
  const named = Object.entries({ ...groups, ...Object.fromEntries(Object.entries(stems ?? {}).map(([name, stem]) => [`stems.${name}`, stem])) });
  return [
    ...(bars ? ["bars"] : []),
    ...named.flatMap(([group, settings]) => Object.entries(settings ?? {})
      .flatMap(([name, value]) => value === undefined ? [] : [`${group}.${name}`])),
  ];
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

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
  private readonly touched = new Map<string, Touch>();
  private readonly changes: RecentChanges;

  /** `onChange` runs after each change to what `describe()` says. */
  constructor(private readonly onChange: () => void = () => {}, private readonly now = () => performance.timeOrigin + performance.now()) {
    this.stepAt = now();
    this.changes = new RecentChanges(onChange);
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

  /**
   * The state for a model. The bar and beat playing now are not in it, because they never stop changing.
   * `disco_get_state` returns them.
   */
  describe(): string {
    const { transport, bars, stems, melody, fx, visuals } = this.arrangement;
    return [
      `Disco Studio, revision ${this.revision}: ${transport.playing ? "playing" : "paused"} at ${transport.bpm} BPM, `
        + `swing ${percent(transport.swing)}, key ${transport.key}, ${transport.style} groove`,
      `Chords, one per bar: ${bars.join(" | ")}`,
      "Stems:",
      ...Object.entries(stems).map(([name, { enabled, level, ...rest }]) => {
        const solo = "solo" in rest && rest.solo ? ", solo" : "";
        const sound = [("timbre" in rest && rest.timbre) || "", ("pattern" in rest && rest.pattern) || ""].filter(Boolean).map((part) => `, ${part}`);
        return `- ${name}: ${enabled ? "on" : "muted"}${solo}, level ${percent(level)}${sound.join("")}`;
      }),
      `Melody: ${melody.notes.length ? melody.notes.join(" ") : "the generated riff"}${melody.lyrics ? `, lyrics ${quote(melody.lyrics, 200)}` : ""}`,
      `Effects: filter ${fx.filterCutoffHz} Hz with resonance ${fx.filterResonance}, phaser ${percent(fx.phaserDepth)}, `
        + `reverb ${percent(fx.reverbMix)}, sidechain ${percent(fx.sidechainPump)}`,
      `Visuals: ${visuals.theme}, ${visuals.palette.join(" ")}, intensity ${percent(visuals.intensity)}`,
      "",
      this.pending.length ? "Queued, not heard yet:" : "Nothing is queued.",
      ...this.pending.map(({ actor, summary, targetTick }) =>
        `- ${summary}, from ${this.where(targetTick)} (${displayName(actor.caller)}, ${actor.via})`),
      "",
      this.changes.describe(),
    ].join("\n");
  }

  where(tick: number): string {
    const { bar, beat } = position(tick);
    return `bar ${bar}, beat ${beat}`;
  }

  close(): void {
    this.changes.close();
  }

  /** Throws the reason when the change can't take effect. */
  submit(input: PatchInput, actor: Actor): { change: QueuedChange; status: "applied" | "queued" } {
    const now = this.now();
    this.advance(now);
    const { quantize = this.defaultQuantize(input), prompt, revision, ...patch } = input;
    const summary = summarizePatch(patch);
    if (!summary) throw new Error("Specify at least one arrangement change.");
    const settings = settingsOf(patch);
    if (revision !== undefined) this.refuseOutdated(settings, revision, actor);
    // Chords and presets start the progression again, so they have an effect even when they are the same.
    if (!patch.bars && !patch.preset && !this.pending.length
      && JSON.stringify(applyArrangement(this.arrangement, patch, 0)) === JSON.stringify(this.arrangement)) {
      throw new Error("The groove is already like that.");
    }
    const immediate = !this.arrangement.transport.playing || quantize === "immediate";
    if (!immediate && this.pending.length >= MAX_PENDING_CHANGES) throw new Error("The transition queue is full.");
    const interval = quantize === "next-bar" ? STEPS_PER_BAR : STEPS_PER_BEAT;
    const targetTick = immediate ? this.tick : (Math.floor(this.tick / interval) + 1) * interval;
    const entry: Change = { id: ++this.nextChangeId, targetTick, quantize, summary, actor, patch, prompt };
    const change = this.queued(entry);
    if (prompt) this.record(entry, "prompt", now);
    for (const setting of settings) this.touched.set(setting, { setting, revision: this.revision + 1, actor });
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

  private refuseOutdated(settings: string[], revision: number, actor: Actor): void {
    if (revision > this.revision) throw new Error(`The groove is at revision ${this.revision}, not ${revision}. Read it again.`);
    const clash = [...this.touched.values()].find((touch) => touch.revision > revision
      && (touch.actor.caller !== actor.caller || touch.actor.via !== actor.via)
      && (touch.setting === "*" || settings.includes("*") || settings.includes(touch.setting)));
    if (!clash) return;
    throw new Error(`You saw revision ${revision}, but in revision ${clash.revision} ${displayName(clash.actor.caller)} changed `
      + `${clash.setting === "*" ? "the whole groove" : clash.setting} (${clash.actor.via}). Read the groove and decide again.`);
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
    this.record(change, "patch", at);
    this.changes.add(change.actor, `changed ${change.summary}${change.prompt ? `, asked for ${quote(change.prompt)}` : ""}`);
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
    return this.pending.map((change) => this.queued(change));
  }

  private queued({ patch: _, prompt: _prompt, actor, ...change }: Change): QueuedChange {
    return { ...change, actor: { name: displayName(actor.caller), via: actor.via } };
  }

  private publishState(previous: Arrangement): void {
    const patch = Object.fromEntries(Object.entries(this.arrangement).filter(([key, value]) => previous[key as keyof Arrangement] !== value));
    this.broadcast({ type: "synth:state", snapshot: false, revision: ++this.revision, patch, pending: this.queue() });
    this.onChange();
  }

  private record(change: Change, event: SynthEvent["event"], timestamp: number): void {
    const { id, actor, summary, patch, prompt, quantize, targetTick } = change;
    const message: SynthEvent = {
      type: "synth:event", id, timestamp, actor: { name: displayName(actor.caller), via: actor.via }, event, summary,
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
