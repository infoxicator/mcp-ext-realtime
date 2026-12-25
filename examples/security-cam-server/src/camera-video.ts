import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import type { MediaStreamTrack } from "werift";
import { FPS, HEIGHT, WIDTH } from "./camera-sim.js";

export type CameraSource =
  | { kind: "sim" | "webcam" | "screen" }
  | { kind: "rtsp"; url: string };

const RTP_PAYLOAD_TYPE = 96;
const FIT = `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
/** A night camera: hardly any colour, soft, and with grain. */
const SIM_FILTER = "gblur=sigma=0.8,eq=saturation=0.22:contrast=1.12:brightness=0.03,noise=alls=9:allf=t,vignette=angle=PI/5.5";

export function readCameraSource(value: string): CameraSource {
  if (value === "sim" || value === "webcam" || value === "screen") return { kind: value };
  if (value.startsWith("rtsp://") && URL.canParse(value)) return { kind: "rtsp", url: value };
  throw new Error("SOURCE must be sim, webcam, screen, or an rtsp:// URL.");
}

function inputArgs(source: CameraSource): string[] {
  switch (source.kind) {
    case "sim":
      return ["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", `${WIDTH}x${HEIGHT}`,
        "-framerate", String(FPS), "-i", "pipe:0"];
    case "webcam":
      if (process.platform !== "darwin") throw new Error("SOURCE=webcam requires macOS AVFoundation.");
      return ["-f", "avfoundation", "-framerate", process.env.AVFOUNDATION_FPS ?? "30",
        "-i", `${process.env.WEBCAM_DEVICE ?? "0"}:none`];
    case "screen":
      if (process.platform === "darwin") {
        return ["-f", "avfoundation", "-framerate", String(FPS), "-capture_cursor", "1",
          "-i", `${process.env.SCREEN_DEVICE ?? "Capture screen 0"}:none`];
      }
      if (process.platform === "linux" && process.env.DISPLAY) {
        return ["-f", "x11grab", "-framerate", String(FPS), "-i", process.env.DISPLAY];
      }
      throw new Error("SOURCE=screen requires macOS AVFoundation or an X11 DISPLAY.");
    case "rtsp":
      return ["-rtsp_transport", "tcp", "-i", source.url];
  }
}

/** One current frame as a JPEG, for hosts that cannot open the feed. */
export function captureStill(source: CameraSource, renderFrame: () => Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-nostdin", ...inputArgs(source),
      "-map", "0:v:0", "-frames:v", "1", "-vf", source.kind === "sim" ? SIM_FILTER : FIT,
      "-c:v", "mjpeg", "-pix_fmt", "yuvj420p", "-q:v", "4", "-f", "image2pipe", "pipe:1",
    ], { stdio: ["pipe", "pipe", "ignore"], timeout: 12_000, killSignal: "SIGKILL" });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.once("close", () => {
      if (chunks.length > 0) resolve(Buffer.concat(chunks));
      else reject(new Error("The camera returned no picture."));
    });
    child.stdin.end(source.kind === "sim" ? renderFrame() : undefined);
  });
}

export async function startCameraVideo(
  source: CameraSource,
  track: MediaStreamTrack,
  renderFrame: () => Buffer,
  signal: AbortSignal,
  fail: (error: Error) => void,
): Promise<() => Promise<void>> {
  const input = inputArgs(source);
  const udp = createSocket("udp4");
  const closeUdp = () => new Promise<void>((resolve) => udp.close(() => resolve()));

  udp.bind(0, "127.0.0.1");
  try {
    await once(udp, "listening");
  } catch (error) {
    await closeUdp();
    throw error;
  }
  udp.on("error", fail);
  if (signal.aborted) return closeUdp;

  // FFmpeg sends RTP to this session's ephemeral loopback socket.
  udp.on("message", (packet) => {
    if (!signal.aborted && packet.length >= 12 && (packet[0] >> 6) === 2
      && (packet[1] & 127) === RTP_PAYLOAD_TYPE) {
      track.writeRtp(packet);
    }
  });

  const child = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-nostdin", ...input,
    "-map", "0:v:0", "-an",
    "-vf", source.kind === "sim"
      ? SIM_FILTER
      : `fps=${FPS},${FIT}`,
    "-c:v", "libvpx", "-pix_fmt", "yuv420p", "-deadline", "realtime", "-cpu-used", "6",
    "-lag-in-frames", "0", "-g", String(FPS), "-threads", "2", "-b:v", "900k",
    "-payload_type", String(RTP_PAYLOAD_TYPE), "-f", "rtp",
    `rtp://127.0.0.1:${udp.address().port}?rtcpport=${udp.address().port}&pkt_size=1200`,
  ], { stdio: ["pipe", "ignore", "pipe"] });

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
  child.on("error", fail);
  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") fail(error);
  });

  const closed = new Promise<void>((resolve) => {
    child.once("close", (code, exitSignal) => {
      resolve();
      if (!signal.aborted) {
        // FFmpeg can include configured RTSP credentials in diagnostic text.
        const detail = source.kind === "rtsp" ? "" : stderr.trim();
        fail(new Error(`FFmpeg exited (${code ?? exitSignal})${detail ? `: ${detail}` : ""}`));
      }
    });
  });

  let frames: ReturnType<typeof setInterval> | undefined;
  if (source.kind === "sim") {
    const writeFrame = () => {
      if (!child.stdin.destroyed && !child.stdin.writableNeedDrain) {
        child.stdin.write(renderFrame());
      }
    };
    writeFrame();
    frames = setInterval(writeFrame, 1000 / FPS);
  } else {
    child.stdin.end();
  }

  return async () => {
    clearInterval(frames);
    child.stdin.destroy();
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 1500);
    try {
      await Promise.all([closed, closeUdp()]);
    } finally {
      clearTimeout(kill);
    }
  };
}
