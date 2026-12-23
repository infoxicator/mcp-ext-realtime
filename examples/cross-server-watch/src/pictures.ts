/** One long-running ffmpeg for each kind of picture. Starting one for every look would block the process for up to 0.3 seconds each time. */
import { spawn, type ChildProcess } from "node:child_process";

/** ffmpeg holds on to the newest pictures until more follow, so each batch ends with a few that nobody wants. */
const EXTRA = 3;

class Decoder {
  private child?: ChildProcess;
  private sent = 0;
  private received = 0;
  private rest: Buffer = Buffer.alloc(0);
  private readonly wanted = new Map<number, { resolve: (picture: Buffer) => void; reject: (error: Error) => void }>();

  /** `next` finds the end of the first complete picture in the output, or -1. */
  constructor(private readonly codec: "VP80" | "MJPG", private readonly output: string[], private readonly next: (data: Buffer) => number) {}

  private start(): ChildProcess {
    // With more than one thread on either side, ffmpeg would also hold back one picture for each thread.
    const child = spawn("ffmpeg", ["-v", "error", "-threads", "1", "-probesize", "32", "-analyzeduration", "0", "-f", "ivf", "-i", "pipe:0",
      "-fps_mode", "passthrough", "-flush_packets", "1", "-threads", "1", ...this.output, "pipe:1"], { stdio: ["pipe", "pipe", "inherit"] });
    const failed = () => {
      if (this.child !== child) return;
      this.child = undefined;
      for (const { reject } of this.wanted.values()) reject(new Error("ffmpeg could not decode a picture. It needs ffmpeg with VP8."));
      this.wanted.clear();
    };
    child.on("error", failed);
    child.on("close", failed);
    child.stdin!.on("error", () => {});
    child.stdout!.on("data", (chunk: Buffer) => {
      this.rest = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
      for (let end = this.next(this.rest); end > 0; end = this.next(this.rest)) {
        const wanted = this.wanted.get(this.received);
        this.wanted.delete(this.received++);
        wanted?.resolve(Buffer.from(this.rest.subarray(0, end)));
        this.rest = this.rest.subarray(end);
      }
    });
    // It must not keep the program running, or outlive it.
    child.unref();
    for (const pipe of [child.stdin, child.stdout]) (pipe as unknown as { unref: () => void }).unref();
    process.once("exit", () => child.kill("SIGKILL"));
    const header = Buffer.alloc(32);
    header.write("DKIF", 0);
    header.writeUInt16LE(32, 6);
    header.write(this.codec, 8);
    // The real size is in the pictures.
    header.writeUInt16LE(320, 12);
    header.writeUInt16LE(180, 14);
    header.writeUInt32LE(10, 16);
    header.writeUInt32LE(1, 20);
    child.stdin!.write(header);
    this.sent = this.received = 0;
    this.rest = Buffer.alloc(0);
    return child;
  }

  /** Decodes a run of pictures and returns those at the given places. A VP8 run has to start with a complete one. */
  decode(run: Buffer[], places: number[]): Promise<Buffer[]> {
    if (!run.length || !places.length) return Promise.resolve([]);
    const { stdin } = this.child ??= this.start();
    const base = this.sent;
    const results = places.map((place) => new Promise<Buffer>((resolve, reject) => this.wanted.set(base + place, { resolve, reject })));
    for (const picture of [...run, ...Array<Buffer>(EXTRA).fill(run.at(-1)!)]) {
      const head = Buffer.alloc(12);
      head.writeUInt32LE(picture.length, 0);
      head.writeUInt32LE(this.sent++, 4);
      stdin!.write(head);
      stdin!.write(picture);
    }
    // Also keeps the program alive while it waits. A picture that ffmpeg refuses would leave every later one waiting for its place.
    const { child } = this;
    const late = setTimeout(() => child?.kill("SIGKILL"), 10_000);
    return Promise.all(results).finally(() => clearTimeout(late));
  }
}

export const jpegEnd = (data: Buffer) => { const at = data.indexOf(Buffer.from([0xff, 0xd9])); return at < 0 ? -1 : at + 2; };

const vp8 = new Decoder("VP80", ["-c:v", "mjpeg", "-q:v", "4", "-f", "mjpeg"], jpegEnd);
export const vp8ToJpeg = (run: Buffer[], places: number[]) => vp8.decode(run, places);

export const SMALL = { width: 160, height: 90 };
const small = SMALL.width * SMALL.height * 3;
const jpeg = new Decoder("MJPG", ["-vf", `scale=${SMALL.width}:${SMALL.height}`, "-pix_fmt", "rgb24", "-f", "rawvideo"], (data) => data.length >= small ? small : -1);
/** Red, green and blue of every pixel, in a smaller picture. */
export const jpegToPixels = (pictures: Buffer[]) => jpeg.decode(pictures, pictures.map((_, i) => i));

/** Starts both decoders, so that the first look is not slower than the rest. */
export async function warmUp(picture: Buffer, vp8Picture?: Buffer) {
  await Promise.all([jpegToPixels([picture]), vp8Picture && vp8ToJpeg([vp8Picture], [0])]);
}
