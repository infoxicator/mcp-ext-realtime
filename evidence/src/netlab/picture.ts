/** Test pictures that carry their own number, so that a received image says which one it is. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { chunksOf, HEIGHT, splitIvf, WIDTH } from "../lib/video.js";

export const FPS = 10;
export const GOP = 10;
export const SECONDS = 32;
export const FRAMES = SECONDS * FPS;
/** kbit/s. Every version has a keyframe at the same places, so a host can switch between them. */
export const LADDER = [80, 150, 250, 450, 700, 1000];
const LOOP = 100;
const SIZE = (WIDTH * HEIGHT * 3) / 2;
const CACHE = "/lab/.cache/netlab/";
const FOOTAGE = "/lab/footage.webm";
const BLOCK = 24;

export function drawNumber(luma: Uint8Array, value: number, bits: number): void {
  const coded = value * 7 + (value % 7); // The remainder is a check.
  for (let bit = 0; bit < bits; bit += 1) {
    const level = (coded >> bit) & 1 ? 235 : 16;
    for (let y = 0; y < BLOCK; y += 1) luma.fill(level, y * WIDTH + bit * BLOCK, y * WIDTH + (bit + 1) * BLOCK);
  }
}
/** Works at any size, because WebRTC lowers the resolution on a slow link. Undefined if the image is unreadable. */
export function readNumber(luma: Uint8Array, width: number, height: number, bits: number): number | undefined {
  let coded = 0;
  for (let bit = 0; bit < bits; bit += 1) {
    const x = Math.round(((bit + 0.5) * BLOCK * width) / WIDTH);
    const y = Math.round((0.5 * BLOCK * height) / HEIGHT);
    let sum = 0;
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) sum += luma[(y + dy) * width + x + dx]!;
    if (sum / 9 > 126) coded |= 1 << bit;
  }
  const value = Math.floor(coded / 7);
  return coded % 7 === value % 7 ? value : undefined;
}
export const FRAME_BITS = 12;

let footage: Buffer | undefined;
/** Frame `k` of the test video, before any compression. */
export function rawFrame(k: number): Uint8ClampedArray {
  footage ??= readFileSync(`${CACHE}loop.yuv`);
  const frame = new Uint8ClampedArray(footage.subarray((k % LOOP) * SIZE, (k % LOOP + 1) * SIZE));
  drawNumber(frame as unknown as Uint8Array, k, FRAME_BITS);
  return frame;
}
export const encoded = (kbit: number): Buffer[] => splitIvf(readFileSync(`${CACHE}video-${kbit}.ivf`));
export const jpegs = (): Buffer[] => JSON.parse(readFileSync(`${CACHE}jpegs.json`, "utf8")).map((data: string) => Buffer.from(data, "base64"));

/** Quality against the original on a coarse grid, in dB. Sees blur and blocking, whatever the received size. */
export function quality(luma: Uint8Array, width: number, height: number, k: number): number {
  const original = rawFrame(k);
  let error = 0;
  let n = 0;
  for (let y = 40; y < HEIGHT; y += 5) for (let x = 2; x < WIDTH; x += 5) {
    const seen = luma[Math.min(height - 1, Math.floor((y * height) / HEIGHT)) * width + Math.min(width - 1, Math.floor((x * width) / WIDTH))]!;
    error += (seen - original[y * WIDTH + x]!) ** 2;
    n += 1;
  }
  return 10 * Math.log10(255 ** 2 / Math.max(0.01, error / n));
}

const run = (args: string[], input?: () => AsyncGenerator<Uint8Array>) => new Promise<void>((resolve, reject) => {
  const child = spawn("ffmpeg", ["-v", "error", "-y", ...args], { stdio: [input ? "pipe" : "ignore", "inherit", "inherit"] });
  child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`))));
  if (input) void (async () => {
    for await (const chunk of input()) if (!child.stdin!.write(chunk)) await new Promise((ready) => child.stdin!.once("drain", ready));
    child.stdin!.end();
  })();
});

/** Encodes everything once, before any test. */
export async function prepare(): Promise<void> {
  mkdirSync(CACHE, { recursive: true });
  if (existsSync(`${CACHE}ready-${FRAMES}-${LADDER.join("-")}`)) return;
  await run(["-stream_loop", "-1", "-i", FOOTAGE, "-an", "-vf", `fps=${FPS},scale=${WIDTH}:${HEIGHT},format=yuv420p`, "-frames:v", String(LOOP), "-f", "rawvideo", `${CACHE}loop.tmp`]);
  renameSync(`${CACHE}loop.tmp`, `${CACHE}loop.yuv`);
  const raw = ["-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${WIDTH}x${HEIGHT}`, "-r", String(FPS), "-i", "pipe:0"];
  async function* frames() { for (let k = 0; k < FRAMES; k += 1) yield rawFrame(k) as unknown as Uint8Array; }
  await Promise.all(LADDER.map((kbit) => run([...raw, "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "5", "-b:v", `${kbit}k`, "-maxrate", `${kbit}k`,
    "-bufsize", `${kbit}k`, "-g", String(GOP), "-keyint_min", String(GOP), "-auto-alt-ref", "0", "-lag-in-frames", "0", "-f", "ivf", `${CACHE}video-${kbit}.ivf`], frames)));
  const child = spawn("ffmpeg", ["-v", "error", ...raw, "-c:v", "mjpeg", "-q:v", "5", "-f", "mjpeg", "pipe:1"], { stdio: ["pipe", "pipe", "inherit"] });
  void (async () => {
    for await (const frame of frames()) if (!child.stdin.write(frame)) await new Promise((ready) => child.stdin.once("drain", ready));
    child.stdin.end();
  })();
  const parts: Buffer[] = [];
  for await (const chunk of child.stdout) parts.push(chunk);
  const all = Buffer.concat(parts);
  const images: string[] = [];
  for (let at = 0; at < all.length;) {
    const end = all.indexOf(Buffer.from([0xff, 0xd9]), at) + 2;
    images.push(all.subarray(at, end).toString("base64"));
    at = end;
  }
  if (images.length !== FRAMES) throw new Error(`Expected ${FRAMES} images, got ${images.length}`);
  writeFileSync(`${CACHE}jpegs.json`, JSON.stringify(images));
  for (const kbit of LADDER) if (encoded(kbit).length !== FRAMES) throw new Error(`The ${kbit} kbit/s video is incomplete`);
  writeFileSync(`${CACHE}ready-${FRAMES}-${LADDER.join("-")}`, "");
}

/** Decodes VP8 to luma, for scoring after the run. */
export async function decodeVp8(ivf: Buffer): Promise<Buffer[]> {
  // Not "gray": converting to that also stretches the brightness range, which would look like a loss of quality.
  const child = spawn("ffmpeg", ["-v", "error", "-f", "ivf", "-i", "pipe:0", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1"], { stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.on("error", () => {});
  child.stdin.end(ivf);
  const frames: Buffer[] = [];
  for await (const frame of chunksOf(child.stdout, SIZE)) frames.push(frame.subarray(0, WIDTH * HEIGHT));
  return frames;
}

/** A VP8 encoder for pictures that do not exist yet. Gives each one back, in order, as soon as it is encoded. */
export function liveEncoder(kbit: number, fps: number, onFrame: (data: Buffer) => void): { encode: (raw: Uint8ClampedArray) => void; close: () => void } {
  const child = spawn("ffmpeg", ["-v", "error", "-fflags", "nobuffer", "-probesize", "32", "-analyzeduration", "0", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${WIDTH}x${HEIGHT}`, "-r", String(fps), "-i", "pipe:0",
    "-fps_mode", "passthrough", "-c:v", "libvpx", "-threads", "1", "-deadline", "realtime", "-cpu-used", "8", "-lag-in-frames", "0", "-b:v", `${kbit}k`, "-maxrate", `${kbit}k`, "-bufsize", `${Math.round(kbit / 2)}k`,
    "-g", "9999", "-auto-alt-ref", "0", "-flush_packets", "1", "-f", "ivf", "pipe:1"], { stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => {});
  let held = Buffer.alloc(0);
  let header = true;
  child.stdout.on("data", (chunk: Buffer) => {
    held = Buffer.concat([held, chunk]);
    if (header) { if (held.length < 32) return; held = held.subarray(32); header = false; }
    while (held.length >= 12 && held.length >= 12 + held.readUInt32LE(0)) {
      const size = held.readUInt32LE(0);
      onFrame(Buffer.from(held.subarray(12, 12 + size)));
      held = held.subarray(12 + size);
    }
  });
  return { encode: (raw) => { child.stdin.write(Buffer.from(raw)); }, close: () => { child.kill("SIGKILL"); } };
}
