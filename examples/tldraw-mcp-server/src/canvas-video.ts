import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PageVideo } from "@mcp-realtime/browser-kvm-server/page-video";
import type { CanvasState } from "./canvas-state.js";

const page = new URL(import.meta.url.endsWith(".ts") ? "../dist/canvas-video.html" : "../canvas-video.html", import.meta.url);

/**
 * The canvas as live video. The server has only the shapes, so a headless browser draws them with the real editor.
 *
 * That browser gets its page and the changes from an address on this computer only, with a key in it. It can watch the
 * canvas, but not change it.
 */
export class CanvasVideo {
  private readonly key = randomBytes(24).toString("base64url");
  private server?: Promise<Server>;
  private readonly video = new PageVideo(
    async () => `http://127.0.0.1:${((await (this.server ??= this.listen())).address() as AddressInfo).port}/${this.key}/`,
    (error) => console.error("[tldraw-mcp-server] The video stopped:", error.message),
  );
  readonly addViewer = this.video.addViewer.bind(this.video);

  constructor(private readonly canvas: CanvasState) {}

  async close(): Promise<void> {
    await this.video.close();
    const server = await this.server;
    server?.closeAllConnections();
    server?.close();
  }

  private listen(): Promise<Server> {
    const server = createServer((request, response) => {
      if (request.url === `/${this.key}/`) {
        void readFile(page).then(
          (html) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html),
          () => response.writeHead(500).end("Build the page first."),
        );
      } else if (request.url === `/${this.key}/events`) {
        const id = `video-${randomUUID()}`;
        response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        this.canvas.connect(id, "video", (event) => response.write(`data: ${JSON.stringify(event)}\n\n`));
        response.on("close", () => this.canvas.disconnect(id));
      } else response.writeHead(404).end();
    });
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(server));
    });
  }
}
