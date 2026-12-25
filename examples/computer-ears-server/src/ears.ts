import type { RtpPacket } from "werift";
import { FRAME, OpusSender, RATE } from "./audio.js";
import type { Computer } from "./computer.js";

/** How much of the past a clip can still reach. */
const KEEP_SECONDS = 30;
export const MAX_CLIP_SECONDS = 15;
/** After a clip, hearing goes on this long, so that the next clip can follow without a gap. */
const LINGER_MS = 10_000;
/** An app is quiet when nothing above this level (of 1) came for a second. */
const QUIET = 0.001;

/** Hears one app while someone listens, and stops when nobody does. */
class Hearing {
  /** The newest sound. `end` is its last sample, counted since the server started. */
  private readonly recent = new Int16Array(KEEP_SECONDS * RATE);
  private readonly start: number;
  private end: number;
  private rest = new Int16Array(0);
  private opus?: OpusSender;
  private readonly listeners = new Set<(packet: RtpPacket) => void>();
  private loudAt = -Infinity;
  private stop?: () => void;
  users = 0;
  ended?: string;
  heard = false;
  playing = false;

  constructor(readonly app: string, private readonly changed: () => void) {
    this.start = this.end = Math.round(performance.now() / 1000 * RATE);
  }

  async open(computer: Computer) {
    const stop = await computer.hear(this.app, (samples) => this.push(samples), (why) => {
      this.ended = why;
      this.playing = false;
      this.changed();
    });
    if (this.users === 0) stop();
    else this.stop = stop;
  }

  close() {
    this.stop?.();
    this.opus?.close();
    this.opus = undefined;
  }

  private push(samples: Int16Array) {
    for (let i = 0; i < samples.length; i++) this.recent[(this.end + i) % this.recent.length] = samples[i];
    this.end += samples.length;
    if (samples.some((sample) => Math.abs(sample) > QUIET * 32768)) this.loudAt = this.end;
    const playing = this.end - this.loudAt < RATE;
    if (playing !== this.playing) {
      this.playing = playing;
      this.heard ||= playing;
      this.changed();
    }
    if (this.listeners.size === 0) return void (this.rest = new Int16Array(0));
    const all = new Int16Array(this.rest.length + samples.length);
    all.set(this.rest);
    all.set(samples, this.rest.length);
    let at = 0;
    for (; at + FRAME <= all.length; at += FRAME) {
      const packet = (this.opus ??= new OpusSender()).packet(all.slice(at, at + FRAME));
      for (const listener of this.listeners) listener(packet);
    }
    this.rest = all.slice(at);
  }

  listen(onPacket: (packet: RtpPacket) => void) {
    this.listeners.add(onPacket);
    return () => { this.listeners.delete(onPacket); };
  }

  /** `seconds` of sound from now. With `after`, everything since then, and at least `seconds`. Waits for what has not been played yet. */
  async clip(seconds: number, after?: number): Promise<{ samples: Int16Array; from: number; to: number; missed: number }> {
    const wanted = after === undefined ? this.end : Math.round(after * RATE);
    const oldest = Math.max(this.start, this.end - this.recent.length);
    const from = Math.min(this.end, Math.max(oldest, wanted));
    const to = Math.max(from + Math.round(seconds * RATE), Math.min(this.end, from + MAX_CLIP_SECONDS * RATE));
    const deadline = performance.now() + seconds * 1000 + 5_000;
    while (this.end < to) {
      if (this.ended) throw new Error(this.ended);
      if (performance.now() > deadline) throw new Error(`No sound came from ${this.app}.`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const samples = Int16Array.from({ length: to - from }, (_, i) => this.recent[(from + i) % this.recent.length]);
    return { samples, from: from / RATE, to: to / RATE, missed: after === undefined ? 0 : Math.max(0, from - wanted) / RATE };
  }
}
export type { Hearing };

export class Ears {
  private readonly open = new Map<string, { hearing: Hearing; ready: Promise<void> }>();

  constructor(private readonly computerOf: (app: string) => Computer, private readonly changed: () => void) {}

  /** Hears an app until `leave` is called. Everyone who hears the same app shares one recording. */
  async join(app: string): Promise<{ hearing: Hearing; leave: () => void }> {
    let entry = this.open.get(app);
    if (!entry || entry.hearing.ended) {
      const hearing = new Hearing(app, this.changed);
      entry = { hearing, ready: Promise.resolve() };
      this.open.set(app, entry);
      hearing.users++;
      entry.ready = hearing.open(this.computerOf(app));
    } else entry.hearing.users++;
    const { hearing } = entry;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      if (--hearing.users > 0) return;
      hearing.close();
      if (this.open.get(app)?.hearing === hearing) this.open.delete(app);
    };
    try {
      await entry.ready;
    } catch (error) {
      leave();
      throw error;
    }
    return { hearing, leave };
  }

  async clip(app: string, seconds: number, after?: number) {
    const { hearing, leave } = await this.join(app);
    try {
      return await hearing.clip(seconds, after);
    } finally {
      setTimeout(leave, LINGER_MS).unref();
    }
  }

  close() {
    for (const { hearing } of this.open.values()) hearing.close();
    this.open.clear();
  }
}
