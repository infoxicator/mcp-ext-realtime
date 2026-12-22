/** Watching video on a poor network. */
import { z } from "zod";
import type { WebSocket } from "ws";
import { callTool, connect } from "../lib/mcp.js";
import { toIvf } from "../lib/video.js";
import { spread } from "../lib/util.js";
import { openRealtime, RTCVideoSink, RTCVideoSource } from "../realtime-libwebrtc.js";
import { Ladder } from "./adapt.js";
import { clock, ticks, until } from "./clock.js";
import type { HostTask, Job, ServerTask, TaskDefinition } from "./job.js";
import { decodeVp8, encoded, FPS, FRAME_BITS, FRAMES, GOP, jpegs, LADDER, quality, rawFrame, readNumber } from "./picture.js";
import { LiveSocket } from "./socket.js";

const FRAME_MS = 1000 / FPS;
/** The first seconds are not scored: every option starts low and finds the speed of the link. */
const WARM_UP_MS = 7000;
const START_LEVEL = 3;
/** When this far behind live, stop waiting and go to the newest keyframe. */
const GIVE_UP_MS = 1000;

let versions: Buffer[][] = [];
let images: Buffer[] = [];
let job: Job;
/** Timers can fire a moment early, and must not find the frame they were set for missing. */
const newest = () => Math.min(FRAMES - 1, Math.floor((clock() - job.startAt + 2) / FRAME_MS));

function serve(next: Job): ServerTask {
  job = next;
  versions = versions.length ? versions : LADDER.map(encoded);
  images = images.length ? images : jpegs();
  return {
    source: {
      source: { id: "camera", title: "Camera", profiles: ["webrtc"], media: [{ kind: "video", direction: "server-to-host" }] },
      onPeer: ({ addTrack }) => {
        const camera = new RTCVideoSource();
        addTrack(camera.createTrack(), next.arm === "realtime-uncapped" ? undefined : LADDER.at(-1)); // The same highest rate as every other option.
        let open = true;
        const first = Math.max(0, newest() + 1);
        void ticks(job.startAt + first * FRAME_MS, FRAME_MS, job.endAt, (k) => {
          if (open && first + k < FRAMES) camera.onFrame({ width: 640, height: 360, data: rawFrame(first + k) });
        });
        return { close: () => { open = false; } };
      },
    },
    onSocket: (socket) => pushVideo(socket),
    finish: () => ({}),
  };
}

/** Sends each frame as soon as it exists, and picks the version from the host's confirmations. */
function pushVideo(socket: WebSocket): void {
  const ladder = new Ladder(LADDER.length, START_LEVEL);
  const sentAt = new Map<number, number>();
  let level = ladder.level;
  let next = Math.max(0, Math.floor(newest() / GOP) * GOP);
  let waiting = false;
  socket.on("error", () => {});
  socket.on("message", (data) => {
    const k = Number(data.toString());
    const at = sentAt.get(k);
    if (at === undefined) return;
    ladder.seen(clock() - at, clock());
    for (const key of sentAt.keys()) if (key <= k) sentAt.delete(key);
  });
  void ticks(job.startAt + next * FRAME_MS, FRAME_MS, job.endAt, () => {
    if (socket.readyState !== socket.OPEN) return;
    const oldest = sentAt.values().next().value as number | undefined;
    if (oldest !== undefined && clock() - oldest > GIVE_UP_MS) waiting = true;
    if (waiting) {
      if (sentAt.size) return;
      waiting = false;
      ladder.drop(clock());
      next = Math.floor(newest() / GOP) * GOP;
    }
    for (; next <= newest(); next += 1) {
      if (next % GOP === 0) level = ladder.level;
      const head = Buffer.alloc(4);
      head.writeUInt32BE(next);
      sentAt.set(next, clock());
      socket.send(Buffer.concat([head, versions[level]![next]!]));
    }
  });
}

const definition = {
  arms: ["snapshot-tool", "video-tool", "websocket", "realtime"],
  extraArms: ["realtime-uncapped"],
  seconds: 30,
  serve,
  register: (server) => {
    server.registerTool("camera_snapshot", { description: "The current camera frame." }, async () => {
      const k = Math.max(0, newest());
      return { content: [{ type: "image", mimeType: "image/jpeg", data: images[k]!.toString("base64") }], structuredContent: { frame: k } };
    });
    server.registerTool("camera_video", {
      description: "One frame of live VP8 video, waiting until it exists. With `latest`, every frame since the newest keyframe.",
      inputSchema: z.object({ frame: z.number().int(), level: z.number().int(), latest: z.boolean().optional() }),
    }, async ({ frame, level, latest }) => {
      const first = latest ? Math.floor(Math.max(0, newest()) / GOP) * GOP : frame;
      if (!latest) await until(job.startAt + frame * FRAME_MS);
      const last = latest ? Math.max(0, newest()) : frame;
      const frames = versions[level]!.slice(first, last + 1).map((data) => data.toString("base64"));
      return { content: [], structuredContent: { first, frames } };
    });
  },
} satisfies Partial<TaskDefinition>;

interface Shown { frame: number; at: number; quality: number }

const host: HostTask = async (current, url) => {
  const shown: Shown[] = [];
  /** Frames in the order they became decodable. A keyframe starts again; anything else must follow on. */
  const received: Array<{ frame: number; at: number; data: Buffer }> = [];
  let extra: Record<string, unknown> = {};
  let stop: () => void | Promise<void> = () => {};
  const rtt = current.condition.rttMs;
  const connecting = clock();
  let connectedAt = Infinity;
  /** Reading and scoring an image takes a few ms, so it is not counted in its own arrival time. */

  if (current.arm.startsWith("realtime")) {
    const link = await openRealtime(url, "video", { onTrack: (track) => {
      const sink = new RTCVideoSink(track);
      sink.onframe = ({ frame }: any) => {
        const at = clock();
        const k = readNumber(frame.data, frame.width, frame.height, FRAME_BITS);
        if (k !== undefined && k < FRAMES) shown.push({ frame: k, at, quality: quality(frame.data, frame.width, frame.height, k) });
      };
    } });
    connectedAt = clock();
    stop = () => link.close();
    await until(current.endAt - 150);
    const inbound = (await link.stats()).find((entry) => entry.type === "inbound-rtp" && entry.kind === "video") ?? {};
    extra = { reconnects: link.reconnects(), packetsLost: inbound.packetsLost, nacks: inbound.nackCount, keyframeRequests: inbound.pliCount,
      width: inbound.frameWidth, jitterBufferMs: inbound.jitterBufferDelay / inbound.jitterBufferEmittedCount * 1000 };
  } else if (current.arm === "websocket") {
    let last = -1;
    const socket = new LiveSocket(url.replace("http", "ws").replace("/mcp", "/app"), GIVE_UP_MS + 2 * rtt, (data) => {
      const at = clock();
      const frame = data.readUInt32BE(0);
      socket.send(String(frame));
      // After a restart the server may use another version, so follow it from its keyframe.
      if (frame !== last + 1 && frame % GOP !== 0) return;
      received.push({ frame, at, data: data.subarray(4) });
      last = frame;
    }, () => { connectedAt = Math.min(connectedAt, clock()); }, current.startAt);
    stop = () => { extra = { replaced: socket.replaced }; socket.close(); };
  } else {
    const client = await connect(url);
    connectedAt = clock();
    stop = () => client.close();
    if (current.arm === "snapshot-tool") {
      void ticks(current.startAt + 37, 1000, current.endAt, () => {
        void callTool(client, "camera_snapshot").then((result) => {
          const frame = result.structuredContent!.frame as number;
          shown.push({ frame, at: clock(), quality: NaN });
        }, () => {});
      });
    } else {
      extra = await pullVideo(client, current, (frame, at, data) => received.push({ frame, at, data }));
    }
  }
  await until(current.endAt);
  await stop();

  if (received.length) {
    const pictures = await decodeVp8(toIvf(received.map(({ data }) => data)));
    if (pictures.length !== received.length) throw new Error(`Decoded ${pictures.length} of ${received.length} frames`);
    pictures.forEach((luma, index) => {
      const { frame, at } = received[index]!;
      if (readNumber(luma, 640, 360, FRAME_BITS) !== frame) throw new Error(`Frame ${frame} did not decode to its own number`);
      shown.push({ frame, at, quality: quality(luma, 640, 360, frame) });
    });
  }
  return { connectMs: connectedAt - connecting, ...extra, ...scoreVideo(shown, current) };
};

/**
 * The strongest version we could build from tools. The host asks for frames before they exist, so that no
 * round trip is lost, switches version with the link, and starts again at the newest keyframe when it falls behind.
 */
async function pullVideo(client: Awaited<ReturnType<typeof connect>>, current: Job, onFrame: (frame: number, at: number, data: Buffer) => void) {
  const ladder = new Ladder(LADDER.length, START_LEVEL);
  const ahead = 2 + Math.ceil(current.condition.rttMs / FRAME_MS);
  const waiting = new Map<number, Buffer>();
  const levels = new Map<number, number>();
  let asked = new Map<number, AbortController>();
  let due = 0;
  let round = 0;
  let restarts = 0;
  let restartedAt = -Infinity;
  const captured = (frame: number) => current.startAt + frame * FRAME_MS;

  const ask = (frame: number) => {
    const gop = Math.floor(frame / GOP);
    if (!levels.has(gop)) levels.set(gop, ladder.level);
    const abort = new AbortController();
    const mine = round;
    asked.set(frame, abort);
    callTool(client, "camera_video", { frame, level: levels.get(gop)! }, abort.signal).then((result) => {
      if (mine !== round) return;
      ladder.seen(clock() - captured(frame), clock());
      asked.delete(frame);
      waiting.set(frame, Buffer.from((result.structuredContent!.frames as string[])[0]!, "base64"));
      take();
      fill();
    }, () => { if (mine === round) asked.delete(frame); });
  };
  const take = () => {
    for (let data = waiting.get(due); data; data = waiting.get(due)) {
      waiting.delete(due);
      onFrame(due, clock(), data);
      due += 1;
    }
  };
  const fill = () => {
    const live = Math.floor((clock() - current.startAt) / FRAME_MS);
    for (let frame = due; frame < Math.min(FRAMES, Math.max(live, due) + ahead) && clock() < current.endAt; frame += 1) {
      if (!asked.has(frame) && !waiting.has(frame)) ask(frame);
    }
  };
  const restart = () => {
    restarts += 1;
    restartedAt = clock();
    ladder.drop(clock());
    const level = ladder.level;
    // Earlier attempts to restart stay open: whichever answers first wins.
    const mine = round;
    void callTool(client, "camera_video", { frame: 0, level, latest: true }).then((result) => {
      if (mine !== round) return;
      const { first, frames } = result.structuredContent as { first: number; frames: string[] };
      if (first + frames.length <= due) return;
      round += 1;
      for (const abort of asked.values()) abort.abort();
      asked = new Map();
      waiting.clear();
      // The keyframe comes with the answer, so decoding can start there whatever came before.
      frames.forEach((data, index) => onFrame(first + index, clock(), Buffer.from(data, "base64")));
      due = first + frames.length;
      levels.set(Math.floor(first / GOP), level);
      fill();
    }, () => {});
  };
  void ticks(current.startAt - 200, 25, current.endAt, () => {
    fill();
    const limit = GIVE_UP_MS + 2 * current.condition.rttMs;
    if (clock() - captured(due) > limit && clock() - restartedAt > limit) restart();
  });
  await until(current.endAt - 5);
  round += 1;
  for (const abort of asked.values()) abort.abort();
  return { restarts };
}

/** How old the newest picture is at each moment, and what that says about freezes and recovery. */
export function scoreVideo(shown: Shown[], current: Job) {
  const { startAt, endAt, condition } = current;
  const from = startAt + WARM_UP_MS;
  const ordered = [...shown].sort((a, b) => a.at - b.at);
  const captured = (frame: number) => startAt + frame * FRAME_MS;
  // A frame older than one already shown is of no use to someone watching live.
  let top = -1;
  const live = ordered.filter(({ frame }) => (frame > top ? ((top = frame), true) : false));
  const age: Array<{ t: number; ms: number }> = [];
  for (let t = from, index = -1; t < endAt - 200; t += 20) {
    while (index + 1 < live.length && live[index + 1]!.at <= t) index += 1;
    age.push({ t, ms: t - (index < 0 ? startAt : captured(live[index]!.frame)) });
  }
  const scored = live.filter(({ frame }) => captured(frame) >= from);
  const due = Math.floor((endAt - 2000 - from) / FRAME_MS);
  const seen = new Set(scored.filter(({ frame }) => captured(frame) < endAt - 2000).map(({ frame }) => frame));
  const gaps = scored.slice(1).map((item, index) => item.at - scored[index]!.at);
  const qualities = scored.map((item) => item.quality).filter((value) => !Number.isNaN(value));
  return {
    delays: scored.map(({ frame, at }) => at - captured(frame)), timeline: live.filter((_, i) => i % 5 === 0).map(({ frame, at }) => [Math.round(at - startAt), Math.round(at - captured(frame))]), delayMs: spread(scored.map(({ frame, at }) => at - captured(frame))),
    framesLostPercent: 100 * (1 - seen.size / due), behindLiveMs: spread(age.map(({ ms }) => ms)), longestFreezeMs: Math.max(0, ...gaps),
    qualityDb: qualities.length ? qualities.reduce((sum, value) => sum + value, 0) / qualities.length : null,
    ...recovery(age, condition, startAt),
  };
}

/** Time from the end of the disturbance until the view is as fresh as before it, and stays so for a second. */
export function recovery(age: Array<{ t: number; ms: number }>, condition: Job["condition"], startAt: number) {
  if (!condition.disturbance) return {};
  const [from, to] = [startAt + condition.disturbance.from, startAt + condition.disturbance.to];
  const usual = spread(age.filter(({ t }) => t < from).map(({ ms }) => ms))?.p95 ?? 0;
  const worst = Math.max(...age.filter(({ t }) => t >= from).map(({ ms }) => ms));
  const after = age.filter(({ t }) => t >= to);
  const back = after.find(({ t }) => after.filter((item) => item.t >= t && item.t < t + 1000).every(({ ms }) => ms <= usual + 200));
  return { worstBehindMs: worst, recoveredAfterMs: back ? back.t - to : null };
}

export const watching: TaskDefinition = { ...definition, host };
