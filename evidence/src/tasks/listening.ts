import { z } from "zod";
import { callTool, connect, startBaselineServer } from "../lib/mcp.js";
import { Link } from "../lib/net.js";
import { now, random, sleep, sleepUntil, spread, watchEventLoop } from "../lib/util.js";
import { openAudio, startRealtimeServer } from "../realtime-adapter.js";

export const CHUNKS_MS = [100, 250, 500, 1000, 2000, 5000];
export const RTTS_MS = [0, 80];
const RATE = 8000;
const FRAME = RATE / 50; // 20 ms
const WORDS = 24;

// ---- A spoken utterance with exact word times ----------------------------------------------------
// Each "word" is a pair of tones, so a few lines of arithmetic stand in for a speech model. Every arm
// uses the same recogniser, so differences between arms come from how the audio got there.

const LOW = [697, 770, 852, 941];
const HIGH = [1209, 1336, 1477, 1633];

export function encodeMulaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  const magnitude = Math.min(32_635, Math.abs(sample)) + 132;
  const exponent = Math.floor(Math.log2(magnitude)) - 7;
  return ~(sign | (exponent << 4) | ((magnitude >> (exponent + 3)) & 15)) & 0xff;
}
export function decodeMulaw(byte: number): number {
  const value = ~byte & 0xff;
  const magnitude = ((((value & 15) << 3) + 132) << ((value >> 4) & 7)) - 132;
  return value & 0x80 ? -magnitude : magnitude;
}

export function utterance(seed: number): { audio: Buffer; words: Array<{ word: number; endMs: number }> } {
  const next = random(seed);
  const words: Array<{ word: number; endMs: number }> = [];
  const samples: number[] = Array<number>(RATE * 0.3).fill(0);
  for (let i = 0; i < WORDS; i += 1) {
    const word = Math.floor(next() * 16);
    const length = Math.round(RATE * (0.18 + next() * 0.25));
    for (let n = 0; n < length; n += 1) {
      const t = n / RATE;
      samples.push(8000 * (Math.sin(2 * Math.PI * LOW[word >> 2]! * t) + Math.sin(2 * Math.PI * HIGH[word & 3]! * t)));
    }
    words.push({ word, endMs: (samples.length / RATE) * 1000 });
    for (let n = Math.round(RATE * (0.08 + next() * 0.4)); n > 0; n -= 1) samples.push(0);
  }
  while (samples.length % FRAME) samples.push(0);
  return { audio: Buffer.from(samples.map((sample) => encodeMulaw(Math.round(sample + (next() - 0.5) * 200)))), words };
}

/** Reports a word once the sound after it goes quiet. Works on 20 ms frames, however the audio was cut up. */
export class Recogniser {
  readonly words: number[] = [];
  private rest = Buffer.alloc(0);
  private votes: number[] = [];
  private quiet = 0;

  push(mulaw: Buffer): void {
    let data = Buffer.concat([this.rest, mulaw]);
    for (; data.length >= FRAME; data = data.subarray(FRAME)) this.frame(data.subarray(0, FRAME));
    this.rest = Buffer.from(data);
  }
  private frame(mulaw: Buffer): void {
    const samples = Array.from(mulaw, decodeMulaw);
    const level = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / FRAME);
    if (level > 2000) {
      const loudest = (tones: number[]) => {
        const powers = tones.map((tone) => goertzel(samples, tone));
        return powers.indexOf(Math.max(...powers));
      };
      this.votes.push(loudest(LOW) * 4 + loudest(HIGH));
      this.quiet = 0;
    } else if (this.votes.length && (this.quiet += 1) >= 2) {
      const counts = new Map<number, number>();
      for (const vote of this.votes) counts.set(vote, (counts.get(vote) ?? 0) + 1);
      this.words.push([...counts].sort((a, b) => b[1] - a[1])[0]![0]);
      this.votes = [];
    }
  }
}
function goertzel(samples: number[], tone: number): number {
  const k = 2 * Math.cos((2 * Math.PI * tone) / RATE);
  let a = 0;
  let b = 0;
  for (const sample of samples) [a, b] = [sample + k * a - b, a];
  return a * a + b * b - k * a * b;
}

const say = (words: number[]) => words.map((word) => `word${word}`).join(" ");

// ---- The arms ------------------------------------------------------------------------------------

interface Heard { count: number; at: number; chars: number }

export async function runListening(seed: number) {
  const { audio, words } = utterance(seed);
  const speechMs = (audio.length / RATE) * 1000;
  const streams = new Map<string, { recogniser: Recogniser; next: number; waiting: Map<number, Buffer>; sent: number }>();
  const baseline = await startBaselineServer({ name: "speech", register: (server) => {
    server.registerTool("transcribe", {
      description: "Transcribes a finished recording.", inputSchema: z.object({ audio: z.string() }),
    }, async ({ audio: data }) => {
      const recogniser = new Recogniser();
      recogniser.push(Buffer.from(data, "base64"));
      return { content: [{ type: "text", text: say(recogniser.words) }] };
    });
    server.registerTool("transcribe_chunk", {
      description: "Takes the next part of a recording in progress and returns the words recognised since the last call.",
      inputSchema: z.object({ stream: z.string(), sequence: z.number().int(), audio: z.string() }),
    }, async ({ stream, sequence, audio: data }) => {
      const state = streams.get(stream) ?? { recogniser: new Recogniser(), next: 0, waiting: new Map(), sent: 0 };
      streams.set(stream, state);
      // Calls may overlap on a slow link, so put the parts back in order.
      state.waiting.set(sequence, Buffer.from(data, "base64"));
      for (let part = state.waiting.get(state.next); part; part = state.waiting.get(state.next)) {
        state.recogniser.push(part);
        state.waiting.delete(state.next);
        state.next += 1;
      }
      const fresh = state.recogniser.words.slice(state.sent);
      state.sent = state.recogniser.words.length;
      return { content: fresh.length ? [{ type: "text", text: say(fresh) }] : [] };
    });
  } });

  const listen = (minGapMs: number) => (send: (text: string) => void) => {
    const recogniser = new Recogniser();
    let known = 0;
    let last = -Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => { timer = undefined; last = now(); send(say(recogniser.words)); };
    return {
      audio: (mulaw: Buffer) => {
        recogniser.push(mulaw);
        if (recogniser.words.length === known) return;
        known = recogniser.words.length;
        if (timer) return;
        const wait = last + minGapMs - now();
        if (wait <= 0) flush();
        else timer = setTimeout(flush, wait);
      },
      close: () => clearTimeout(timer),
    };
  };
  const realtime = await startRealtimeServer({ audio: [
    { id: "speech", title: "Speech, answers at once", listen: listen(0) },
    { id: "speech-paced", title: "Speech, at most two observations a second", listen: listen(500) },
  ] });

  interface Arm {
    arm: string; chunkMs: number | null; rttMs: number; heard: Heard[]; calls: number;
    onFrame: (frame: Buffer, index: number) => void; onEnd: () => void; settled: () => Promise<void>; wireBytes: () => number;
    close: () => Promise<void>; text: string;
  }
  const arms: Arm[] = [];

  for (const rttMs of RTTS_MS) {
    for (const chunkMs of [...CHUNKS_MS, null]) {
      const link = await Link.create(baseline.port, rttMs);
      const client = await connect(link.url());
      const base = link.bytes();
      const pending: Array<Promise<void>> = [];
      const stream = `${rttMs}-${chunkMs}`;
      let parts: Buffer[] = [];
      let sequence = 0;
      let count = 0;
      const arm: Arm = {
        arm: chunkMs === null ? "one-upload" : "chunked-tool", chunkMs, rttMs, heard: [], calls: 0, text: "",
        onFrame: (frame, index) => {
          parts.push(frame);
          if (chunkMs !== null && ((index + 1) * 20) % chunkMs < 20) flush();
        },
        onEnd: () => { if (parts.length) flush(); },
        settled: async () => { await Promise.all(pending); },
        wireBytes: () => { const total = link.bytes(); return total.up + total.down - base.up - base.down; },
        close: async () => { await client.close(); await link.close(); },
      };
      const flush = () => {
        const data = Buffer.concat(parts).toString("base64");
        parts = [];
        arm.calls += 1;
        const call = chunkMs === null
          ? callTool(client, "transcribe", { audio: data })
          : callTool(client, "transcribe_chunk", { stream, sequence: sequence++, audio: data });
        pending.push(call.then((result) => {
          const text = result.content[0]?.text;
          if (!text) return;
          count += text.split(" ").length;
          arm.text = `${arm.text} ${text}`.trim();
          arm.heard.push({ count, at: now(), chars: text.length });
        }));
      };
      arms.push(arm);
    }
  }
  for (const [name, source] of [["realtime", "speech"], ["realtime-paced", "speech-paced"]] as const) {
    const link = await Link.create(realtime.port);
    const heard: Heard[] = [];
    const arm: Arm = {
      arm: name, chunkMs: null, rttMs: 0, heard, calls: 1, text: "", onFrame: () => {}, onEnd: () => {},
      settled: () => sleep(700), wireBytes: () => 0, close: async () => {},
    };
    let dataBytes = 0;
    const connection = await openAudio(link.url(), source, (text) => {
      arm.text = text;
      dataBytes += text.length;
      heard.push({ count: text.split(" ").length, at: now(), chars: text.length });
    });
    arm.onFrame = (frame) => connection.send(frame);
    arm.wireBytes = () => { const setup = link.bytes(); return connection.stats.wireBytes + dataBytes + setup.up + setup.down; };
    arm.close = async () => { await connection.close(); await link.close(); };
    arms.push(arm);
  }

  await sleep(300);
  const eventLoop = watchEventLoop();
  const start = now();
  // A microphone: each 20 ms frame exists only once it has been spoken.
  for (let index = 0; (index + 1) * FRAME <= audio.length; index += 1) {
    await sleepUntil(start + (index + 1) * 20);
    const frame = audio.subarray(index * FRAME, (index + 1) * FRAME);
    for (const arm of arms) arm.onFrame(frame, index);
  }
  const stopped = now();
  for (const arm of arms) arm.onEnd();
  await Promise.all(arms.map((arm) => arm.settled()));
  const loop = eventLoop();

  const expected = say(words.map(({ word }) => word));
  const rows = arms.map((arm) => ({
    arm: arm.arm, chunkMs: arm.chunkMs, rttMs: arm.rttMs, calls: arm.calls, correct: arm.text === expected,
    delays: words.flatMap((word, index) => {
      const first = arm.heard.find((heard) => heard.count > index);
      return first ? [first.at - start - word.endMs] : [];
    }),
    beforeEndPercent: words.filter((_, index) => (arm.heard.find((heard) => heard.count > index)?.at ?? Infinity) < stopped).length / words.length * 100,
    wireKBPerMinute: arm.wireBytes() / 1024 / (speechMs / 60_000),
    resultChars: arm.heard.reduce((sum, heard) => sum + heard.chars, 0),
  }));
  await Promise.all(arms.map((arm) => arm.close()));
  await Promise.all([baseline.close(), realtime.close()]);
  return { seed, speechSeconds: speechMs / 1000, words: words.length, eventLoop: loop, arms: rows };
}

export function summariseListening(runs: Array<Awaited<ReturnType<typeof runListening>>>) {
  return runs[0]!.arms.map((first, index) => {
    const same = runs.map((run) => run.arms[index]!);
    const mean = (pick: (arm: typeof first) => number) => Math.round(same.reduce((sum, arm) => sum + pick(arm), 0) / same.length * 10) / 10;
    return {
      arm: first.arm, chunkMs: first.chunkMs, rttMs: first.rttMs, allCorrect: same.every((arm) => arm.correct),
      requestsPerMinute: Math.round(same.reduce((sum, arm, i) => sum + arm.calls / (runs[i]!.speechSeconds / 60), 0) / same.length * 10) / 10,
      wireKBPerMinute: mean((arm) => arm.wireKBPerMinute), beforeEndPercent: mean((arm) => arm.beforeEndPercent),
      resultCharsPerRun: Math.round(mean((arm) => arm.resultChars)),
      delayMs: spread(same.flatMap((arm) => arm.delays)), p50PerRunMs: same.map((arm) => spread(arm.delays)?.p50 ?? null),
    };
  });
}
