import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { callTool, connect, startBaselineServer } from "../lib/mcp.js";
import { Link } from "../lib/net.js";
import { every, now, random, sleep, sleepUntil, spread, watchEventLoop } from "../lib/util.js";
import { buildClip, decode, FPS, lumaAt, readNumber, rect, type Clip } from "../lib/video.js";
import { openVideo, startRealtimeServer, type MediaStats, type VideoFrame } from "../realtime-adapter.js";

export const DURATIONS = [0.5, 1, 2, 3, 5, 10];
/** How many times each duration appears in one clip. Short ones repeat because chance matters most there. */
const REPEATS: Record<number, number> = { 0.5: 2, 1: 2, 2: 1, 3: 1, 5: 1, 10: 1 };
export const INTERVALS_MS = [100, 250, 500, 1000, 2000, 5000, 10_000];
const HISTORY_INTERVALS_MS = [2000, 5000, 10_000];
const HISTORY_FPS = 2;
const PHASES = 10;

/** Spreads the watchers over one interval. The odd offset keeps samples off the exact start of a frame. */
const phaseOf = (watcher: number, intervalMs: number) => ((watcher / PHASES) * intervalMs + 37) % intervalMs;

interface Appearance { id: number; startFrame: number; frames: number; seconds: number }

/** A white box standing in for the truck, over real footage, at known frames. */
const TRUCK = { x: 420, y: 230, w: 160, h: 90 };

export function schedule(seed: number): { appearances: Appearance[]; frames: number } {
  const next = random(seed);
  const seconds = DURATIONS.flatMap((duration) => Array<number>(REPEATS[duration]!).fill(duration));
  for (let i = seconds.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [seconds[i], seconds[j]] = [seconds[j]!, seconds[i]!];
  }
  let frame = 1.5 * FPS;
  const appearances = seconds.map((duration, id) => {
    const appearance = { id, startFrame: frame, frames: duration * FPS, seconds: duration };
    frame += duration * FPS + Math.round((0.6 + next() * 1.4) * FPS);
    return appearance;
  });
  return { appearances, frames: frame };
}

interface Sighting { frame: number; truck: boolean; at: number }
interface Watcher { sightings: Sighting[]; images: number }

const read = (luma: Buffer) => ({
  frame: readNumber(luma),
  truck: lumaAt(luma, TRUCK.x + TRUCK.w / 2, TRUCK.y + TRUCK.h / 2) > 126,
});

function score(watchers: Watcher[], appearances: Appearance[], clock: number) {
  const perDuration = Object.fromEntries(DURATIONS.map((seconds) => {
    const delays: number[] = [];
    let missed = 0;
    for (const watcher of watchers) {
      for (const item of appearances.filter((entry) => entry.seconds === seconds)) {
        const seen = watcher.sightings.filter((sighting) => sighting.truck &&
          sighting.frame >= item.startFrame && sighting.frame < item.startFrame + item.frames);
        if (!seen.length) missed += 1;
        else delays.push(Math.min(...seen.map((sighting) => sighting.at)) - clock - item.startFrame * (1000 / FPS));
      }
    }
    return [String(seconds), { shown: missed + delays.length, missed, delays }];
  }));
  return perDuration;
}

export interface WatchingArm {
  arm: string;
  intervalMs: number | null;
  perDuration: ReturnType<typeof score>;
  requestsPerMinute: number;
  wireKBPerMinute: number;
  imagesToModelPerMinute: number;
}

export async function runWatching(seed: number) {
  const { appearances, frames } = schedule(seed);
  const truck = new Set(appearances.flatMap((item) => Array.from({ length: item.frames }, (_, k) => item.startFrame + k)));
  const clip = await buildClip(`watching-${seed}`, frames, (luma, frame) => {
    rect(luma, TRUCK.x, TRUCK.y, TRUCK.w, TRUCK.h, truck.has(frame) ? 235 : 16);
  });
  // Score by looking at the pixels each side actually received.
  const contents = new Map<string, { frame: number; truck: boolean }>();
  (await decode("jpeg", clip.jpeg)).forEach((luma, index) => {
    const seen = read(luma);
    if (seen.frame !== index || seen.truck !== truck.has(index)) throw new Error(`JPEG frame ${index} does not decode to its own marker`);
    contents.set(clip.jpeg[index]!.toString("base64"), seen);
  });

  // Realtime and the event arm run by themselves; polling afterwards, so its load cannot slow them.
  const live = await livePass(clip, appearances);
  const polled = await pollPass(clip, contents, appearances);
  return {
    seed, videoSeconds: frames / FPS, appearances: appearances.length,
    jpegKB: Math.round(clip.jpeg.reduce((sum, item) => sum + item.length, 0) / frames / 102.4) / 10,
    vp8KbitPerSecond: Math.round(clip.vp8.reduce((sum, item) => sum + item.length, 0) * 8 / (frames / FPS) / 1000),
    media: live.media, eventLoop: { live: live.eventLoop, polling: polled.eventLoop },
    arms: [...live.arms, ...polled.arms],
  };
}

/** The camera all arms look at. Frame k exists from `start + k / FPS`. */
class Camera {
  start = Infinity;
  constructor(readonly clip: Clip) {}
  get latest(): number { return Math.min(this.clip.jpeg.length - 1, Math.floor((now() - this.start) / (1000 / FPS))); }
  get end(): number { return this.start + this.clip.jpeg.length * (1000 / FPS); }
}

function registerCameraTools(camera: Camera) {
  const image = (frame: number) => ({ type: "image" as const, mimeType: "image/jpeg", data: camera.clip.jpeg[frame]!.toString("base64") });
  return (server: import("@modelcontextprotocol/server").McpServer) => {
    server.registerTool("camera_snapshot", { description: "The current camera frame." },
      async () => ({ content: [image(camera.latest)] }));
    server.registerTool("camera_frame", { description: "One recorded frame by number.", inputSchema: z.object({ frame: z.number().int() }) },
      async ({ frame }) => ({ content: [image(frame)] }));
    server.registerTool("camera_history", {
      description: `Frames recorded since \`after\`, ${HISTORY_FPS} a second, oldest first. Nothing between calls is lost.`,
      inputSchema: z.object({ after: z.number().int() }),
    }, async ({ after }) => {
      const step = FPS / HISTORY_FPS;
      const content = [];
      const latest = camera.latest;
      for (let frame = Math.floor(after / step + 1) * step; frame <= latest; frame += step) content.push(image(frame));
      return { content, structuredContent: { latest } };
    });
  };
}

async function livePass(clip: Clip, appearances: Appearance[]) {
  const camera = new Camera(clip);
  const events = new EventsExtension();
  const appeared = events.registerEvent("camera.truck_arrived", {
    emitOnly: true, description: "The server recognised a truck.", payloadSchema: z.object({ frame: z.number() }),
  });
  const baseline = await startBaselineServer({ name: "camera", register: registerCameraTools(camera), extensions: [events] });
  const watchers = new Set<(frame: Buffer, timestamp: number) => void>();
  const realtime = await startRealtimeServer({
    video: [{ id: "camera", title: "Camera", watch: (send) => { watchers.add(send); return () => watchers.delete(send); } }],
  });
  const eventLink = await Link.create(baseline.port);
  const videoLink = await Link.create(realtime.port);

  const received: VideoFrame[] = [];
  const video = await openVideo(videoLink.url(), "camera", (frame) => received.push(frame));

  const eventExtension = new EventsClientExtension();
  const eventClient = await connect(eventLink.url(), [eventExtension]);
  const subscription = await eventExtension.subscribe<{ frame: number }>({ name: "camera.truck_arrived", delivery: "push" });
  const eventWatcher: Watcher = { sightings: [], images: 0 };
  let eventCalls = 1;
  const pending: Array<{ data: string; at: number }> = [];
  const reading = (async () => {
    for await (const event of subscription) {
      const result = await callTool(eventClient, "camera_frame", { frame: event.data.frame });
      eventCalls += 1;
      eventWatcher.images += 1;
      pending.push({ data: result.content[0]!.data!, at: now() });
    }
  })().catch(() => {});

  await sleep(300);
  const eventLoop = watchEventLoop();
  camera.start = now() + 100;
  // The server tells its watchers about every frame the moment it exists.
  const starts = new Set(appearances.map((item) => item.startFrame));
  for (let frame = 0; frame < clip.vp8.length; frame += 1) {
    await sleepUntil(camera.start + frame * (1000 / FPS));
    for (const send of watchers) send(clip.vp8[frame]!, frame * (90_000 / FPS));
    if (starts.has(frame)) void appeared.emit({ data: { frame } });
  }
  await sleep(500);
  const loop = eventLoop();
  await subscription.cancel();
  await reading;
  await eventClient.close();
  await video.close();

  const first = received.findIndex((frame) => frame.keyframe);
  const usable = first < 0 ? [] : received.slice(first);
  const decodeStarted = now();
  const lumas = await decode("vp8", usable.map((frame) => frame.data));
  const decodeMs = (now() - decodeStarted) / Math.max(1, lumas.length);
  const sightings: Sighting[] = lumas.map((luma, index) => ({ ...read(luma), at: usable[index]!.at }));
  for (const item of pending) {
    const [luma] = await decode("jpeg", [Buffer.from(item.data, "base64")]);
    eventWatcher.sightings.push({ ...read(luma!), at: item.at });
  }

  const minutes = clip.vp8.length / FPS / 60;
  const control = videoLink.bytes();
  const wire = (video.stats.wireBytes + control.up + control.down) / 1024 / minutes;
  const arms: WatchingArm[] = [{
    arm: "realtime-host", intervalMs: null, perDuration: score([{ sightings, images: 0 }], appearances, camera.start),
    requestsPerMinute: 1 / minutes, wireKBPerMinute: wire, imagesToModelPerMinute: sightings.length / minutes,
  }];
  // A model takes images at its own rate. Sampling the received stream is exact, and costs nothing extra.
  for (const interval of INTERVALS_MS) {
    const sampled = Array.from({ length: PHASES }, (_, phase): Watcher => {
      const picked: Sighting[] = [];
      let index = -1;
      for (let at = camera.start + phaseOf(phase, interval); at < camera.end; at += interval) {
        while (index + 1 < sightings.length && sightings[index + 1]!.at <= at) index += 1;
        if (index >= 0) picked.push({ ...sightings[index]!, at });
      }
      return { sightings: picked, images: picked.length };
    });
    arms.push({
      arm: "realtime-sampled", intervalMs: interval, perDuration: score(sampled, appearances, camera.start),
      requestsPerMinute: 1 / minutes, wireKBPerMinute: wire,
      imagesToModelPerMinute: sampled.reduce((sum, item) => sum + item.images, 0) / PHASES / minutes,
    });
  }
  const eventBytes = eventLink.bytes();
  arms.push({
    arm: "event-then-frame", intervalMs: null, perDuration: score([eventWatcher], appearances, camera.start),
    requestsPerMinute: eventCalls / minutes, wireKBPerMinute: (eventBytes.up + eventBytes.down) / 1024 / minutes,
    imagesToModelPerMinute: eventWatcher.images / minutes,
  });

  await Promise.all([eventLink.close(), videoLink.close()]);
  await Promise.all([baseline.close(), realtime.close()]);
  const media: MediaStats & { framesSent: number; framesReceived: number; decodeMsPerFrame: number } = {
    ...video.stats, framesSent: clip.vp8.length, framesReceived: received.length, decodeMsPerFrame: Math.round(decodeMs * 10) / 10,
  };
  return { arms, media, eventLoop: loop };
}

async function pollPass(clip: Clip, contents: Map<string, { frame: number; truck: boolean }>, appearances: Appearance[]) {
  const camera = new Camera(clip);
  const baseline = await startBaselineServer({ name: "camera", register: registerCameraTools(camera) });
  const plans = [
    ...INTERVALS_MS.map((intervalMs) => ({ arm: "snapshot", intervalMs })),
    ...HISTORY_INTERVALS_MS.map((intervalMs) => ({ arm: "history", intervalMs })),
  ];
  const pollers = await Promise.all(plans.map(async (plan) => {
    const link = await Link.create(baseline.port);
    return { ...plan, link, client: await connect(link.url()), calls: 0 };
  }));
  const eventLoop = watchEventLoop();
  camera.start = now() + 100;
  const arms = await Promise.all(pollers.map(async (poller): Promise<WatchingArm> => {
    const watchers = await Promise.all(Array.from({ length: PHASES }, async (_, phase): Promise<Watcher> => {
      const watcher: Watcher = { sightings: [], images: 0 };
      let after = -1;
      const poll = async () => {
        const result = poller.arm === "snapshot"
          ? await callTool(poller.client, "camera_snapshot")
          : await callTool(poller.client, "camera_history", { after });
        const at = now();
        poller.calls += 1;
        if (poller.arm === "history") after = result.structuredContent!.latest as number;
        for (const block of result.content) {
          watcher.images += 1;
          watcher.sightings.push({ ...contents.get(block.data!)!, at });
        }
      };
      // A history reader collects the last frames on its next normal poll, after the clip has ended.
      const tail = poller.arm === "history" ? poller.intervalMs : 0;
      await every(camera.start, phaseOf(phase, poller.intervalMs), poller.intervalMs, camera.end + tail, poll);
      return watcher;
    }));
    const minutes = (clip.jpeg.length / FPS + (poller.arm === "history" ? poller.intervalMs / 1000 : 0)) / 60;
    const bytes = poller.link.bytes();
    return {
      arm: poller.arm, intervalMs: poller.intervalMs, perDuration: score(watchers, appearances, camera.start),
      requestsPerMinute: poller.calls / PHASES / minutes, wireKBPerMinute: (bytes.up + bytes.down) / 1024 / PHASES / minutes,
      imagesToModelPerMinute: watchers.reduce((sum, item) => sum + item.images, 0) / PHASES / minutes,
    };
  }));
  const loop = eventLoop();
  await Promise.all(pollers.map(async ({ client, link }) => { await client.close(); await link.close(); }));
  await baseline.close();
  return { arms, eventLoop: loop };
}

/** Pools repeated runs into one row for each arm and rate. */
export function summariseWatching(runs: Array<Awaited<ReturnType<typeof runWatching>>>) {
  return runs[0]!.arms.map((first, index) => {
    const same = runs.map((run) => run.arms[index]!);
    const mean = (pick: (arm: WatchingArm) => number) => Math.round(same.reduce((sum, arm) => sum + pick(arm), 0) / same.length * 10) / 10;
    return {
      arm: first.arm, intervalMs: first.intervalMs,
      requestsPerMinute: mean((arm) => arm.requestsPerMinute), wireKBPerMinute: mean((arm) => arm.wireKBPerMinute),
      imagesToModelPerMinute: mean((arm) => arm.imagesToModelPerMinute),
      byDuration: Object.fromEntries(DURATIONS.map((seconds) => {
        const cells = same.map((arm) => arm.perDuration[String(seconds)]!);
        const shown = cells.reduce((sum, cell) => sum + cell.shown, 0);
        const missed = cells.reduce((sum, cell) => sum + cell.missed, 0);
        return [String(seconds), {
          shown, missed, missedPercent: Math.round((missed / shown) * 100),
          missedPercentPerRun: cells.map((cell) => Math.round((cell.missed / cell.shown) * 100)),
          delayMs: spread(cells.flatMap((cell) => cell.delays)),
        }];
      })),
    };
  });
}
