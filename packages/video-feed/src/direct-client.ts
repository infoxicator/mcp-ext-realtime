import type { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import { DIRECT_MESSAGE, DIRECT_VIEW_KEY, type DirectView } from "./protocol.js";

/** How often the model gets the latest picture, if the host accepts pictures as context. */
const MODEL_PICTURE_MS = 3_000;
const RETRY_MS = 1_500;

export function directViewIn(result: { _meta?: Record<string, unknown> } | undefined): DirectView | undefined {
  return z.object({ url: z.url(), tool: z.string() }).safeParse(result?._meta?.[DIRECT_VIEW_KEY]).data;
}

export interface DirectFeedEvents {
  onOpen(open: boolean): void;
  onState(payload: unknown): void;
  onPicture(picture: ImageBitmap): void;
}

/** Reads a feed from its server, for a host without `realtime`. Reopens it until it is stopped. */
export class DirectFeed {
  private readonly controller = new AbortController();
  private latest?: Uint8Array<ArrayBuffer>;
  private state?: { cameraName: string; location: string; footage: string; videoTitle: string | null };
  private drawing = false;

  constructor(private readonly app: App, private view: DirectView, private readonly events: DirectFeedEvents) {
    void this.run();
    if (app.getHostCapabilities()?.updateModelContext?.image) {
      const timer = setInterval(() => void this.tellModel(), MODEL_PICTURE_MS);
      this.controller.signal.addEventListener("abort", () => clearInterval(timer));
    }
  }

  stop() {
    this.controller.abort();
  }

  send(payload: unknown) {
    void fetch(this.view.url, {
      method: "POST", headers: { "Content-Type": "application/json", ...TUNNEL }, body: JSON.stringify(payload),
    }).catch(() => {});
  }

  private async run() {
    const { signal } = this.controller;
    while (!signal.aborted) {
      try {
        const response = await fetch(this.view.url, { signal, headers: TUNNEL, cache: "no-store" });
        // The server restarted, or the chat was reopened later. Ask for a new address.
        if (response.status === 404) {
          const result = await this.app.callServerTool({ name: this.view.tool, arguments: {} });
          this.view = directViewIn(result) ?? this.view;
        } else if (response.ok && response.body) {
          this.events.onOpen(true);
          await this.read(response.body.getReader());
        }
      } catch {
        // Try again below.
      }
      this.events.onOpen(false);
      if (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }

  private async read(reader: ReadableStreamDefaultReader<Uint8Array>) {
    let pending = new Uint8Array(0);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      const joined = new Uint8Array(pending.length + value.length);
      joined.set(pending);
      joined.set(value, pending.length);
      let at = 0;
      while (joined.length - at >= 5) {
        const length = new DataView(joined.buffer, at + 1, 4).getUint32(0);
        if (joined.length - at - 5 < length) break;
        const payload = joined.slice(at + 5, at + 5 + length);
        if (joined[at] === DIRECT_MESSAGE.state) {
          this.state = JSON.parse(new TextDecoder().decode(payload));
          // The last picture is from the previous camera. Do not give it to the model under this one's name.
          if (this.state?.footage === "loading") this.latest = undefined;
          this.events.onState(this.state);
        } else if (joined[at] === DIRECT_MESSAGE.picture) {
          this.latest = payload;
          void this.draw(payload);
        }
        at += 5 + length;
      }
      pending = joined.slice(at);
    }
  }

  private async draw(picture: Uint8Array<ArrayBuffer>) {
    if (this.drawing) return;
    this.drawing = true;
    try {
      this.events.onPicture(await createImageBitmap(new Blob([picture], { type: "image/jpeg" })));
    } catch {
      // A damaged picture. The next one replaces it.
    } finally {
      this.drawing = false;
    }
  }

  /** Each call replaces the last, so the model has the picture from just before its turn. */
  private async tellModel() {
    if (!this.latest || !this.state || document.hidden) return;
    const { cameraName, location, footage, videoTitle } = this.state;
    let binary = "";
    for (let at = 0; at < this.latest.length; at += 0x8000) binary += String.fromCharCode(...this.latest.subarray(at, at + 0x8000));
    await this.app.updateModelContext({
      content: [
        { type: "text", text: `The picture the user sees now: ${cameraName} (${location}), “${videoTitle ?? "untitled"}”. Footage: ${footage}. Taken at ${new Date().toISOString()}.` },
        { type: "image", data: btoa(binary), mimeType: "image/jpeg" },
      ],
    }).catch(() => {});
  }
}

/** ngrok's free tunnels answer browsers with a warning page unless a request has this header. */
const TUNNEL = { "ngrok-skip-browser-warning": "1" };
