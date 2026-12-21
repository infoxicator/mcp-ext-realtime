import { readFile } from "node:fs/promises";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { z } from "zod";
import {
  SOURCE_ID,
  RESOURCE_URI,
  SAMPLE_PROMPT,
  collabClientMessageSchema,
  collabServerMessageSchema,
} from "./src/board-protocol.js";
import { BoardState } from "./src/board-state.js";

export const SERVER_NAME = "collab-canvas-server";
export const registry = new RealtimeRegistry();
const board = new BoardState();
const htmlPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

registry.registerWebSocketSource({
  id: SOURCE_ID,
  title: "Collaborative whiteboard",
  description: "Authoritative shared architecture room accepting live human and agent ops over WebSocket.",
  direction: "bidirectional",
  transports: ["websocket"],
  media: ["data"],
  appUri: RESOURCE_URI,
  clientMessageSchema: collabClientMessageSchema,
  serverMessageSchema: collabServerMessageSchema,
  modelHints: {
    summary: "Observe live shape/cursor deltas from the human and emit cursor:move, shape:upsert, shape:move, edge:upsert with actor='agent'.",
    samplePrompt: SAMPLE_PROMPT,
  },
}, {
  onConnect: (ctx) => board.connect(ctx.connectionId, ctx.send),
  onMessage: (ctx, payload) => board.receive(ctx.connectionId, payload),
  onClose: (ctx) => board.disconnect(ctx.connectionId),
});

function boardResult(action: string) {
  const summary = board.summary();
  return {
    content: [{ type: "text" as const, text: `${action} ${summary.nodes} nodes, ${summary.edges} connections.` }],
    structuredContent: { ...summary, sourceId: SOURCE_ID },
  };
}

export function createServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: "0.1.0" },
    { extensions: [registry.createServerExtension()] },
  );

  registerAppTool(server, "open_collab_board", {
    title: "Open collaborative board",
    description: "Open the shared architecture whiteboard and read its current summary.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: RESOURCE_URI } },
  }, async () => boardResult("Collaborative board ready."));

  server.registerTool("reset_board", {
    title: "Reset collaborative board",
    description: "Replace the shared board with Client → API Gateway → App Service.",
    inputSchema: z.object({}),
    annotations: { destructiveHint: true, idempotentHint: true },
  }, async () => {
    board.reset();
    return boardResult("Restored Client → API Gateway → App Service.");
  });

  registerAppResource(server, "Collaborative whiteboard", RESOURCE_URI, {
    mimeType: RESOURCE_MIME_TYPE,
  }, async () => ({
    contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlPath, "utf8") }],
  }));

  return server;
}
