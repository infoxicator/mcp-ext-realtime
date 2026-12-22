/** A person drags and types in a remote page and watches the result in its video. */
import sharp from "sharp";
import { z } from "zod";
import type { WebSocket } from "ws";
import { callTool, connect } from "../lib/mcp.js";
import { HEIGHT, toIvf, WIDTH } from "../lib/video.js";
import { spread } from "../lib/util.js";
import { answerPeer, openAppPeer, openRealtime, RTCVideoSink, RTCVideoSource, type HostLink, type OnPeer } from "../realtime-libwebrtc.js";
import { Window } from "./adapt.js";
import { clock, ticks, until } from "./clock.js";
import type { HostTask, Job, ServerTask, TaskDefinition } from "./job.js";
import { decodeVp8, drawNumber, liveEncoder, readNumber } from "./picture.js";
import { LiveSocket } from "./socket.js";

const FPS = 30;
const BITS = 15;

/** Everything the person has done so far, so that a newer message replaces an older one. */
interface Input { seq: number; x: number; y: number; typed: number }

/** A page that redraws 30 times a second. Input shows on the next redraw, whichever way it came. */
class Page {
  private input: Input = { seq: 0, x: 40, y: 80, typed: 0 };
  private raw = this.draw();
  private jpeg?: Promise<Buffer>;
  shown = 0;
  onDraw: Array<() => void> = [];

  apply(input: Input): void { if (input.seq > this.input.seq) this.input = input; }
  private draw(): Uint8ClampedArray {
    const frame = new Uint8ClampedArray((WIDTH * HEIGHT * 3) / 2).fill(128);
    frame.fill(245, 0, WIDTH * HEIGHT);
    const box = (x: number, y: number, w: number, h: number, value: number) => { for (let row = y; row < y + h; row += 1) frame.fill(value, row * WIDTH + x, row * WIDTH + x + w); };
    for (let line = 0; line < 13; line += 1) for (let word = 0, x = 20; x < 560; word += 1) { // Lines that look like text.
      const w = 14 + ((line * 7 + word * 13) % 40);
      box(x, 50 + line * 22, w, 9, 90);
      x += w + 8;
    }
    box(20, 335, Math.min(600, 6 + (this.input.typed % 100) * 6), 12, 40);
    box(Math.round(this.input.x), Math.round(this.input.y), 90, 60, 60);
    drawNumber(frame as unknown as Uint8Array, this.input.seq, BITS);
    return frame;
  }
  redraw(): void {
    if (this.shown !== this.input.seq) { this.shown = this.input.seq; this.raw = this.draw(); this.jpeg = undefined; }
    for (const listener of this.onDraw) listener();
  }
  get pixels(): Uint8ClampedArray { return this.raw; }
  image(): Promise<Buffer> {
    return this.jpeg ??= sharp(Buffer.from(this.raw.buffer, 0, WIDTH * HEIGHT), { raw: { width: WIDTH, height: HEIGHT, channels: 1 } }).jpeg({ quality: 75 }).toBuffer();
  }
}

/** The page as VP8, one frame for each change. TCP loses nothing, so only the first is a keyframe. */
class PageVideo {
  readonly frames: Buffer[] = [];
  onFrame: (data: Buffer) => void = () => {};
  private readonly waiting = new Set<() => void>();
  private last = -1;
  private readonly encoder;
  constructor(shown: Page, job: Job) {
    // Told the speed of the link, which a real server would have to find out. That favours these options.
    this.encoder = liveEncoder(Math.min(1000, 0.7 * (job.condition.rateKbit ?? Infinity)), FPS, (data) => {
      this.frames.push(data);
      this.onFrame(data);
      for (const wake of this.waiting) wake();
      this.waiting.clear();
    });
    shown.onDraw.push(() => { if (shown.shown !== this.last) { this.last = shown.shown; this.encoder.encode(shown.pixels); } });
  }
  async frame(index: number): Promise<Buffer> {
    while (this.frames.length <= index) await new Promise<void>((resolve) => this.waiting.add(resolve));
    return this.frames[index]!;
  }
  close(): void { this.encoder.close(); }
}

let video: PageVideo | undefined;
let page = new Page();
let closePeer = () => {};

const onPeer: OnPeer = ({ addTrack }) => {
  const mine = page;
  const screen = new RTCVideoSource();
  addTrack(screen.createTrack());
  const draw = () => screen.onFrame({ width: WIDTH, height: HEIGHT, data: mine.pixels });
  mine.onDraw.push(draw);
  return { onMessage: (input: Input) => mine.apply(input), close: () => { mine.onDraw = mine.onDraw.filter((item) => item !== draw); } };
};

function serve(job: Job): ServerTask {
  const mine = page = new Page();
  if (job.arm === "tool-video") video = new PageVideo(mine, job);
  void ticks(clock(), 1000 / FPS, job.endAt, () => mine.redraw());
  return {
    source: { source: { id: "browser", title: "Shared browser", profiles: ["webrtc"], media: [{ kind: "video", direction: "server-to-host" }], data: ["app"] }, onPeer },
    onSocket: (socket: WebSocket) => {
      socket.on("error", () => {});
      const stream = video ??= new PageVideo(mine, job);
      stream.onFrame = (data) => { if (socket.readyState === socket.OPEN) socket.send(data); };
      for (const data of stream.frames) socket.send(data);
      socket.on("message", (data: Buffer) => mine.apply(JSON.parse(data.toString())));
    },
    finish: () => { video?.close(); video = undefined; closePeer(); closePeer = () => {}; return {}; },
  };
}

const inputSchema = { seq: z.number().int(), x: z.number(), y: z.number(), typed: z.number().int() };
const register: TaskDefinition["register"] = (server) => {
  const image = async (mine: Page) => ({ content: [{ type: "image" as const, mimeType: "image/jpeg", data: (await mine.image()).toString("base64") }] });
  server.registerTool("page_input", { description: "Moves the pointer or types.", inputSchema: z.object(inputSchema) },
    async (input) => { page.apply(input); return { content: [] }; });
  server.registerTool("page_video", { description: "One frame of the page's VP8 video, waiting until it exists.", inputSchema: z.object({ frame: z.number().int() }) },
    async ({ frame }) => ({ content: [], structuredContent: { data: (await video!.frame(frame)).toString("base64") } }));
  server.registerTool("page_snapshot", { description: "The page now." }, async () => image(page));
  server.registerTool("app_connect", { description: "For the App only: opens its private connection.", inputSchema: z.object({ offer: z.string() }) },
    async ({ offer }) => {
      const { answer, close } = await answerPeer(offer, onPeer, (payload) => ({ payload }));
      closePeer = close;
      return { content: [], structuredContent: { answer } };
    });
};

const host: HostTask = async (job, url) => {
  const rtt = job.condition.rttMs;
  const sentAt: number[] = [];
  /** Encoded frames, read after the run. Decoding one takes about a millisecond. */
  const received: Array<{ at: number; data: Buffer }> = [];
  const over = new AbortController();
  const delays: number[] = [];
  const views: number[] = [];
  let top = 0;
  const see = (seq: number | undefined, at: number) => {
    if (seq === undefined || seq <= top || seq > sentAt.length) return;
    if (at < job.endAt) for (let n = top + 1; n <= seq; n += 1) delays.push(at - sentAt[n - 1]!);
    top = seq;
    views.push(at);
  };
  const seeJpeg = async (data: Buffer) => {
    const at = clock();
    see(readNumber(await sharp(data).raw().toColourspace("b-w").toBuffer(), WIDTH, HEIGHT, BITS), at);
  };
  const connecting = clock();
  let send: (input: Input) => void;
  let stop: () => void | Promise<void>;
  let extra: Record<string, unknown> = {};
  let calls = 0;

  const onTrack = (track: unknown) => {
    const sink = new RTCVideoSink(track);
    sink.onframe = ({ frame }: any) => see(readNumber(frame.data, frame.width, frame.height, BITS), clock());
  };
  if (job.arm === "realtime" || job.arm === "app-webrtc") {
    const link: HostLink = job.arm === "realtime" ? await openRealtime(url, "video", { onTrack }) : await openAppPeer(await connect(url), "app_connect", { onTrack });
    send = (input) => link.send(input);
    stop = () => link.close();
  } else if (job.arm === "app-websocket") {
    const socket = new LiveSocket(url.replace("http", "ws").replace("/mcp", "/app"), Infinity, (data) => received.push({ at: clock(), data }));
    while (!socket.ready) await until(clock() + 10);
    send = (input) => socket.send(JSON.stringify(input));
    stop = () => socket.close();
  } else {
    const client = await connect(url);
    const window = new Window(3 + Math.ceil(rtt / 33));
    let newest: Input | undefined;
    // At most 30 calls a second. Each carries the latest input, so it does not matter if one overtakes another.
    const flush = () => {
      if (!newest || !window.open) return;
      const input = newest;
      newest = undefined;
      const started = clock();
      calls += 1;
      window.sent();
      callTool(client, "page_input", { ...input }).then(() => window.answered(clock() - started), () => window.failed());
    };
    void ticks(job.startAt, 1000 / 30, job.endAt, flush);
    if (job.arm === "tool-video") {
      // As for watching: each frame is asked for before it exists, on several connections at once.
      const ahead = 3 + Math.ceil(rtt / 33);
      const early = new Map<number, Buffer>();
      let due = 0;
      let asked = 0;
      const ask = () => {
        for (; asked < due + ahead && clock() < job.endAt; asked += 1) {
          const frame = asked;
          calls += 1;
          callTool(client, "page_video", { frame }, over.signal).then((result) => {
            early.set(frame, Buffer.from(result.structuredContent!.data as string, "base64"));
            for (let data = early.get(due); data; data = early.get(due)) { early.delete(due); received.push({ at: clock(), data }); due += 1; }
            ask();
          }, () => {});
        }
      };
      ask();
    } else {
      const snapshots = new Window(2 + Math.ceil(rtt / 100));
      void ticks(job.startAt, 100, job.endAt, () => {
        if (!snapshots.open) return;
        const started = clock();
        calls += 1;
        snapshots.sent();
        callTool(client, "page_snapshot").then((result) => { snapshots.answered(clock() - started); void seeJpeg(Buffer.from(result.content[0]!.data!, "base64")); }, () => snapshots.failed());
      });
    }
    send = (input) => { newest = input; };
    stop = () => { over.abort(); return client.close(); };
  }
  const connectMs = clock() - connecting;

  // Drag for 1.5 s at 60 moves a second, type for a second at 10 keys a second, with short pauses. The first seconds let WebRTC settle.
  const from = job.startAt + 4000;
  const state: Input = { seq: 0, x: 40, y: 80, typed: 0 };
  await ticks(job.startAt, 1000 / 60, job.endAt - 1500, (k) => {
    const phase = ((k * 1000) / 60) % 3500;
    if (phase < 1500) { state.x = 40 + 400 * Math.abs(Math.sin((k + job.seed) / 40)); state.y = 80 + 180 * Math.abs(Math.cos((k + job.seed) / 55)); }
    else if (phase >= 2000 && phase < 3000 && k % 6 === 0) state.typed += 1;
    else return;
    state.seq += 1;
    sentAt.push(clock());
    send({ ...state });
  });
  await until(job.endAt);
  await stop();
  if (received.length) (await decodeVp8(toIvf(received.map(({ data }) => data)))).forEach((luma, index) => see(readNumber(luma, WIDTH, HEIGHT, BITS), received[index]!.at));
  const skipped = sentAt.filter((at) => at < from).length;
  const scored = delays.slice(skipped);
  const inside = views.filter((at) => at >= from);
  return { connectMs, ...extra, calls, inputs: sentAt.length - skipped, notSeen: sentAt.length - top, delays: scored, delayMs: spread(scored), viewsPerSecond: inside.length / ((job.endAt - from) / 1000) };
};

export const control: TaskDefinition = { arms: ["tool-snapshots", "tool-video", "app-websocket", "app-webrtc", "realtime"], seconds: 22, register, serve, host };
