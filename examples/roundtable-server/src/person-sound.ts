import { SOUND_FRAME_MS, SOUND_RATE, decodeSound, encodeSound, type ServerMessage } from "@mcp-realtime/conversation-profile";
import OpusScript from "opusscript";
import { RtpHeader, RtpPacket } from "werift";
import type { Listener } from "./speech-to-text.js";

const FRAME = SOUND_RATE * SOUND_FRAME_MS / 1000;
/** Opus in WebRTC counts time at 48 kHz, whatever the rate of the sound. */
const TIMESTAMP_STEP = 48_000 * SOUND_FRAME_MS / 1000;
/** A browser shows and hears WebRTC. Agents send plain PCM. This turns their turns into one track. */
export class Speaker {
  private readonly opus = new OpusScript(SOUND_RATE, 1, OpusScript.Application.VOIP);
  private readonly turns = new Map<string, Int16Array[]>();
  private sequence = Math.floor(Math.random() * 0x8000);
  private timestamp = Math.floor(Math.random() * 0x7fffffff);
  private next = performance.now();
  private readonly timer = setInterval(() => this.tick(), SOUND_FRAME_MS / 2);

  constructor(private readonly out: (packet: RtpPacket) => void) {}

  hear(bytes: Uint8Array): void {
    const frame = decodeSound(bytes);
    if (!frame) return;
    const key = `${frame.from}/${frame.turn}`;
    // Hold two frames first, because they do not arrive evenly.
    const queue = this.turns.get(key) ?? [new Int16Array(FRAME), new Int16Array(FRAME)];
    for (let at = 0; at < frame.pcm.length; at += FRAME) queue.push(frame.pcm.slice(at, at + FRAME));
    this.turns.set(key, queue);
  }
  /** Drops the sound of a stopped turn. */
  follow(message: ServerMessage): void {
    if (message.type === "conversation/cut") this.turns.delete(`${message.from}/${message.turn}`);
  }

  private tick() {
    const now = performance.now();
    if (now - this.next > 500) this.next = now;
    for (; this.next <= now; this.next += SOUND_FRAME_MS) {
      const mixed = new Int16Array(FRAME);
      for (const [key, queue] of this.turns) {
        const frame = queue.shift();
        frame?.forEach((sample, i) => { mixed[i] = Math.max(-32768, Math.min(32767, mixed[i]! + sample)); });
        if (!queue.length) this.turns.delete(key);
      }
      this.sequence = (this.sequence + 1) & 0xffff;
      this.timestamp = (this.timestamp + TIMESTAMP_STEP) >>> 0;
      const payload = this.opus.encode(Buffer.from(mixed.buffer), FRAME);
      this.out(new RtpPacket(new RtpHeader({
        payloadType: 111, sequenceNumber: this.sequence, timestamp: this.timestamp, ssrc: 1,
      }), Buffer.from(payload)));
    }
  }
  close(): void { clearInterval(this.timer); this.opus.delete(); }
}

const START_FRAMES = 6;
const QUIET_FRAMES = 35;
const KEEP_FRAMES = 12;

/** The quiet that ends a turn. */
export const QUIET_MS = QUIET_FRAMES * SOUND_FRAME_MS;

/** Makes turns of a person's microphone: one starts when they speak and ends when they are quiet for a moment. */
export class Microphone {
  private readonly opus = new OpusScript(SOUND_RATE, 1);
  private last?: number;
  private background = 0.005;
  private recent: Array<{ pcm: Int16Array; loud: boolean }> = [];
  private quiet = 0;
  private turn?: number;

  /** `start` begins a turn that stops whoever speaks, and gives its number. */
  constructor(private readonly out: { start: () => number; sound: (frame: Uint8Array, pcm: Int16Array) => void; end: (turn: number) => void }) {}

  receive({ header, payload }: RtpPacket): void {
    const ahead = this.last === undefined ? 1 : (header.sequenceNumber - this.last) & 0xffff;
    if (!payload.length || ahead === 0 || ahead > 0x8000) return;
    this.last = header.sequenceNumber;
    let bytes: Buffer;
    try { bytes = this.opus.decode(payload); } catch { return; }
    this.hear(new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
  }

  hear(pcm: Int16Array): void {
    const level = Math.sqrt(pcm.reduce((sum, sample) => sum + sample * sample, 0) / pcm.length) / 32768;
    // Follows quiet quickly and loud sound slowly, so that it settles on the background.
    this.background += (level - this.background) * (level < this.background ? 0.3 : 0.002);
    const loud = level > Math.max(0.012, this.background * 3);
    if (this.turn !== undefined) {
      this.out.sound(encodeSound({ from: 0, turn: this.turn, pcm }), pcm);
      this.quiet = loud ? 0 : this.quiet + 1;
      if (this.quiet < QUIET_FRAMES) return;
      this.out.end(this.turn);
      this.turn = undefined;
      this.recent = [];
      return;
    }
    this.recent = [...this.recent, { pcm, loud }].slice(-KEEP_FRAMES);
    if (this.recent.filter((frame) => frame.loud).length < START_FRAMES) return;
    this.quiet = 0;
    this.turn = this.out.start();
    // The first sounds of the first word came before it was clear that this is speech.
    for (const frame of this.recent) this.out.sound(encodeSound({ from: 0, turn: this.turn, pcm: frame.pcm }), frame.pcm);
  }
  close(): void {
    if (this.turn !== undefined) this.out.end(this.turn);
    this.turn = undefined;
    this.opus.delete();
  }
}

/** Longer than this, and the turn goes on without its words. Recognition usually takes a tenth of a second. */
const WORDS_MS = 1_500;

/**
 * Adds the words to a person's spoken turns. The sound goes out at once, and the turn stays open for the moment that it
 * takes to write down the last words. Someone who goes on in that moment continues the same turn.
 */
export class SpokenTurns {
  private open?: { turn: number; words: string; part: number };
  private listener?: Listener;

  constructor(
    private readonly out: { begin: () => number; sound: (frame: Uint8Array) => void; end: (turn: number, words: string) => void },
    private readonly listen: () => Listener | undefined = () => undefined,
  ) {}

  /** Recognition takes a moment to start, so this is called once there is a microphone. */
  prepare(): void { this.listener ??= this.listen(); }
  start(): number {
    this.prepare();
    this.open ??= { turn: this.out.begin(), words: "", part: 0 };
    this.open.part += 1;
    return this.open.turn;
  }
  sound(frame: Uint8Array, pcm: Int16Array): void { this.out.sound(frame); this.listener?.hear(pcm); }
  async end(): Promise<void> {
    const { open } = this;
    if (!open) return;
    const { part } = open;
    const late = new Promise<string>((resolve) => { setTimeout(resolve, WORDS_MS, "").unref(); });
    const words = this.listener ? await Promise.race([this.listener.end(), late]) : "";
    open.words = [open.words, words].filter(Boolean).join(" ");
    if (open.part === part) this.finish();
  }
  private finish() {
    const { open } = this;
    this.open = undefined;
    if (open) this.out.end(open.turn, open.words);
  }
  close(): void { this.finish(); this.listener?.close(); }
}
