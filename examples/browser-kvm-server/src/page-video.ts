import { spawn } from "node:child_process";
import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import type { RTCPeerConnection } from "werift";
import { findChromium, openChromium } from "./browser-engine.js";
import { encodeVideo } from "./video.js";
import { createViewer } from "./viewer.js";

/** Whether this computer has what a video of a page needs: Chrome or Chromium, and FFmpeg. */
export async function canStreamPages(): Promise<boolean> {
  const ffmpeg = new Promise<boolean>((resolve) => {
    const child = spawn(process.env.BROWSER_KVM_FFMPEG || "ffmpeg", ["-version"], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
  return Boolean(await findChromium().catch(() => undefined)) && ffmpeg;
}

/**
 * Live video of one web page, for servers that draw something in a page and want to show it as a screen.
 * A headless browser has the page open only while somebody watches, and all viewers share it.
 */
export class PageVideo {
  private readonly viewers = new Set<(packet: Buffer) => void>();
  private playback?: { stop: AbortController; done: Promise<void> };

  /** `url` is asked for each time the browser starts. */
  constructor(private readonly url: () => Promise<string>, private readonly onError: (error: Error) => void) {}

  /** Adds the video to a new connection. Call it in the source's `onPeer`. */
  addViewer(connection: RealtimeServerConnection, peer: RTCPeerConnection): void {
    const { video } = createViewer(connection, peer);
    this.viewers.add(video);
    connection.signal.addEventListener("abort", () => {
      this.viewers.delete(video);
      if (this.viewers.size === 0) this.playback?.stop.abort();
    }, { once: true });
    this.start();
  }

  async close(): Promise<void> {
    this.viewers.clear();
    this.playback?.stop.abort();
    await this.playback?.done;
  }

  private start() {
    if (this.playback?.stop.signal.aborted === false) return;
    const previous = this.playback?.done;
    const stop = new AbortController();
    const done = (async () => {
      await previous;
      await this.play(stop);
    })().catch((error: Error) => { if (!stop.signal.aborted) this.onError(error); })
      // The next viewer starts it again, also after a failure.
      .finally(() => stop.abort());
    this.playback = { stop, done };
  }

  private async play(stop: AbortController) {
    const { signal } = stop;
    if (signal.aborted) return;
    const executable = await findChromium();
    if (!executable) throw new Error("Chrome or Chromium is not installed.");
    const url = await this.url();
    let frame: Buffer | undefined;
    let failure: Error | undefined;
    const engine = await openChromium(executable, url, signal, (latest) => { frame = latest; }, () => {}, (message) => {
      failure = new Error(message);
      stop.abort();
    });
    try {
      await encodeVideo(engine.format, () => frame, signal, (packet) => {
        const bytes = packet.serialize();
        for (const video of this.viewers) video(bytes);
      });
    } finally {
      await engine.close();
      if (failure) this.onError(failure);
    }
  }
}
