import { spawn, type ChildProcess } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { MediaStreamTrack, RtpPacket, type RTCPeerConnection } from "werift";
import type { VideoSource } from "./sources.js";

const FPS = 24;
/** Enough to look live, and about 2 Mbit/s through a tunnel. */
const JPEG_FPS = 8;
const SIZE = "640:360";
const FIT = `scale=${SIZE}:force_original_aspect_ratio=decrease,pad=${SIZE}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
const PAYLOAD_TYPE = 96;
const RTP_TICKS_PER_FRAME = 90_000 / FPS;
const USER_AGENT = "MCP-Realtime-Demo/0.1 (public video demo)";

/**
 * Each FFmpeg restart resets its RTP clock and sequence numbers. This keeps both continuous on the
 * negotiated track, so that receivers can decode the new key frame.
 */
function createRtpForwarder(track: MediaStreamTrack) {
  let lastSequence: number | undefined;
  let lastTimestamp: number | undefined;
  return () => {
    let sequenceOffset: number | undefined;
    let timestampOffset = 0;
    return (packet: RtpPacket) => {
      const { header } = packet;
      if (sequenceOffset === undefined) {
        sequenceOffset = lastSequence === undefined ? 0 : lastSequence + 1 - header.sequenceNumber;
        timestampOffset = lastTimestamp === undefined ? 0 : lastTimestamp + RTP_TICKS_PER_FRAME - header.timestamp;
      }
      header.sequenceNumber = (header.sequenceNumber + sequenceOffset) & 0xffff;
      header.timestamp = (header.timestamp + timestampOffset) >>> 0;
      lastSequence = header.sequenceNumber;
      lastTimestamp = header.timestamp;
      track.writeRtp(packet);
    };
  };
}

function inputArgs(source: VideoSource | "test-pattern", realTime: boolean): string[] {
  const pace = realTime ? ["-re"] : [];
  if (source === "test-pattern") return [...pace, "-f", "lavfi", "-i", `testsrc2=size=640x360:rate=${FPS}`];
  const network = source.localPath ? pace
    : /^rtsps?:/.test(source.url) ? ["-rtsp_transport", "tcp", "-timeout", "8000000"]
    : [
        "-rw_timeout", "8000000", "-user_agent", USER_AGENT,
        ...(source.loop ? [] : ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "4"]), ...pace,
      ];
  return [
    ...network, ...(source.loop && realTime ? ["-stream_loop", "-1"] : []),
    ...(source.startAt === undefined ? [] : ["-ss", String(source.startAt)]), "-i", source.localPath ?? source.url,
  ];
}

/** One picture as a JPEG: the current one from a stream, or the first one from a recording. */
export function captureStill(source: VideoSource): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-nostdin", ...inputArgs(source, false),
      "-map", "0:v:0", "-frames:v", "1", "-vf", FIT, "-c:v", "mjpeg", "-pix_fmt", "yuvj420p", "-q:v", "4", "-f", "image2pipe", "pipe:1",
    ], { stdio: ["ignore", "pipe", "ignore"], timeout: 12_000, killSignal: "SIGKILL" });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.once("close", () => {
      if (chunks.length > 0) resolve(Buffer.concat(chunks));
      else reject(new Error("No picture."));
    });
  });
}

/** Where a viewer's video goes. */
export interface VideoOutput {
  /** Plays until the signal aborts, and calls `onStart` with the first picture. Rejects when it stops by itself. */
  play(source: VideoSource | "test-pattern", signal: AbortSignal, onStart: () => void): Promise<void>;
  stop?(): void;
}

/** Sends VP8 on a new track of a peer connection. */
export function peerOutput(peer: RTCPeerConnection): VideoOutput {
  const track = new MediaStreamTrack({ kind: "video" });
  peer.addTransceiver(track, { direction: "sendonly" });
  const forward = createRtpForwarder(track);
  return {
    async play(source, signal, onStart) {
      const write = forward();
      let started = false;
      await streamVideo(source, signal, (packet) => {
        if (!started) {
          started = true;
          onStart();
        }
        write(packet);
      });
    },
    stop: () => track.stop(),
  };
}

/** Runs FFmpeg until the signal aborts. `read` gets its output, and says when a picture arrived. */
async function encode(
  source: VideoSource | "test-pattern",
  signal: AbortSignal,
  output: string[],
  read: (child: ChildProcess, handlers: { alive: () => void; fail: (error: Error) => void }) => void,
): Promise<void> {
  if (signal.aborted) return;
  const child = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-nostdin", ...inputArgs(source, true), "-map", "0:v:0", "-an", ...output,
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let stderr = "";
  let failure: Error | undefined;
  let lastPictureAt = Date.now();
  let kill: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    if (kill) return;
    child.kill("SIGTERM");
    kill = setTimeout(() => child.kill("SIGKILL"), 1200);
  };
  const fail = (error: Error) => { failure ??= error; stop(); };

  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-1000); });
  child.on("error", (error) => { failure = error; });
  read(child, { alive: () => { lastPictureAt = Date.now(); }, fail });

  signal.addEventListener("abort", stop, { once: true });
  const watchdog = setInterval(() => {
    if (Date.now() - lastPictureAt >= 12_000) fail(new Error("FFmpeg stopped producing video"));
  }, 500);

  try {
    const [code, exitSignal] = await new Promise<[number | null, string | null]>((resolve) => {
      child.once("close", (code, exitSignal) => resolve([code, exitSignal]));
    });
    if (!signal.aborted) {
      const detail = source !== "test-pattern" && source.privateUrl ? "" : stderr.trim();
      throw failure ?? new Error(`FFmpeg exited (${code ?? exitSignal})${detail ? `: ${detail}` : ""}`);
    }
  } finally {
    signal.removeEventListener("abort", stop);
    clearInterval(watchdog);
    clearTimeout(kill);
  }
}

/** Sends a source as VP8 until the signal aborts. Rejects when it stops by itself. */
async function streamVideo(
  source: VideoSource | "test-pattern",
  signal: AbortSignal,
  onPacket: (packet: RtpPacket) => void,
): Promise<void> {
  const socket = createSocket("udp4");
  const listening = once(socket, "listening");
  socket.bind(0, "127.0.0.1");
  try {
    await listening;
  } catch (error) {
    try { socket.close(); } catch {}
    throw error;
  }

  try {
    const { port } = socket.address();
    await encode(source, signal, [
      "-vf", `fps=${FPS},${FIT}`,
      "-c:v", "libvpx", "-pix_fmt", "yuv420p", "-deadline", "realtime", "-cpu-used", "6",
      "-lag-in-frames", "0", "-g", String(FPS), "-threads", "2", "-b:v", "900k",
      "-payload_type", String(PAYLOAD_TYPE), "-f", "rtp", `rtp://127.0.0.1:${port}?rtcpport=${port}&pkt_size=1200`,
    ], (child, { alive, fail }) => {
      child.stdout!.resume();
      socket.on("error", fail);
      socket.on("message", (packet) => {
        if (signal.aborted || packet.length < 13 || (packet[0] >> 6) !== 2 || (packet[1] & 127) !== PAYLOAD_TYPE) return;
        alive();
        onPacket(RtpPacket.deSerialize(packet));
      });
    });
  } finally {
    await new Promise<void>((resolve) => socket.close(() => resolve()));
  }
}

const JPEG_END = Buffer.from([0xff, 0xd9]);

/** Sends a source as JPEG pictures, for a view that cannot receive WebRTC. */
export function jpegOutput(onPicture: (picture: Buffer) => void): VideoOutput {
  return {
    async play(source, signal, onStart) {
      let started = false;
      let pending = Buffer.alloc(0);
      await encode(source, signal, [
        "-vf", `fps=${JPEG_FPS},${FIT}`, "-c:v", "mjpeg", "-pix_fmt", "yuvj420p", "-q:v", "6", "-f", "image2pipe", "pipe:1",
      ], (child, { alive }) => {
        child.stdout!.on("data", (chunk: Buffer) => {
          if (signal.aborted) return;
          // Compressed picture data escapes 0xff, so this only matches the end of a picture.
          let from = Math.max(0, pending.length - 1);
          pending = Buffer.concat([pending, chunk]);
          for (let end; (end = pending.indexOf(JPEG_END, from)) >= 0; from = 0) {
            alive();
            if (!started) {
              started = true;
              onStart();
            }
            onPicture(pending.subarray(0, end + 2));
            pending = pending.subarray(end + 2);
          }
        });
      });
    },
  };
}
