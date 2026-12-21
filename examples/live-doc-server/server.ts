import { readFile } from "node:fs/promises";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  SOURCE_ID, RESOURCE_URI, SAMPLE_PROMPT, docClientMessage, docId, docServerMessage, editInput,
} from "./src/doc-protocol.js";
import { DocRoom } from "./src/doc-room.js";

export const SERVER_NAME = "live-doc-server";
export const registry = new RealtimeRegistry();
const room = new DocRoom();
const appPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

registry.registerWebSocketSource({
  id: SOURCE_ID,
  title: "Live document & code editor",
  description: "Edit shared Yjs documents with live selections and model cursors.",
  direction: "bidirectional",
  transports: ["websocket"],
  media: ["data"],
  appUri: RESOURCE_URI,
  clientMessageSchema: z.toJSONSchema(docClientMessage),
  serverMessageSchema: z.toJSONSchema(docServerMessage),
  modelHints: {
    summary: "Use doc_get_state to read the document and exact live human selection. "
      + "Use doc:replace_selection with selectionConnectionId and expectedText, or use doc:replace_match with unique exact text. "
      + "Offsets are zero-based UTF-16. Line and column numbers are one-based. Edits automatically move the Agent cursor.",
    samplePrompt: SAMPLE_PROMPT,
  },
}, {
  onConnect: (ctx) => room.connect(ctx.connectionId, ctx.send),
  onMessage: (ctx, payload) => room.receive(ctx.connectionId, payload),
  onClose: (ctx) => room.disconnect(ctx.connectionId),
});

function result(data: Record<string, unknown>, text = JSON.stringify(data)) {
  return { content: [{ type: "text" as const, text }], structuredContent: data };
}

function failure(error: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
}

export function createServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: "0.1.0" },
    { extensions: [registry.createServerExtension()] },
  );
  registerAppTool(server, "open_live_doc", {
    title: "Open live co-editor",
    description: "Get the realtime source and editor resource for the shared Yjs documents.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: RESOURCE_URI } },
  }, async () => result(
    { sourceId: SOURCE_ID, transport: "websocket", appUri: RESOURCE_URI },
    "Open live-crdt-doc over WebSocket with realtime/open.",
  ));

  server.registerTool("doc_get_state", {
    title: "Read live document and selection",
    description: "Read the full document with numbered lines, live cursors, selected text, and surrounding context. "
      + "Pass connectionId to read a specific editor tab's active document and selection.",
    inputSchema: z.object({ docId: docId.optional(), connectionId: z.string().min(1).max(128).optional() }),
    annotations: { readOnlyHint: true },
  }, async ({ docId, connectionId }) => {
    try {
      const state = room.getState(docId, connectionId);
      return result(state);
    } catch (error) {
      return failure(error);
    }
  });

  server.registerTool("doc_apply_edit", {
    title: "Edit the live document",
    description: "Apply replace_selection, replace_match, insert, or replace_range. "
      + "Use expectedText to guard selections and ranges. Offsets are zero-based UTF-16. "
      + "Every edit moves the Agent cursor and broadcasts the change.",
    inputSchema: editInput,
    annotations: { destructiveHint: true },
  }, async (edit) => {
    try {
      return result(room.applyEdit(edit));
    } catch (error) {
      return failure(error);
    }
  });

  registerAppResource(server, "Live co-editor", RESOURCE_URI, { mimeType: RESOURCE_MIME_TYPE },
    async () => ({ contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appPath, "utf8") }] }));
  return server;
}
