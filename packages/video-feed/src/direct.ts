import { randomUUID } from "node:crypto";
import type { StartRealtimeMcpServerOptions } from "@mcp-realtime/ext-realtime/server";
import { DIRECT_VIEW_KEY, DIRECT_MESSAGE, type DirectView } from "./protocol.js";
import type { FeedDefinition } from "./server.js";
import type { FeedSession, Viewer } from "./session.js";
import { jpegOutput, type VideoOutput } from "./video.js";

/** Each one runs FFmpeg, and the address is public. */
const MAX_OPEN = 6;
const MAX_OFFERS = 500;
/** Skip pictures while this many bytes wait, so that a slow viewer falls behind in rate and not in time. */
const MAX_WAITING = 150_000;

/** Named, so that the servers' declarations do not have to refer to Express. */
export interface ConfigureApp {
  (app: Parameters<NonNullable<StartRealtimeMcpServerOptions["configureApp"]>>[0]): void;
}

interface Running { session: FeedSession; stop(): Promise<void> }
interface Offer { caller: string; cameraId: string; end?: () => void }

/**
 * A polyfill for hosts without `realtime`, such as ChatGPT: the App reads the feed from this server, over
 * one HTTPS response with pictures and state. It gives up what `realtime` is for. The host cannot see,
 * pause or share the feed, and the App needs network access. So it is off unless `DIRECT_VIEW_URL` is set.
 */
export class DirectViews {
  private readonly base?: URL;
  private readonly offers = new Map<string, Offer>();
  private readonly receivers = new Map<string, { receive(payload: unknown): void }>();
  private open = 0;

  constructor(
    private readonly feed: FeedDefinition,
    private readonly start: (viewer: Viewer, output: VideoOutput) => Running,
  ) {
    const url = process.env.DIRECT_VIEW_URL?.trim();
    if (url) this.base = new URL(url);
  }

  /** Lets the App connect to this server, and to nothing else. */
  get resourceMeta() {
    return this.base && { ui: { csp: { connectDomains: [this.base.origin] }, availableDisplayModes: ["inline", "fullscreen"] } };
  }

  /** For the App only: hosts do not show a result's `_meta` to the model. The ID is the permission to watch. */
  offer(caller: string, cameraId: string): Record<string, unknown> | undefined {
    if (!this.base) return undefined;
    const id = randomUUID();
    this.offers.set(id, { caller, cameraId });
    for (const [old, { end }] of this.offers) {
      if (this.offers.size <= MAX_OFFERS) break;
      if (!end) this.offers.delete(old);
    }
    const view: DirectView = { url: new URL(`/direct/${id}`, this.base).href, tool: this.feed.tools.connect.name };
    return { [DIRECT_VIEW_KEY]: view };
  }

  readonly addRoutes: ConfigureApp = (app) => {
    if (!this.base) return;

    app.get("/direct/:id", (req, res) => {
      const offer = this.offers.get(req.params.id);
      if (!offer) return void res.status(404).end();
      offer.end?.();
      if (this.open >= MAX_OPEN) return void res.status(503).end();
      this.open++;

      res.writeHead(200, {
        "Content-Type": "application/octet-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no",
      });
      const send = (type: number, payload: Buffer) => {
        const header = Buffer.alloc(5);
        header.writeUInt8(type, 0);
        header.writeUInt32BE(payload.length, 1);
        res.write(Buffer.concat([header, payload]));
      };
      const { session, stop } = this.start({
        caller: offer.caller,
        params: { cameraId: offer.cameraId },
        sendApp: (payload) => {
          // Reopening the view shows the camera the user last chose.
          offer.cameraId = (payload as { cameraId: string }).cameraId;
          send(DIRECT_MESSAGE.state, Buffer.from(JSON.stringify(payload)));
        },
      }, jpegOutput((picture) => {
        if (res.writableLength < MAX_WAITING) send(DIRECT_MESSAGE.picture, picture);
      }));
      const running = { receive: (payload: unknown) => session.receive(payload) };
      this.receivers.set(req.params.id, running);

      let ended = false;
      const end = () => {
        if (ended) return;
        ended = true;
        if (offer.end === end) offer.end = undefined;
        if (this.receivers.get(req.params.id) === running) this.receivers.delete(req.params.id);
        res.end();
        void stop().finally(() => { this.open--; });
      };
      offer.end = end;
      res.on("close", end);
      session.start();
    });

    app.post("/direct/:id", (req, res) => {
      const running = this.receivers.get(req.params.id);
      running?.receive(req.body);
      res.status(running ? 204 : 404).end();
    });
  };
}
