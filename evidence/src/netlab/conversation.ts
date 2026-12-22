/** The user talks to a server, hears it answer, and sometimes interrupts. */
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import type { WebSocket } from "ws";
import { callTool, connect } from "../lib/mcp.js";
import { random, spread } from "../lib/util.js";
import { pack, unpack } from "../tasks/listening.js";
import { openRealtime } from "../realtime-libwebrtc.js";
import { Window } from "./adapt.js";
import { clock, ticks, until } from "./clock.js";
import type { HostTask, Job, ServerTask, TaskDefinition } from "./job.js";
import { LiveSocket } from "./socket.js";
import { FRAME, level, Opus, RATE, rtcEar, rtcVoice } from "./sound.js";

const REPLY_MS = 3000;
/** Quiet that ends the user's turn, and speech that counts as an interruption. The same for every option. */
const TURN_END_MS = 300;
const INTERRUPT_MS = 60;
const LOUD = 1000;

const tone = (hz: number, ms: number): Int16Array => Int16Array.from({ length: (RATE * ms) / 1000 }, (_, n) => 9000 * Math.sin((2 * Math.PI * hz * n) / RATE));
const REPLY = tone(440, REPLY_MS);
let replyPackets: Buffer[] | undefined;

/** Decides when the user has finished and when they interrupt. Takes 20 ms of sound at a time. */
class Agent {
  private spoke = 0;
  private quiet = 0;
  private replyUntil = 0;
  reply = 0;
  constructor(private readonly start: (reply: number) => void, private readonly stop: (reply: number) => void) {}
  hear(samples: Int16Array): void {
    if (level(samples) > LOUD) {
      this.spoke += 20;
      this.quiet = 0;
      if (this.spoke === INTERRUPT_MS && clock() < this.replyUntil) { this.replyUntil = 0; this.stop(this.reply); }
      return;
    }
    if (!this.spoke) return;
    this.quiet += 20;
    if (this.quiet < TURN_END_MS) return;
    const real = this.spoke >= 200;
    this.spoke = this.quiet = 0;
    if (!real) return;
    this.reply += 1;
    this.replyUntil = clock() + REPLY_MS + 2000; // The host may still be playing.
    this.start(this.reply);
  }
}

// ---- Server --------------------------------------------------------------------------------------

/** One conversation for the options without WebRTC. The whole reply is ready at once, which favours them. */
class Talk {
  reply = 0;
  stopped = 0;
  private readonly opus = new Opus();
  private readonly early = new Map<number, Buffer>();
  private next = 0;
  private waiters = new Set<() => void>();
  onChange: () => void = () => {};
  private readonly agent = new Agent((reply) => { this.reply = reply; this.changed(); }, (reply) => { this.stopped = reply; this.changed(); });
  private changed() { this.onChange(); for (const wake of this.waiters) wake(); this.waiters.clear(); }
  push(first: number, packets: Buffer[]): void {
    packets.forEach((packet, index) => { if (first + index >= this.next) this.early.set(first + index, packet); });
    for (let packet = this.early.get(this.next); packet; packet = this.early.get(this.next)) {
      this.early.delete(this.next);
      this.next += 1;
      this.agent.hear(this.opus.decode(packet));
    }
  }
  get heard(): number { return this.next; }
  async until(ready: () => boolean, ms: number): Promise<void> {
    const end = clock() + ms;
    while (!ready() && clock() < end) {
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, end - clock()); this.waiters.add(() => { clearTimeout(timer); resolve(); }); });
    }
  }
}

let talk: Talk | undefined;
export const replyEvents = new EventsExtension();
const voiceEvent = replyEvents.registerEvent("conversation.voice", {
  emitOnly: true, description: "The next part of a spoken reply, or its end.",
  payloadSchema: z.object({ reply: z.number(), first: z.number(), audio: z.string(), stopped: z.number() }),
});

function serve(job: Job): ServerTask {
  if (!replyPackets) {
    const opus = new Opus();
    replyPackets = Array.from({ length: REPLY.length / FRAME }, (_, index) => opus.encode(REPLY.slice(index * FRAME, (index + 1) * FRAME)));
    opus.close();
  }
  const voice = replyPackets;
  const mine = talk = new Talk();
  if (job.arm === "tool-event") mine.onChange = () => {
    if (mine.stopped === mine.reply) return void voiceEvent.emit({ data: { reply: mine.reply, first: 0, audio: "", stopped: mine.stopped } });
    void (async () => { // Small parts first, so that the first sound does not wait for the rest.
      for (let first = 0, size = 5; first < voice.length; first += size, size = Math.min(25, size * 2)) {
        await voiceEvent.emit({ data: { reply: mine.reply, first, audio: pack(voice.slice(first, first + size)).toString("base64"), stopped: mine.stopped } });
      }
    })();
  };
  return {
    source: {
      source: { id: "assistant", title: "Assistant", profiles: ["webrtc"], data: ["app"],
        media: [{ kind: "audio", direction: "host-to-server" }, { kind: "audio", direction: "server-to-host" }] },
      onPeer: (link) => {
        let from: number | undefined;
        const now = clock();
        const out = rtcVoice(now, job.endAt, (index) => {
          if (from === undefined) return undefined;
          const at = (index - from) * 160;
          if (at >= REPLY.length) { from = undefined; return undefined; }
          return REPLY.subarray(at, at + 160);
        });
        link.addTrack(out.track);
        const position = () => Math.ceil((clock() - now) / 10);
        const agent = new Agent(() => { from = position(); }, () => { from = undefined; });
        let stop = () => {};
        link.onTrack((track) => { stop = rtcEar(track, (samples) => agent.hear(samples)); });
        return { close: () => stop() };
      },
    },
    onSocket: (socket: WebSocket) => {
      socket.on("error", () => {});
      let sent = 0;
      let stopped = mine.stopped;
      // Everything about the current reply again on a new connection: the host ignores what it has.
      mine.onChange = () => {
        if (socket.readyState !== socket.OPEN) return;
        if (mine.stopped > stopped) { stopped = mine.stopped; socket.send(JSON.stringify({ stopped })); }
        if (mine.reply > sent && mine.stopped < mine.reply) {
          sent = mine.reply;
          for (let first = 0; first < voice.length; first += 1) {
            const head = Buffer.alloc(8);
            head.writeUInt32BE(mine.reply);
            head.writeUInt32BE(first, 4);
            socket.send(Buffer.concat([head, voice[first]!]));
          }
        }
      };
      mine.onChange();
      socket.on("message", (data: Buffer) => {
        mine.push(data.readUInt32BE(0), [data.subarray(4)]);
        if (mine.heard % 5 === 0) socket.send(JSON.stringify({ heard: mine.heard }));
      });
    },
    finish: () => ({}),
  };
}

const register: TaskDefinition["register"] = (server) => {
  server.registerTool("say", {
    description: "Takes the next part of what the user is saying. Says which reply they interrupted, if any.",
    inputSchema: z.object({ first: z.number().int(), audio: z.string() }),
  }, async ({ first, audio }) => {
    talk!.push(first, unpack(Buffer.from(audio, "base64")));
    return { content: [], structuredContent: { stopped: talk!.stopped } };
  });
  server.registerTool("hear", {
    description: "The next part of the spoken reply after `reply` and `first`. Waits until there is one.",
    inputSchema: z.object({ reply: z.number().int(), first: z.number().int(), size: z.number().int(), stopped: z.number().int() }),
  }, async ({ reply, first, size, stopped }) => {
    const mine = talk!;
    const more = () => (mine.reply > mine.stopped && (mine.reply > reply || (mine.reply === reply && first < replyPackets!.length))) || mine.stopped > stopped;
    await mine.until(more, 10_000);
    const at = mine.reply > reply ? 0 : first;
    const audio = mine.reply > mine.stopped ? pack(replyPackets!.slice(at, at + size)).toString("base64") : "";
    return { content: [], structuredContent: { reply: mine.reply, first: at, audio, stopped: mine.stopped } };
  });
};

// ---- Host ----------------------------------------------------------------------------------------

/** Plays reply packets every 20 ms, and drops them at once when told that the reply has stopped. */
class Player {
  private readonly packets = new Map<number, Buffer>();
  private readonly opus = new Opus();
  reply = 0;
  stopped = 0;
  next = 0;
  constructor(start: number, end: number, private readonly heard: (loud: boolean, at: number) => void) {
    void ticks(start, 20, end, () => {
      const packet = this.packets.get(this.next);
      if (packet) { this.packets.delete(this.next); this.next += 1; }
      this.heard(packet ? level(this.opus.decode(packet)) > LOUD : false, clock());
    }).then(() => this.opus.close());
  }
  add(reply: number, first: number, packets: Buffer[]): void {
    if (reply < this.reply || reply <= this.stopped) return;
    if (reply > this.reply) { this.reply = reply; this.packets.clear(); this.next = 0; }
    packets.forEach((packet, index) => { if (first + index >= this.next) this.packets.set(first + index, packet); });
  }
  stop(reply: number): void {
    if (reply <= this.stopped) return;
    this.stopped = reply;
    if (this.reply <= reply) this.packets.clear();
  }
}

const host: HostTask = async (job, url) => {
  const rtt = job.condition.rttMs;
  const next = random(job.seed);
  const sounds: Array<{ at: number; loud: boolean }> = [];
  const hear = (loud: boolean, at: number) => sounds.push({ at, loud });
  const connecting = clock();
  let connectedAt = Infinity;
  let extra: Record<string, unknown> = {};
  let stop: () => void | Promise<void>;

  // The user's microphone. It is always on; `speaking` says whether anyone is talking.
  const mouth = tone(620, 4000);
  let speaking: { from: number; to: number } | undefined;
  const microphone = (at: number, size: number): Int16Array => {
    if (!speaking || at < speaking.from || at >= speaking.to) return new Int16Array(size);
    const offset = Math.floor((at - speaking.from) * RATE / 1000) % (mouth.length - size);
    return mouth.slice(offset, offset + size);
  };

  if (job.arm === "realtime") {
    const voice = rtcVoice(job.startAt - 500, job.endAt, () => microphone(clock() - 10, RATE / 100));
    let close = () => {};
    const link = await openRealtime(url, "audio", { tracks: [voice.track], onTrack: (track) => {
      close();
      close = rtcEar(track, (samples, _rate, at) => hear(level(samples) > LOUD, at));
    } });
    connectedAt = clock();
    stop = async () => {
      const inbound = (await link.stats()).find((entry) => entry.type === "inbound-rtp" && entry.kind === "audio") ?? {};
      extra = { reconnects: link.reconnects(), concealedMs: 1000 * inbound.totalSamplesDuration * inbound.concealedSamples / inbound.totalSamplesReceived,
        jitterBufferMs: 1000 * inbound.jitterBufferDelay / inbound.jitterBufferEmittedCount };
      close();
      await link.close();
    };
  } else {
    const opus = new Opus();
    const player = new Player(job.startAt, job.endAt, hear);
    const packets: Buffer[] = [];
    if (job.arm === "websocket") {
      let confirmed = 0;
      const send = (index: number) => { const head = Buffer.alloc(4); head.writeUInt32BE(index); socket.send(Buffer.concat([head, packets[index]!])); };
      const socket = new LiveSocket(url.replace("http", "ws").replace("/mcp", "/app"), 500 + 3 * rtt, (data, isBinary) => {
        if (isBinary) return player.add(data.readUInt32BE(0), data.readUInt32BE(4), [data.subarray(8)]);
        const message = JSON.parse(data.toString()) as { stopped?: number; heard?: number };
        if (message.stopped) player.stop(message.stopped);
        confirmed = Math.max(confirmed, message.heard ?? 0);
      }, () => { connectedAt = Math.min(connectedAt, clock()); for (let index = confirmed; index < packets.length; index += 1) send(index); }, job.startAt);
      void ticks(job.startAt - 500, 20, job.endAt, (index) => { packets.push(opus.encode(microphone(clock() - 20, FRAME))); send(index); });
      stop = () => { extra = { replaced: socket.replaced }; socket.close(); opus.close(); };
    } else {
      const events = new EventsClientExtension();
      const client = await connect(url, [events]);
      const ears = job.arm === "tool-event" ? await events.subscribe<{ reply: number; first: number; audio: string; stopped: number }>({ name: "conversation.voice", delivery: "push" }) : undefined;
      connectedAt = clock();
      let open = true;
      let calls = 0;
      const window = new Window(3 + Math.ceil(rtt / 100));
      let first = 0;
      const flush = () => {
        const ready = packets.length - first;
        if (!window.open || ready < 5 || !open) return;
        const from = first;
        first = packets.length;
        const audio = pack(packets.slice(from, first)).toString("base64");
        const started = clock();
        window.sent();
        let done = false;
        const attempt = () => {
          if (done || !open) return;
          calls += 1;
          void callTool(client, "say", { first: from, audio }).then((result) => {
            player.stop(result.structuredContent!.stopped as number);
            if (!done) { done = true; window.answered(clock() - started); flush(); }
          }, () => {});
          setTimeout(attempt, 400 + 3 * rtt);
        };
        attempt();
      };
      void ticks(job.startAt - 500, 20, job.endAt, () => { packets.push(opus.encode(microphone(clock() - 20, FRAME))); flush(); });
      const take = ({ reply, first: at, audio, stopped }: { reply: number; first: number; audio: string; stopped: number }) => {
        player.stop(stopped);
        if (audio) player.add(reply, at, unpack(Buffer.from(audio, "base64")));
      };
      if (ears) void (async () => { for await (const event of ears) take(event.data); })().catch(() => {});
      else {
        // One call waits for the next part. If it takes much longer than usual, a second one asks for the same.
        let want = { reply: 0, first: 0, size: 5 };
        const pull = async () => {
          while (open) {
            const asked = want;
            const ask = async () => {
              calls += 1;
              const result = (await callTool(client, "hear", { ...asked, stopped: player.stopped })).structuredContent as { reply: number; first: number; audio: string; stopped: number };
              take(result);
              if (want !== asked) return;
              const got = result.audio ? unpack(Buffer.from(result.audio, "base64")).length : 0;
              want = { reply: result.reply, first: got ? result.first + got : asked.first, size: result.reply > asked.reply ? 10 : Math.min(25, asked.size * 2) };
              // After an interruption nothing more of that reply is wanted.
              if (!got) want = { reply: result.reply, first: 10_000, size: 5 };
              if (want.first >= REPLY_MS / 20) want = { reply: result.reply, first: 10_000, size: 5 };
            };
            // In the middle of a reply an answer is due within a round trip.
            const middle = asked.first > 0 && asked.first < REPLY_MS / 20;
            const calling = ask().catch(() => until(clock() + 50));
            if (middle) await Promise.race([calling, until(clock() + 400 + 3 * rtt)]);
            else await calling;
          }
        };
        void pull();
      }
      stop = async () => { open = false; extra = { calls }; opus.close(); await ears?.cancel().catch(() => {}); await client.close(); };
    }
  }

  // The conversation. Every other reply is interrupted.
  const turns: Array<{ endedAt: number; interruptedAt?: number; firstSound?: number; lastSound?: number; gapMs?: number; longestGapMs?: number; stillPlaying?: boolean }> = [];
  await until(job.startAt);
  let interrupting: number | undefined;
  while (clock() < job.endAt - 7500) {
    const from = interrupting ?? clock() + 40;
    speaking = { from, to: from + 700 + next() * 600 };
    const endedAt = speaking.to;
    const turn: (typeof turns)[number] = { endedAt };
    turns.push(turn);
    interrupting = undefined;
    await until(endedAt);
    // The first sound that belongs to this reply: after a quiet moment since the turn ended.
    const limit = endedAt + 4000;
    while (clock() < limit) {
      const found = sounds.find(({ at, loud }) => loud && at > endedAt + TURN_END_MS);
      if (found) { turn.firstSound = found.at; break; }
      await until(clock() + 5);
    }
    if (turn.firstSound === undefined) continue;
    if (turns.length % 2 === 0) {
      await until(turn.firstSound + 1000 + next() * 400);
      turn.interruptedAt = interrupting = clock() + 5;
      // The next loop starts speaking at that time; what plays after it is counted at the end.
    } else await until(turn.firstSound + REPLY_MS + 700 + rtt);
  }
  await until(job.endAt);
  await stop();

  for (const turn of turns) {
    if (turn.firstSound === undefined) continue;
    const planned = turn.firstSound + REPLY_MS;
    const upTo = turn.interruptedAt === undefined ? planned + 1500 : turn.interruptedAt + 3500;
    // The next reply cannot start before the interrupting sentence and the quiet after it have ended.
    const following = turns[turns.indexOf(turn) + 1];
    const cut = Math.min(upTo, following ? following.endedAt + TURN_END_MS - 40 : Infinity);
    const loud = sounds.filter(({ at, loud: is }) => is && at >= turn.firstSound! && at < cut).map(({ at }) => at);
    turn.lastSound = loud.at(-1);
    const inside = loud.filter((at) => turn.interruptedAt === undefined || at <= turn.interruptedAt);
    const holes = inside.slice(1).map((at, index) => at - inside[index]! - 20).filter((ms) => ms > 25);
    turn.gapMs = holes.reduce((sum, ms) => sum + ms, 0);
    turn.longestGapMs = Math.max(0, ...holes);
  }
  const answered = turns.filter((turn) => turn.firstSound !== undefined);
  const replyDelays = answered.map((turn) => turn.firstSound! - turn.endedAt);
  const interrupted = answered.filter((turn) => turn.interruptedAt !== undefined);
  const stopDelays = interrupted.map((turn) => Math.max(0, turn.lastSound! - turn.interruptedAt!));
  return {
    connectMs: connectedAt - connecting, ...extra, turns: turns.length, unanswered: turns.length - answered.length,
    delays: replyDelays, replyMs: spread(replyDelays), stopDelays, stopMs: spread(stopDelays),
    gapMsPerReply: answered.length ? answered.reduce((sum, turn) => sum + turn.gapMs!, 0) / answered.length : null,
    longestGapMs: Math.max(0, ...answered.map((turn) => turn.longestGapMs!)),
  };
};

export const conversation: TaskDefinition = { arms: ["tool-poll", "tool-event", "websocket", "realtime"], seconds: 34, register, serve, host };
