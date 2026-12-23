/** A camera with a microphone, next to a machine. It knows nothing about other sensors or about maintenance. */
import { RealtimeRegistry, type RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import type { RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { MediaStreamTrack } from "werift";
import { z } from "zod";
import { downsample, FRAME, OpusSender, wav } from "../../../live-audio-server/src/audio.js";
import { vp8Packets } from "../../../../evidence/src/realtime-adapter.js";
import { describeSound } from "../sound.js";
import { iso, spreadOut, TIMED_DATA, TimedPingSchema, type TimedMessage } from "../timed.js";
import type { CameraConfig } from "../world.js";
import { FRAME_MS } from "./rates.js";
import { makeClip } from "./clip.js";
import { parseTime, play, runServer, ServerClock, SourceState, Tape, type Built } from "./kit.js";
import { machineSound, RATE } from "./machine-sound.js";

const CLIP_RATE = 16_000;
const SOUND_MS = 20;
/**
 * Above the size of any packet. werift 0.22.9 takes an RTP packet for STUN, and drops it, when its size less 20 equals its sequence number.
 * Sending it again does not help, so a camera that counts from 1 loses up to a second of pictures.
 */
const FIRST_SEQUENCE = 2000;
const time = z.string().optional().describe("ISO 8601 time on this server's clock");

async function build(config: CameraConfig): Promise<Built> {
  const clock = new ServerClock(config.clock);
  const clip = await makeClip(config);
  const pcm = machineSound(config);
  const registry = new RealtimeRegistry();
  const events = new EventsExtension({ emitBuffer: { maxEvents: 100, maxAgeMs: config.keepMs } });
  const lampChanged = events.registerEvent("warning_lamp_changed", {
    emitOnly: true, description: "The machine's warning lamp turned on or off.",
    payloadSchema: z.object({ on: z.boolean(), capturedAt: z.string(), clockErrorMs: z.number().nullable() }),
  });

  /** The clip and the sound can be shorter than the machine's life, and then start again. */
  const frame = (index: number) => index % clip.jpeg.length;
  const heard = (index: number) => { const at = index * FRAME % pcm.length; return pcm.subarray(at, at + FRAME); };
  const pictures = new Tape<Buffer>(clock, config.keepMs);
  const sound = new Tape<Int16Array>(clock, config.keepMs);
  const watchers = new Set<(index: number) => void>();
  const listeners = new Set<(index: number) => void>();
  let startAt = Infinity;

  /** Tells the host which moment an RTP timestamp stands for, now and every second, and answers its pings. */
  const timing = (kind: "audio" | "video", rate: number) => ({
    onConnect(connection: RealtimeServerConnection) {
      const send = () => {
        const index = Math.max(0, Math.floor((Date.now() - startAt) / 1000));
        const message: TimedMessage = { type: "timed/media", kind, rate, rtp: index * rate, capturedAt: clock.at(startAt + index * 1000) };
        if (Number.isFinite(startAt)) connection.sendApp(message);
      };
      send();
      const timer = setInterval(send, 1000);
      connection.signal.addEventListener("abort", () => clearInterval(timer), { once: true });
    },
    onApp(connection: RealtimeServerConnection, payload: unknown) {
      const ping = TimedPingSchema.safeParse(payload).data;
      if (ping) connection.sendApp({ type: "timed/clock", id: ping.id, now: clock.now(), errorMs: clock.errorMs } satisfies TimedMessage);
    },
  });

  const data: RealtimeSource["data"] = config.observations ? ["observations", "app"] : ["app"];
  const picture = new SourceState(clock, config.observations, () => registry.stateChanged("press-camera"), () => {
    const last = pictures.read({}).at(-1);
    return last ? { about: { capturedAt: iso(last.from), shows: "the newest picture" }, jpeg: last.data } : { about: { shows: "nothing yet" } };
  });
  registry.registerSource({
    id: "press-camera", title: "Camera at the press", description: "Ten pictures a second. Shows the press, its belt and its lights.",
    profiles: ["webrtc"], media: [{ kind: "video", direction: "server-to-host" }], data, interactions: [TIMED_DATA],
    stateResource: "press-camera://picture",
  }, {
    ...timing("video", 90_000),
    describeState: () => picture.read(),
    onPeer(connection, peer) {
      const track = new MediaStreamTrack({ kind: "video" });
      peer.addTransceiver(track, { direction: "sendonly" });
      let sequence = FIRST_SEQUENCE;
      let started = false;
      const watch = (index: number) => {
        // A decoder can only start at a complete picture, and every tenth one is.
        if (!(started ||= index % 10 === 0)) return;
        for (const packet of vp8Packets(clip.vp8[frame(index)]!, index * 90 * FRAME_MS)) {
          packet.header.sequenceNumber = sequence = (sequence + 1) & 0xffff;
          track.writeRtp(packet);
        }
      };
      watchers.add(watch);
      connection.signal.addEventListener("abort", () => { watchers.delete(watch); track.stop(); }, { once: true });
    },
  });

  const recent = (ms: number) => {
    const items = sound.read({ from: clock.now() - ms - SOUND_MS });
    return { items, samples: join(items.map(({ data }) => data)) };
  };
  const hearing = new SourceState(clock, config.observations, () => registry.stateChanged("press-microphone"), () => {
    const { items, samples } = recent(600);
    const [now] = describeSound(samples, CLIP_RATE, samples.length / CLIP_RATE * 1000);
    return { about: now ? { from: iso(items[0]!.from), capturedAt: iso(items.at(-1)!.to), sound: now } : { sound: "nothing yet" } };
  });
  registry.registerSource({
    id: "press-microphone", title: "Microphone at the press", description: "The sound of the press.",
    profiles: ["webrtc"], media: [{ kind: "audio", direction: "server-to-host" }], data, interactions: [TIMED_DATA],
    stateResource: "press-microphone://now",
  }, {
    ...timing("audio", RATE),
    describeState: () => hearing.read(),
    onPeer(connection, peer) {
      const track = new MediaStreamTrack({ kind: "audio" });
      peer.addTransceiver(track, { direction: "sendonly" });
      const sender = new OpusSender();
      let sequence = FIRST_SEQUENCE;
      const listen = (index: number) => {
        const packet = sender.packet(heard(index));
        packet.header.timestamp = index * FRAME;
        packet.header.sequenceNumber = sequence = (sequence + 1) & 0xffff;
        track.writeRtp(packet);
      };
      listeners.add(listen);
      connection.signal.addEventListener("abort", () => { listeners.delete(listen); sender.close(); track.stop(); }, { once: true });
    },
  });

  const answer = (data: Record<string, unknown>, blocks: CallToolResult["content"] = []): CallToolResult =>
    ({ content: [{ type: "text", text: JSON.stringify({ ...clock.stamp(), ...data }) }, ...blocks] });
  const readOnly = { readOnlyHint: true };

  function createServer() {
    const server = new McpServer({ name: "press-camera", version: "0.1.0" }, { extensions: [registry.createServerExtension(), events] });
    server.registerTool("camera_pictures", {
      title: "Recorded pictures of the press", annotations: readOnly,
      description: "Pictures from the recording of the press, oldest first, evenly spread over the time you ask for. Ask again for a shorter time to see more detail. "
        + "There are ten a second. Times are on this server's clock, and `asOf` is that clock now. Or pass `after` with the last `cursor` to get what is new.",
      inputSchema: z.object({ from: time, to: time, after: z.number().int().optional(), max: z.number().int().min(1).max(60).default(8) }),
    }, async ({ from, to, after, max }) => {
      const found = pictures.read({ after, from: parseTime(from), to: parseTime(to) });
      const chosen = after === undefined ? spreadOut(found, max) : found.slice(0, max);
      return answer({
        cursor: after === undefined ? pictures.cursor : chosen.at(-1)?.id ?? after, oldest: pictures.oldest && iso(pictures.oldest),
        available: found.length, pictures: chosen.map((item) => iso(item.from)),
      }, chosen.map(({ data }) => ({ type: "image", mimeType: "image/jpeg", data: data.toString("base64") })));
    });
    server.registerTool("machine_sound", {
      title: "Recorded sound of the press", annotations: readOnly,
      description: "The recorded sound of the press as WAV, up to 20 seconds. Times are on this server's clock, and `asOf` is that clock now. "
        + "Or pass `after` with the last `cursor` to get what is new.",
      inputSchema: z.object({ from: time, to: time, after: z.number().int().optional() }),
    }, async ({ from, to, after }) => {
      const found = sound.read({ after, from: parseTime(from), to: parseTime(to) }).slice(0, 20_000 / SOUND_MS);
      const range = found.length ? { from: iso(found[0]!.from), to: iso(found.at(-1)!.to) } : {};
      return answer({ cursor: found.at(-1)?.id ?? after ?? sound.cursor, oldest: sound.oldest && iso(sound.oldest), ...range },
        found.length ? [{ type: "audio", mimeType: "audio/wav", data: wav(join(found.map(({ data }) => data)), CLIP_RATE).toString("base64") }] : []);
    });
    return server;
  }

  return {
    name: "press-camera", registry, createServer,
    begin(at) {
      startAt = at;
      play(at, FRAME_MS, config.lengthMs, (index) => {
        const capturedAt = clock.at(at + index * FRAME_MS);
        pictures.add(capturedAt, capturedAt, clip.jpeg[frame(index)]!);
        for (const watch of watchers) watch(index);
        picture.measured();
        const on = clip.lampOn[frame(index)]!;
        if (index > 0 && on !== clip.lampOn[frame(index - 1)]) {
          void lampChanged.emit({ data: { on, capturedAt: iso(capturedAt), clockErrorMs: clock.errorMs } });
        }
      });
      play(at, SOUND_MS, config.lengthMs, (index) => {
        const from = clock.at(at + index * SOUND_MS);
        // Heard only once the 20 ms are over.
        setTimeout(() => {
          sound.add(from, from + SOUND_MS, downsample(heard(index), RATE / CLIP_RATE));
          for (const listen of listeners) listen(index);
          if (index % 10 === 0) hearing.measured();
        }, SOUND_MS);
      });
    },
  };
}

const join = (parts: Int16Array[]) => {
  const all = new Int16Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
};

runServer(build);
