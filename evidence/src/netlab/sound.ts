/** Generated speech, a recogniser that works on what was actually heard, and Opus for the arms without WebRTC. */
import OpusScript from "opusscript";
import { random } from "../lib/util.js";
import { goertzel, HIGH, LOW } from "../tasks/listening.js";
import { clock, ticks } from "./clock.js";
import { RTCAudioSink, RTCAudioSource } from "../realtime-libwebrtc.js";

export const RATE = 16_000;
/** 20 ms, the size of an Opus packet. */
export const FRAME = RATE / 50;
const TEN_MS = RATE / 100;

export interface Word { word: number; endMs: number }

/** Each word is a pair of tones. No two neighbours are the same, so that a lost word can be told from a repeat. */
export function speech(seed: number, seconds: number, leadMs = 0): { pcm: Int16Array; words: Word[] } {
  const next = random(seed);
  const pcm = new Int16Array(RATE * seconds);
  const words: Word[] = [];
  let at = Math.round((RATE * leadMs) / 1000);
  for (let previous = -1; ;) {
    const length = Math.round(RATE * (0.18 + next() * 0.25));
    if (at + length > pcm.length - RATE * 0.2) break;
    let word = Math.floor(next() * 16);
    if (word === previous) word = (word + 5) % 16;
    previous = word;
    for (let n = 0; n < length; n += 1) {
      const t = n / RATE;
      pcm[at + n] = 7000 * (Math.sin(2 * Math.PI * LOW[word >> 2]! * t) + Math.sin(2 * Math.PI * HIGH[word & 3]! * t));
    }
    at += length;
    words.push({ word, endMs: (at / RATE) * 1000 });
    at += Math.round(RATE * (0.12 + next() * 0.4));
  }
  return { pcm, words };
}

export const level = (samples: Int16Array): number => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
};

/** Reports a word after 40 ms of quiet. Takes sound in 20 ms steps. */
export class PcmRecogniser {
  readonly words: number[] = [];
  private votes: number[] = [];
  private quiet = 0;
  push(samples: Int16Array, rate = RATE): boolean {
    if (level(samples) > 1800) {
      const loudest = (tones: number[]) => {
        const powers = tones.map((tone) => goertzel(samples, tone, rate));
        return powers.indexOf(Math.max(...powers));
      };
      this.votes.push(loudest(LOW) * 4 + loudest(HIGH));
      this.quiet = 0;
      return false;
    }
    if (!this.votes.length || (this.quiet += 1) < 2) return false;
    const heard = this.votes;
    this.votes = [];
    if (heard.length < 3) return false; // A click, not a word.
    const counts = new Map<number, number>();
    for (const vote of heard) counts.set(vote, (counts.get(vote) ?? 0) + 1);
    this.words.push([...counts].sort((a, b) => b[1] - a[1])[0]![0]);
    return true;
  }
}

export class Opus {
  private readonly codec = new OpusScript(RATE, 1, OpusScript.Application.VOIP);
  constructor() { this.codec.setBitrate(24_000); }
  encode(pcm: Int16Array): Buffer { return Buffer.from(this.codec.encode(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), FRAME)); }
  decode(packet: Buffer): Int16Array {
    const out = this.codec.decode(packet);
    const pcm = new Int16Array(FRAME);
    for (let i = 0; i < FRAME; i += 1) pcm[i] = out.readInt16LE(i * 2);
    return pcm;
  }
  /** The decoder is in WebAssembly memory, which is not collected. */
  close(): void { this.codec.delete(); }
}

/** A libwebrtc microphone or voice. It asks for 10 ms at a time, in real time; no answer is silence. */
export function rtcVoice(start: number, end: number, next: (index: number) => Int16Array | undefined): { track: unknown; done: Promise<void> } {
  const source = new RTCAudioSource();
  const silence = new Int16Array(TEN_MS);
  const done = ticks(start, 10, end, (index) => {
    // A copy, because the native side keeps no reference but needs an exact buffer.
    const samples = Int16Array.from(next(index) ?? silence);
    source.onData({ samples, sampleRate: RATE, bitsPerSample: 16, channelCount: 1, numberOfFrames: TEN_MS });
  });
  return { track: source.createTrack(), done };
}

/** What a libwebrtc receiver plays, in 20 ms steps, after its own jitter buffer and concealment. */
export function rtcEar(track: unknown, hear: (samples: Int16Array, rate: number, at: number) => void): () => void {
  const sink = new RTCAudioSink(track);
  let held: Int16Array | undefined;
  sink.ondata = ({ samples, sampleRate }: { samples: Int16Array; sampleRate: number }) => {
    if (!held) { held = Int16Array.from(samples); return; }
    const both = new Int16Array(held.length + samples.length);
    both.set(held);
    both.set(samples, held.length);
    held = undefined;
    hear(both, sampleRate, clock());
  };
  return () => sink.stop();
}

/** Lines up what was heard with what was said, so that one lost word does not shift the rest. */
export function align(said: Word[], heard: Array<{ word: number; at: number }>, start: number): { delays: number[]; missing: number; wrong: number } {
  const rows = said.length + 1;
  const columns = heard.length + 1;
  const best = Array.from({ length: rows }, () => new Array<number>(columns).fill(0));
  const fits = (i: number, j: number) => said[i]!.word === heard[j]!.word && heard[j]!.at >= start + said[i]!.endMs - 60;
  for (let i = rows - 2; i >= 0; i -= 1) for (let j = columns - 2; j >= 0; j -= 1) {
    best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, fits(i, j) ? 1 + best[i + 1]![j + 1]! : 0);
  }
  const delays: number[] = [];
  for (let i = 0, j = 0; i < said.length && j < heard.length;) {
    if (fits(i, j) && best[i]![j] === 1 + best[i + 1]![j + 1]!) { delays.push(heard[j]!.at - start - said[i]!.endMs); i += 1; j += 1; }
    else if (best[i]![j] === best[i + 1]![j]) i += 1;
    else j += 1;
  }
  return { delays, missing: said.length - delays.length, wrong: heard.length - delays.length };
}

/** What the receiver made up between two readings of its statistics. Before and after there is nothing to receive. */
export function soundStats(before: any[], after: any[]): Record<string, number> {
  const inbound = (all: any[]) => all.find((entry) => entry.type === "inbound-rtp" && entry.kind === "audio") ?? {};
  const [a, b] = [inbound(before), inbound(after)];
  const change = (key: string) => (b[key] ?? 0) - (a[key] ?? 0);
  return {
    packetsLost: change("packetsLost"), concealmentEvents: change("concealmentEvents"),
    concealedMs: 1000 * change("concealedSamples") * change("totalSamplesDuration") / Math.max(1, change("totalSamplesReceived")),
    jitterBufferMs: 1000 * change("jitterBufferDelay") / Math.max(1, change("jitterBufferEmittedCount")),
  };
}
