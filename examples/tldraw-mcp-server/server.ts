import { readFile } from "node:fs/promises";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  actions, SOURCE_ID, RESOURCE_URI, shapeId,
} from "./src/canvas-protocol.js";
import { CanvasState } from "./src/canvas-state.js";

export const SERVER_NAME = "tldraw-mcp-server";
export const registry = new RealtimeRegistry();
const canvas = new CanvasState();
const appPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

registry.registerSource({
  id: SOURCE_ID,
  title: "Live tldraw canvas",
  description: "Shared tldraw document with live editor diffs and human/agent presence.",
  profiles: ["websocket"],
  data: ["app"], // TODO(realtime-data): publish observations too.
}, {
  onConnect: (connection) => canvas.connect(connection.connectionId, (event) => connection.sendApp(event)),
  onApp: ({ connectionId }, payload) => canvas.receive(connectionId, payload),
  onClose: ({ connectionId }) => canvas.disconnect(connectionId),
});

export function createServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: "0.1.0" },
    { extensions: [registry.createServerExtension()] },
  );
  registerAppTool(server, "connect_tldraw_canvas", {
    title: "Connect tldraw canvas",
    description: "Get the realtime/open parameters for the shared canvas. Open the source in the host to mount the live editor.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: RESOURCE_URI } },
  }, async () => ({
    content: [{ type: "text", text: "Open tldraw-live-canvas over WebSocket with realtime/open." }],
    structuredContent: { sourceId: SOURCE_ID, profile: "websocket", appUri: RESOURCE_URI },
  }));
  server.registerTool("tldraw_get_shapes", {
    title: "Inspect tldraw shapes and live cursors",
    description: "Read the current canvas shapes (simple shape IDs, flat geometry, plain text) plus live human/agent cursor coordinates and selections.",
    inputSchema: z.object({ shapeIds: z.array(shapeId).max(1000).optional() }),
    annotations: { readOnlyHint: true },
  }, async ({ shapeIds }) => {
    const snapshot = canvas.inspect(shapeIds);
    return {
      content: [{ type: "text", text: JSON.stringify(snapshot) }],
      structuredContent: snapshot,
    };
  });
  server.registerTool("tldraw_apply_actions", {
    title: "Apply tldraw actions",
    description: "Atomically create, update or delete shapes using the same operations as the live tldraw:apply_ops message.",
    inputSchema: z.object({ actions }),
    annotations: { destructiveHint: true },
  }, async (input) => {
    try {
      const { revision, upserts, removes } = canvas.apply(input.actions);
      return {
        content: [{ type: "text", text: `Canvas revision ${revision}. Applied ${upserts.length} upserts and ${removes.length} removals.` }],
        structuredContent: { revision, upsertedIds: upserts.map(({ id }) => id), removedIds: removes },
      };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
    }
  });
  registerAppResource(server, "Live tldraw canvas", RESOURCE_URI, {
    mimeType: RESOURCE_MIME_TYPE,
  }, async () => ({
    contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appPath, "utf8") }],
  }));
  return server;
}
