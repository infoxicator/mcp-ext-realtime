/** Draws the camera's pictures, and encodes them as JPEG for tools and as VP8 for WebRTC from the same pixels. */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { random } from "../../../../evidence/src/lib/util.js";
import type { CameraConfig } from "../world.js";
import { FRAME_MS } from "./rates.js";

export const WIDTH = 320;
export const HEIGHT = 180;
const LAMP = 18;
const OTHER = { x: 270, y: 30 };
type Yuv = [number, number, number];
const COLOURS: Record<string, Yuv> = { amber: [184, 40, 172], red: [105, 90, 215], dark: [46, 120, 134] };

function rect(frame: Uint8Array, x: number, y: number, w: number, h: number, [luma, u, v]: Yuv) {
  for (let row = Math.max(0, y); row < Math.min(HEIGHT, y + h); row++) frame.fill(luma, row * WIDTH + Math.max(0, x), row * WIDTH + Math.min(WIDTH, x + w));
  const chroma = WIDTH * HEIGHT;
  for (let row = Math.max(0, y) >> 1; row < Math.min(HEIGHT, y + h) >> 1; row++) {
    for (const [plane, value] of [[chroma, u], [chroma * 5 / 4, v]] as const) {
      frame.fill(value, plane + row * WIDTH / 2 + (Math.max(0, x) >> 1), plane + row * WIDTH / 2 + (Math.min(WIDTH, x + w) >> 1));
    }
  }
}

/** A press: a ram that goes up and down, a belt that moves, and two lights. Only the lights have colour. */
function draw(config: CameraConfig, at: number, noise: () => number): Buffer {
  const frame = Buffer.alloc(WIDTH * HEIGHT * 3 / 2, 128);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) frame[y * WIDTH + x] = 70 + (y >> 2) + noise() * 8;
  const grey = (luma: number): Yuv => [luma, 128, 128];
  rect(frame, 110, 10, 100, 24, grey(150));
  rect(frame, 140, 34 + Math.round(30 + 28 * Math.sin(at / 1000 * 2 * Math.PI * 0.8)), 40, 40, grey(195));
  for (let i = -1; i < 9; i++) rect(frame, i * 40 + Math.round(at / 25) % 40, 150, 20, 14, grey(i % 2 ? 40 : 210));
  const lit = config.light && at >= config.light.from && at < config.light.to ? config.light.which : undefined;
  rect(frame, config.lamp.x, config.lamp.y, LAMP, LAMP, COLOURS[lit === "lamp" ? "amber" : "dark"]!);
  rect(frame, OTHER.x, OTHER.y, LAMP, LAMP, COLOURS[lit === "other" ? "red" : "dark"]!);
  return frame;
}

export interface Clip { jpeg: Buffer[]; vp8: Buffer[]; /** What the server's own lamp detector sees in the pixels at the lamp's position. */ lampOn: boolean[] }

export async function makeClip(config: CameraConfig): Promise<Clip> {
  const count = Math.ceil((config.loopMs ?? config.lengthMs) / FRAME_MS);
  const folder = await mkdtemp(join(tmpdir(), "cross-server-"));
  try {
    const encoder = spawn("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${WIDTH}x${HEIGHT}`, "-r", String(1000 / FRAME_MS), "-i", "pipe:0",
      "-map", "0:v", "-c:v", "mjpeg", "-q:v", "4", "-f", "mjpeg", join(folder, "clip.mjpeg"),
      "-map", "0:v", "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "5", "-b:v", "400k", "-g", "10", "-auto-alt-ref", "0", "-threads", "1", "-f", "ivf", join(folder, "clip.ivf"),
    ], { stdio: ["pipe", "ignore", "inherit"] });
    const finished = new Promise<void>((resolve, reject) => {
      encoder.on("error", () => reject(new Error("This example needs ffmpeg with libvpx.")));
      encoder.on("close", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}.`)));
    });
    finished.catch(() => {});
    encoder.stdin.on("error", () => {});
    const noise = random(config.seed);
    const lampOn: boolean[] = [];
    for (let i = 0; i < count; i++) {
      const frame = draw(config, i * FRAME_MS, noise);
      lampOn.push(frame[(config.lamp.y + LAMP / 2) * WIDTH + config.lamp.x + LAMP / 2]! > 120);
      if (!encoder.stdin.write(frame)) await Promise.race([finished, new Promise((resolve) => encoder.stdin.once("drain", resolve))]);
    }
    encoder.stdin.end();
    await finished;
    const clip = { jpeg: splitJpegs(await readFile(join(folder, "clip.mjpeg"))), vp8: splitIvf(await readFile(join(folder, "clip.ivf"))), lampOn };
    if (clip.jpeg.length !== count || clip.vp8.length !== count) throw new Error("ffmpeg returned the wrong number of pictures.");
    return clip;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export function splitJpegs(data: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  for (let start = 0; start < data.length;) {
    const end = data.indexOf(Buffer.from([0xff, 0xd9]), start);
    if (end < 0) break;
    frames.push(data.subarray(start, end + 2));
    start = end + 2;
  }
  return frames;
}

function splitIvf(data: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  for (let offset = 32; offset < data.length;) {
    const size = data.readUInt32LE(offset);
    frames.push(data.subarray(offset + 12, offset + 12 + size));
    offset += 12 + size;
  }
  return frames;
}
