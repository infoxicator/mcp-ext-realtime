import { readFile } from "node:fs/promises";
import { ChannelRegistry } from "@mcp-realtime/ext-channels/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  actions, CHANNEL_ID, clientMessage, RESOURCE_URI, SAMPLE_PROMPT, serverMessage, shapeId,
} from "./src/canvas-protocol.js";
import { CanvasState } from "./src/canvas-state.js";

export const SERVER_NAME = "tldraw-mcp-server";
export const registry = new ChannelRegistry();
const canvas = new CanvasState();
const appPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

registry.registerWebSocketChannel({
  id: CHANNEL_ID,
  title: "Live tldraw canvas",
  description: "Shared tldraw document with live editor diffs and human/agent presence.",
  direction: "bidirectional",
  media: ["data"],
  appUri: RESOURCE_URI,
  clientMessageSchema: z.toJSONSchema(clientMessage),
  serverMessageSchema: z.toJSONSchema(serverMessage),
  modelHints: {
    summary: "Live shapes, human pointer coordinates, pointingAt hits, and selections stream over the WebSocket into the host "
      + "(read from Current host channel data or channel_inspect—do NOT call HTTP tldraw_get_shapes or tldraw_apply_actions while connected). "
      + "Use channel_send with tldraw:apply_ops (agent cursor follows edits automatically) or tldraw:cursor to point at a canvas position. "
      + "Read x/y relative to parentId and place new shapes away from existing shapes.",
    samplePrompt: SAMPLE_PROMPT,
  },
}, {
  onConnect: (ctx) => canvas.connect(ctx.sessionId, ctx.send),
  onMessage: (ctx, payload) => canvas.receive(ctx.sessionId, payload),
  onClose: (ctx) => canvas.disconnect(ctx.sessionId),
});

export function createServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: "0.1.0" },
    { extensions: [registry.createServerExtension()] },
  );
  registerAppTool(server, "connect_tldraw_canvas", {
    title: "Connect tldraw canvas",
    description: "Get the channels/open parameters for the shared canvas. Open the channel in the host to mount the live editor.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: RESOURCE_URI } },
  }, async () => ({
    content: [{ type: "text", text: "Open tldraw-live-canvas over WebSocket with channels/open." }],
    structuredContent: { channelId: CHANNEL_ID, transport: "websocket", appUri: RESOURCE_URI },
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
