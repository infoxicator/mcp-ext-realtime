/** The server listens to a user on a poor network, and sends back each word it recognises. */
import { z } from "zod";
import type { WebSocket } from "ws";
import { callTool, connect } from "../lib/mcp.js";
import { spread } from "../lib/util.js";
import { pack, unpack } from "../tasks/listening.js";
import { openRealtime } from "../realtime-libwebrtc.js";
import { Window } from "./adapt.js";
import { clock, ticks, until } from "./clock.js";
import type { HostTask, Job, ServerTask, TaskDefinition } from "./job.js";
import { LiveSocket } from "./socket.js";
import { align, FRAME, Opus, PcmRecogniser, rtcEar, rtcVoice, soundStats, speech } from "./sound.js";

const SECONDS = 30;
const PACKET_MS = 20;
/** The microphone is on, but quiet, before the user speaks. */
const LEAD_MS = 2400;

/** Puts numbered packets back in order and recognises them. Used by every option without WebRTC. */
class Listener {
  readonly recogniser = new PcmRecogniser();
  private readonly opus = new Opus();
  private readonly early = new Map<number, Buffer>();
  next = 0;
  readonly arrivals: number[] = [];
  /** `first` is the number of the first packet. Repeats do no harm. */
  push(first: number, packets: Buffer[]): void {
    packets.forEach((packet, index) => { if (first + index >= this.next) this.early.set(first + index, packet); });
    for (let packet = this.early.get(this.next); packet; packet = this.early.get(this.next)) {
      this.early.delete(this.next);
      this.recogniser.push(this.opus.decode(packet));
      this.arrivals.push(clock());
      this.next += 1;
    }
  }
  close(): void { this.opus.close(); }
}

let listener: Listener | undefined;

function serve(job: Job): ServerTask {
  const mine = listener = new Listener();
  let concealed: Record<string, unknown> = {};
  let stats: (() => Promise<any[]>) | undefined;
  const sockets = new Set<WebSocket>();
  if (job.arm === "realtime") void (async () => {
    await until(job.startAt);
    const before = await stats?.() ?? [];
    await until(job.startAt + SECONDS * 1000);
    concealed = soundStats(before, await stats?.() ?? []);
  })().catch(() => {});
  return {
    source: {
      source: { id: "speech", title: "Speech", profiles: ["webrtc"], media: [{ kind: "audio", direction: "host-to-server" }], data: ["app"] },
      onPeer: (link) => {
        const recogniser = new PcmRecogniser();
        let stop = () => {};
        stats = link.stats;
        link.onTrack((track) => {
          stop = rtcEar(track, (samples, rate) => { if (recogniser.push(samples, rate)) link.send({ word: recogniser.words.at(-1), recognisedAt: clock() }); });
        });
        return { close: () => stop() };
      },
    },
    onSocket: (socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      let known = -1;
      socket.on("message", (data: Buffer) => {
        if (known < 0) known = data.readUInt32BE(4); // Words the host already has.
        mine.push(data.readUInt32BE(0), [data.subarray(8)]);
        const { words } = mine.recogniser;
        socket.send(JSON.stringify({ next: mine.next, from: known, words: words.slice(known) }));
        known = words.length;
      });
    },
    finish: () => {
      const late = mine.arrivals.map((at, index) => at - job.startAt - (index + 1) * PACKET_MS);
      mine.close();
      return { audioLateMs: spread(late), concealed };
    },
  };
}

const register: TaskDefinition["register"] = (server) => {
  server.registerTool("transcribe_chunk", {
    description: "Takes the next part of a recording in progress. Returns the words recognised after the first `known`.",
    inputSchema: z.object({ first: z.number().int(), known: z.number().int(), audio: z.string() }),
  }, async ({ first, known, audio }) => {
    listener!.push(first, unpack(Buffer.from(audio, "base64")));
    const words = listener!.recogniser.words.slice(known);
    return { content: words.length ? [{ type: "text", text: words.join(" ") }] : [], structuredContent: { from: known } };
  });
};

const host: HostTask = async (job, url) => {
  const { pcm, words } = speech(job.seed, SECONDS);
  const heard: Array<{ word: number; at: number }> = [];
  /** `from` says where these words belong, so repeats and overlaps are harmless. */
  const hear = (from: number, fresh: number[]) => {
    fresh.forEach((word, index) => { if (from + index === heard.length) heard.push({ word, at: clock() }); });
  };
  /** Realtime only: how long the word spent on its way back. The rest of the delay is the user's audio. */
  const replyTook: number[] = [];
  const rtt = job.condition.rttMs;
  const connecting = clock();
  let connectedAt = Infinity;
  let extra: Record<string, unknown> = {};
  let stop: () => void | Promise<void>;
  const speakUntil = job.startAt + SECONDS * 1000;

  if (job.arm === "realtime") {
    // Sound exists only after it has been spoken, so each 10 ms goes out 10 ms late.
    const voice = rtcVoice(job.startAt + 10 - LEAD_MS, job.endAt, (index) => {
      const at = (index - LEAD_MS / 10) * 160;
      return at >= 0 && at < pcm.length ? pcm.subarray(at, at + 160) : undefined;
    });
    const link = await openRealtime(url, "audio", { tracks: [voice.track], onMessage: ({ word, recognisedAt }) => { heard.push({ word, at: clock() }); replyTook.push(clock() - recognisedAt); } });
    connectedAt = clock();
    stop = async () => { extra = { reconnects: link.reconnects() }; await link.close(); };
  } else {
    const opus = new Opus();
    const packets: Buffer[] = [];
    const record = (index: number) => packets.push(opus.encode(pcm.slice(index * FRAME, (index + 1) * FRAME)));
    if (job.arm === "websocket") {
      let confirmed = 0;
      const send = (index: number) => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(index);
        head.writeUInt32BE(heard.length, 4);
        socket.send(Buffer.concat([head, packets[index]!]));
      };
      const socket = new LiveSocket(url.replace("http", "ws").replace("/mcp", "/app"), 1000 + 2 * rtt, (data) => {
        const message = JSON.parse(data.toString()) as { next: number; from: number; words: number[] };
        confirmed = Math.max(confirmed, message.next);
        hear(message.from, message.words);
      }, () => { connectedAt = Math.min(connectedAt, clock()); for (let index = confirmed; index < packets.length; index += 1) send(index); }, job.startAt, speakUntil);
      // A packet is complete once its last sample has been spoken.
      void ticks(job.startAt + PACKET_MS, PACKET_MS, speakUntil + 1, (index) => { record(index); send(index); });
      stop = () => { extra = { replaced: socket.replaced }; socket.close(); opus.close(); };
    } else {
      const client = await connect(url);
      connectedAt = clock();
      let calls = 0;
      let repeats = 0;
      const call = async (first: number, last: number) => {
        calls += 1;
        const result = await callTool(client, "transcribe_chunk", { first, known: heard.length, audio: pack(packets.slice(first, last)).toString("base64") });
        const text = result.content[0]?.text;
        if (text) hear(result.structuredContent!.from as number, text.split(" ").map(Number));
      };
      if (job.arm === "tool-250ms") {
        // The plain version: a call every 250 ms, whatever the network does.
        let first = 0;
        void ticks(job.startAt + PACKET_MS, PACKET_MS, speakUntil + 1, (index) => {
          record(index);
          if ((index + 1) * PACKET_MS % 250 >= PACKET_MS && index + 1 < pcm.length / FRAME) return;
          void call(first, index + 1).catch(() => {});
          first = index + 1;
        });
      } else {
        // The strongest version: 100 ms parts, larger when the link is slow, and repeated on a new connection when late.
        const window = new Window(3 + Math.ceil(rtt / 100));
        let first = 0;
        const deliver = async (from: number, to: number) => {
          let done = false;
          let attempts = 0;
          const attempt = async (): Promise<void> => {
            attempts += 1;
            if (attempts > 1) repeats += 1;
            await call(from, to).catch(() => {});
            done = true;
          };
          const started = clock();
          window.sent();
          const running = [attempt()];
          while (!done && clock() < job.endAt) {
            await Promise.race([Promise.any(running), until(started + attempts * (400 + 3 * rtt))]);
            if (!done && attempts < 4 && clock() >= started + attempts * (400 + 3 * rtt)) running.push(attempt());
          }
          window.answered(clock() - started);
          flush();
        };
        const flush = () => {
          const ready = packets.length - first;
          if (!window.open || !ready || (ready < 5 && clock() < speakUntil)) return;
          const from = first;
          first = packets.length;
          void deliver(from, first);
        };
        void ticks(job.startAt + PACKET_MS, PACKET_MS, speakUntil + 1, (index) => { record(index); flush(); });
      }
      stop = async () => { extra = { calls, repeats }; opus.close(); await client.close(); };
    }
  }
  await until(job.endAt);
  await stop();
  const { delays, missing, wrong } = align(words, heard, job.startAt);
  return { connectMs: connectedAt - connecting, ...extra, words: words.length, delays, delayMs: spread(delays), replyTook, wordsLostPercent: 100 * missing / words.length, wrongWords: wrong };
};

export const listening: TaskDefinition = { arms: ["tool-250ms", "tool-adaptive", "websocket", "realtime"], seconds: SECONDS + 3, register, serve, host };
