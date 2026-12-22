import OpusScript from "opusscript";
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

export const LOW = [697, 770, 852, 941];
export const HIGH = [1209, 1336, 1477, 1633];

/** The same Opus packets go to every arm, 20 ms each, as a browser would send them. */
export function utterance(seed: number): { packets: Buffer[]; words: Array<{ word: number; endMs: number }> } {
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
  const opus = new OpusScript(RATE, 1, OpusScript.Application.VOIP);
  opus.setBitrate(24_000);
  const packets = [];
  for (let offset = 0; offset < samples.length; offset += FRAME) {
    const pcm = Int16Array.from(samples.slice(offset, offset + FRAME), (sample) => sample + (next() - 0.5) * 200);
    packets.push(Buffer.from(opus.encode(Buffer.from(pcm.buffer), FRAME)));
  }
  opus.delete();
  return { packets, words };
}

/** Reports a word once the sound after it goes quiet. Takes 20 ms Opus packets in order. */
export class Recogniser {
  readonly words: number[] = [];
  private readonly opus = new OpusScript(RATE, 1, OpusScript.Application.VOIP);
  private votes: number[] = [];
  private quiet = 0;

  /** Frees the decoder. It lives in WebAssembly memory, which is not collected. */
  close(): void { this.opus.delete(); }

  push(packet: Buffer): void {
    const pcm = this.opus.decode(packet);
    const samples = Array.from({ length: FRAME }, (_, index) => pcm.readInt16LE(index * 2));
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
export function goertzel(samples: ArrayLike<number> & Iterable<number>, tone: number, rate = RATE): number {
  const k = 2 * Math.cos((2 * Math.PI * tone) / rate);
  let a = 0;
  let b = 0;
  for (const sample of samples) [a, b] = [sample + k * a - b, a];
  return a * a + b * b - k * a * b;
}

/** Packets in one upload, each with a two-byte length: less overhead than any container format. */
export const pack = (packets: Buffer[]) => Buffer.concat(packets.flatMap((packet) => {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(packet.length);
  return [length, packet];
}));
export function unpack(data: Buffer): Buffer[] {
  const packets = [];
  for (let offset = 0; offset < data.length;) {
    const end = offset + 2 + data.readUInt16BE(offset);
    packets.push(data.subarray(offset + 2, end));
    offset = end;
  }
  return packets;
}

const say = (words: number[]) => words.map((word) => `word${word}`).join(" ");

// ---- The arms ------------------------------------------------------------------------------------

interface Heard { count: number; at: number; chars: number }

export async function runListening(seed: number) {
  const { packets, words } = utterance(seed);
  const speechMs = packets.length * 20;
  const streams = new Map<string, { recogniser: Recogniser; next: number; waiting: Map<number, Buffer>; sent: number }>();
  const baseline = await startBaselineServer({ name: "speech", register: (server) => {
    server.registerTool("transcribe", {
      description: "Transcribes a finished recording.", inputSchema: z.object({ audio: z.string() }),
    }, async ({ audio: data }) => {
      const recogniser = new Recogniser();
      for (const packet of unpack(Buffer.from(data, "base64"))) recogniser.push(packet);
      recogniser.close();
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
        for (const packet of unpack(part)) state.recogniser.push(packet);
        state.waiting.delete(state.next);
        state.next += 1;
      }
      const fresh = state.recogniser.words.slice(state.sent);
      state.sent = state.recogniser.words.length;
      return { content: fresh.length ? [{ type: "text", text: say(fresh) }] : [] };
    });
  } });

  const live: Recogniser[] = [];
  const listen = (send: (text: string) => void) => {
    const recogniser = new Recogniser();
    live.push(recogniser);
    let known = 0;
    return (packet: Buffer) => {
      recogniser.push(packet);
      if (recogniser.words.length === known) return;
      known = recogniser.words.length;
      send(say(recogniser.words));
    };
  };
  const realtime = await startRealtimeServer({ audio: [
    { id: "speech", title: "Speech, answered with observations", listen },
    { id: "speech-unpaced", title: "Speech, answered without the observation limit", send: "app", listen },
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
        const data = pack(parts).toString("base64");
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
  for (const [name, source] of [["realtime-observations", "speech"], ["realtime-unpaced", "speech-unpaced"]] as const) {
    const link = await Link.create(realtime.port);
    const heard: Heard[] = [];
    const arm: Arm = {
      arm: name, chunkMs: null, rttMs: 0, heard, calls: 0, text: "", onFrame: () => {}, onEnd: () => {},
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
  for (const [index, packet] of packets.entries()) {
    await sleepUntil(start + (index + 1) * 20);
    for (const arm of arms) arm.onFrame(packet, index);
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
  for (const recogniser of [...live, ...[...streams.values()].map((stream) => stream.recogniser)]) recogniser.close();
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
