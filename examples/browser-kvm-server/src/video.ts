import { createSocket } from "node:dgram";
import { once } from "node:events";
import { RtpPacket } from "werift";
import { FPS } from "./protocol.js";
import { managedProcess } from "./process.js";

const PAYLOAD_TYPE = 96;

export async function encodeVideo(
  format: "mjpeg" | "ppm",
  frame: () => Buffer | undefined,
  signal: AbortSignal,
  onPacket: (packet: RtpPacket) => void,
): Promise<void> {
  const socket = createSocket("udp4");
  try {
    const listening = once(socket, "listening");
    socket.bind(0, "127.0.0.1");
    await listening;
    if (signal.aborted) return;

    const port = socket.address().port;
    const proc = managedProcess(process.env.BROWSER_KVM_FFMPEG || "ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-nostdin",
      "-f", "image2pipe", "-probesize", "32", "-analyzeduration", "0", "-framerate", String(FPS),
      "-c:v", format, "-i", "pipe:0",
      "-an", "-c:v", "libvpx", "-pix_fmt", "yuv420p", "-deadline", "realtime", "-cpu-used", "6",
      "-lag-in-frames", "0", "-g", String(FPS), "-threads", "2", "-b:v", "1400k",
      "-payload_type", String(PAYLOAD_TYPE), "-f", "rtp",
      `rtp://127.0.0.1:${port}?rtcpport=${port}&pkt_size=1200`,
    ], { stdio: ["pipe", "ignore", "pipe"] });
    const input = proc.child.stdin!;
    let stderr = "";
    let failure: Error | undefined;
    let lastPacketAt = Date.now();
    const stop = () => { void proc.close(); };
    input.on("error", () => {});
    proc.child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-1200); });
    socket.on("error", (error) => { failure = error; stop(); });
    socket.on("message", (packet) => {
      if (signal.aborted || packet.length < 13 || packet[0] >> 6 !== 2 || (packet[1] & 127) !== PAYLOAD_TYPE) return;
      lastPacketAt = Date.now();
      onPacket(RtpPacket.deSerialize(packet));
    });

    signal.addEventListener("abort", stop, { once: true });
    const timer = setInterval(() => {
      if (Date.now() - lastPacketAt > 12_000) {
        failure = new Error("FFmpeg stopped producing VP8 packets.");
        stop();
        return;
      }
      const latest = frame();
      if (latest && !input.destroyed && !input.writableNeedDrain) input.write(latest);
    }, 1000 / FPS);
    try {
      const exit = await proc.done;
      if (!signal.aborted) throw failure ?? new Error(`FFmpeg exited (${exit}). ${stderr.trim()}`);
    } finally {
      clearInterval(timer);
      signal.removeEventListener("abort", stop);
      await proc.close();
    }
  } finally {
    await new Promise<void>((resolve) => socket.close(() => resolve()));
  }
}
