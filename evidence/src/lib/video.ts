import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const WIDTH = 640;
export const HEIGHT = 360;
export const FPS = 10;
const FRAME_BYTES = (WIDTH * HEIGHT * 3) / 2;
/** Real street footage (CC0), so that compressed sizes are realistic. */
const FOOTAGE = fileURLToPath(new URL("../../../examples/tokyo-traffic-server/archives/shibuya-crossing.webm", import.meta.url));
const CACHE = fileURLToPath(new URL("../../.cache/", import.meta.url));

export interface Clip {
  /** The same frames, encoded both ways before the test starts so that neither pays for encoding. */
  jpeg: Buffer[];
  vp8: Buffer[];
}

export function rect(luma: Uint8Array, x: number, y: number, w: number, h: number, value: number): void {
  for (let row = y; row < y + h; row += 1) luma.fill(value, row * WIDTH + x, row * WIDTH + x + w);
}

// Every frame carries its own number as a row of black and white blocks that survives compression.
const BITS = 12;
const BLOCK = 24;
const drawNumber = (luma: Uint8Array, value: number) => {
  for (let bit = 0; bit < BITS; bit += 1) rect(luma, bit * BLOCK, 0, BLOCK, BLOCK, (value >> bit) & 1 ? 235 : 16);
};
export const lumaAt = (luma: Uint8Array, x: number, y: number) => {
  let sum = 0;
  for (let dy = -4; dy < 4; dy += 1) for (let dx = -4; dx < 4; dx += 1) sum += luma[(y + dy) * WIDTH + x + dx]!;
  return sum / 64;
};
export function readNumber(luma: Uint8Array): number {
  let value = 0;
  for (let bit = 0; bit < BITS; bit += 1) if (lumaAt(luma, bit * BLOCK + BLOCK / 2, BLOCK / 2) > 126) value |= 1 << bit;
  return value;
}

export async function buildClip(name: string, frames: number, draw: (luma: Uint8Array, frame: number) => void): Promise<Clip> {
  mkdirSync(CACHE, { recursive: true });
  const jpegPath = `${CACHE}${name}.mjpeg`;
  const ivfPath = `${CACHE}${name}.ivf`;
  if (!existsSync(jpegPath) || !existsSync(ivfPath)) {
    const source = spawn("ffmpeg", ["-v", "error", "-stream_loop", "-1", "-i", FOOTAGE, "-an",
      "-vf", `fps=${FPS},scale=${WIDTH}:${HEIGHT},format=yuv420p`, "-frames:v", String(frames), "-f", "rawvideo", "pipe:1"],
    { stdio: ["ignore", "pipe", "inherit"] });
    const encoder = spawn("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${WIDTH}x${HEIGHT}`,
      "-r", String(FPS), "-i", "pipe:0",
      "-map", "0:v", "-c:v", "mjpeg", "-q:v", "5", "-f", "mjpeg", `${jpegPath}.tmp`,
      "-map", "0:v", "-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "5", "-b:v", "1M", "-g", String(FPS),
      "-auto-alt-ref", "0", "-error-resilient", "1", "-f", "ivf", `${ivfPath}.tmp`],
    { stdio: ["pipe", "ignore", "inherit"] });
    const failed = new Promise<never>((_resolve, reject) => {
      source.on("error", reject);
      encoder.on("error", () => reject(new Error("ffmpeg with libvpx is required to build the test video")));
    });
    const finished = new Promise<void>((resolve, reject) => {
      encoder.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`))));
    });
    const drawn = (async () => {
      let frame = 0;
      for await (const raw of chunksOf(source.stdout, FRAME_BYTES)) {
        draw(raw, frame);
        drawNumber(raw, frame);
        frame += 1;
        if (!encoder.stdin.write(raw)) await new Promise((resolve) => encoder.stdin.once("drain", resolve));
      }
      encoder.stdin.end();
      if (frame !== frames) throw new Error(`Expected ${frames} source frames, got ${frame}`);
      await finished;
    })();
    await Promise.race([drawn, failed]);
    renameSync(`${jpegPath}.tmp`, jpegPath);
    renameSync(`${ivfPath}.tmp`, ivfPath);
  }
  const clip = { jpeg: splitJpegs(readFileSync(jpegPath)), vp8: splitIvf(readFileSync(ivfPath)) };
  if (clip.jpeg.length !== frames || clip.vp8.length !== frames) throw new Error(`The cached clip ${name} is incomplete; delete ${CACHE}`);
  return clip;
}

export async function* chunksOf(stream: AsyncIterable<Buffer>, size: number): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  let held = 0;
  for await (const chunk of stream) {
    parts.push(chunk);
    held += chunk.length;
    if (held < size) continue;
    let whole = Buffer.concat(parts);
    for (; whole.length >= size; whole = whole.subarray(size)) yield Buffer.from(whole.subarray(0, size));
    parts = [whole];
    held = whole.length;
  }
}

function splitJpegs(data: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  for (let start = 0; start < data.length;) {
    const end = data.indexOf(Buffer.from([0xff, 0xd9]), start);
    if (end < 0) break;
    frames.push(data.subarray(start, end + 2));
    start = end + 2;
  }
  return frames;
}

export function splitIvf(data: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  for (let offset = 32; offset < data.length;) {
    const size = data.readUInt32LE(offset);
    frames.push(data.subarray(offset + 12, offset + 12 + size));
    offset += 12 + size;
  }
  return frames;
}

export function toIvf(frames: Buffer[]): Buffer {
  const header = Buffer.alloc(32);
  header.write("DKIF", 0);
  header.writeUInt16LE(32, 6);
  header.write("VP80", 8);
  header.writeUInt16LE(WIDTH, 12);
  header.writeUInt16LE(HEIGHT, 14);
  header.writeUInt32LE(FPS, 16);
  header.writeUInt32LE(1, 20);
  header.writeUInt32LE(frames.length, 24);
  return Buffer.concat([header, ...frames.flatMap((frame, index) => {
    const head = Buffer.alloc(12);
    head.writeUInt32LE(frame.length, 0);
    head.writeUInt32LE(index, 4);
    return [head, frame];
  })]);
}

async function ffmpeg(args: string[], input: Buffer): Promise<AsyncIterable<Buffer>> {
  const child = spawn("ffmpeg", ["-v", "error", ...args], { stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  return child.stdout;
}

/** Decodes frames to luma, one output for each input. The scorer reads pixels, never test bookkeeping. */
export async function decode(codec: "vp8" | "jpeg", frames: Buffer[]): Promise<Buffer[]> {
  if (!frames.length) return [];
  const input = codec === "vp8" ? toIvf(frames) : Buffer.concat(frames);
  const out: Buffer[] = [];
  const stream = await ffmpeg(["-f", codec === "vp8" ? "ivf" : "mjpeg", "-i", "pipe:0", "-fps_mode", "passthrough",
    "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], input);
  for await (const frame of chunksOf(stream, WIDTH * HEIGHT)) out.push(frame);
  if (out.length !== frames.length) throw new Error(`Decoded ${out.length} of ${frames.length} ${codec} frames`);
  return out;
}

/** Turns the newest frame of a VP8 run (starting at a keyframe) into a JPEG, as a host would for a model. */
export async function lastFrameAsJpeg(frames: Buffer[]): Promise<Buffer> {
  const parts: Buffer[] = [];
  const stream = await ffmpeg(["-f", "ivf", "-i", "pipe:0", "-vf", `select=eq(n\\,${frames.length - 1})`, "-frames:v", "1",
    "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe", "pipe:1"], toIvf(frames));
  for await (const chunk of stream) parts.push(chunk);
  if (!parts.length) throw new Error("No frame could be decoded");
  return Buffer.concat(parts);
}

export function saveCache(name: string, data: Buffer): string {
  mkdirSync(CACHE, { recursive: true });
  const path = `${CACHE}${name}`;
  writeFileSync(path, data);
  return path;
}
