import { readFile } from "node:fs/promises";
import { act, done, opened, type Actor } from "@mcp-realtime/demo-state";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { actions, cursor, RESOURCE_URI, shapeId, SOURCE_ID, STATE_URI } from "./src/canvas-protocol.js";
import { CanvasState } from "./src/canvas-state.js";
import { CanvasVideo } from "./src/canvas-video.js";
import { canvasOrigin, hostedCanvasApp } from "./src/hosted-canvas.js";

export const SERVER_NAME = "tldraw-mcp-server";
const appPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);
const source = {
  id: SOURCE_ID,
  title: "Live tldraw canvas",
  description: "A shared tldraw drawing, with what each person has selected and who changed what.",
  stateResource: STATE_URI,
};

export interface CanvasServerOptions {
  /** The App shows the canvas page hosted there. Otherwise the App contains the canvas. */
  canvasUrl?: string;
  /** Offers the canvas as live video too, over WebRTC. Needs Chrome or Chromium, and FFmpeg. */
  video?: boolean;
}

export function createCanvasServer({ canvasUrl, video: offersVideo = false }: CanvasServerOptions = {}) {
  const hosted = canvasUrl ? canvasOrigin(canvasUrl) : undefined;
  const registry = new RealtimeRegistry();
  const canvas = new CanvasState(() => registry.stateChanged(SOURCE_ID));

  const video = offersVideo ? new CanvasVideo(canvas) : undefined;

  registry.registerSource({
    ...source, data: ["observations", "app"],
    // The editor needs no video, so a WebSocket stays the default.
    profiles: video ? ["websocket", "webrtc"] : ["websocket"],
    ...(video && { media: [{ kind: "video", direction: "server-to-host" }] }),
  }, {
    onPeer: video?.addViewer,
    describeState: () => [{ type: "text", text: canvas.describe() }],
    onConnect: (connection) => canvas.connect(connection.connectionId, connection.caller, (event) => connection.sendApp(event)),
    onApp: ({ connectionId }, payload) => canvas.receive(connectionId, payload),
    onClose: ({ connectionId }) => canvas.disconnect(connectionId),
  });

  const actorOf = (authInfo: AuthInfo | undefined): Actor => ({ caller: registry.callerId(authInfo), via: "tool" });
  const revision = z.number().int().nonnegative();

  function createServer(): McpServer {
    const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" }, { extensions: [registry.createServerExtension()] });

    registerAppTool(server, "connect_tldraw_canvas", {
      title: "Open tldraw canvas",
      description: "Open the shared canvas and read what is on it.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    }, async () => opened(source, canvas.describe()));

    server.registerTool("tldraw_get_shapes", {
      title: "Inspect tldraw shapes and live cursors",
      description: "Read the exact properties of all shapes or of some, and each person's pointer and selection.",
      inputSchema: z.object({ shapeIds: z.array(shapeId).max(1000).optional() }),
      annotations: { readOnlyHint: true },
    }, async ({ shapeIds }) => {
      const snapshot = canvas.inspect(shapeIds);
      return done(JSON.stringify(snapshot), snapshot);
    });

    server.registerTool("tldraw_apply_actions", {
      title: "Apply tldraw actions",
      description: "Create, update or delete shapes. Either all actions take effect or none.",
      inputSchema: z.object({
        actions,
        revision: revision.describe("The canvas revision you last saw. Refused if a shape you update or delete changed after it."),
      }),
      annotations: { destructiveHint: true },
    }, async (input, { http }) => act(() => {
      const { revision, upserts, removes } = canvas.apply(input.actions, actorOf(http?.authInfo), input.revision);
      return done(`Applied. The canvas is at revision ${revision}: ${upserts.length} records created or changed, ${removes.length} removed.`, {
        revision, upsertedIds: upserts.map(({ id }) => id), removedIds: removes,
      });
    }));

    server.registerTool("tldraw_clear_canvas", {
      title: "Clear the canvas",
      description: "Delete everything on the shared canvas.",
      inputSchema: z.object({ revision: revision.describe("The canvas revision you last saw. Refused if anything changed after it.") }),
      annotations: { destructiveHint: true },
    }, async ({ revision }, { http }) => act(() => {
      const { revision: now, removes } = canvas.clear(actorOf(http?.authInfo), revision);
      return done(`Cleared ${removes.length} records. The canvas is at revision ${now}.`, { revision: now, removedIds: removes });
    }));

    server.registerTool("tldraw_point_at", {
      title: "Point at the canvas",
      description: "Show the agent's pointer to the people on the canvas, without changing the drawing.",
      inputSchema: z.object({ cursor }),
      annotations: { destructiveHint: false, idempotentHint: true },
    }, async ({ cursor }) => {
      canvas.pointAt(cursor);
      return done(cursor ? `Pointing at (${cursor.x}, ${cursor.y}).` : "The pointer is hidden.");
    });

    registerAppResource(server, "Live tldraw canvas", RESOURCE_URI, {
      mimeType: RESOURCE_MIME_TYPE,
    }, async () => ({
      contents: [{
        uri: RESOURCE_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: hosted ? hostedCanvasApp(hosted) : await readFile(appPath, "utf8"),
        ...(hosted && { _meta: { ui: { csp: { frameDomains: [hosted] } } } }),
      }],
    }));
    return server;
  }

  return { canvas, registry, createServer, close: async () => video?.close() };
}
