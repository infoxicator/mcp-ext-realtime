import { readFile } from "node:fs/promises";
import { act, done, opened, type Actor } from "@mcp-realtime/demo-state";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { docId, editInput, RESOURCE_URI, SOURCE_ID, STATE_URI } from "./src/doc-protocol.js";
import { DocRoom } from "./src/doc-room.js";

export const SERVER_NAME = "live-doc-server";
const appPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);
const source = {
  id: SOURCE_ID,
  title: "Live document & code editor",
  description: "Shared documents, with what each person has selected, the text around it and who changed what.",
  stateResource: STATE_URI,
};

export function createDocServer() {
  const registry = new RealtimeRegistry();
  const room = new DocRoom(() => registry.stateChanged(SOURCE_ID));

  registry.registerSource({ ...source, profiles: ["websocket"], data: ["observations", "app"] }, {
    describeState: () => [{ type: "text", text: room.describe() }],
    onConnect: (connection) => room.connect(connection.connectionId, connection.caller, (event) => connection.sendApp(event)),
    onApp: ({ connectionId }, payload) => room.receive(connectionId, payload),
    onClose: ({ connectionId }) => room.disconnect(connectionId),
  });

  const actorOf = (authInfo: AuthInfo | undefined): Actor => ({ caller: registry.callerId(authInfo), via: "tool" });

  function createServer(): McpServer {
    const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" }, { extensions: [registry.createServerExtension()] });

    registerAppTool(server, "open_live_doc", {
      title: "Open live co-editor",
      description: "Open the shared documents and see which text each person has selected.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    }, async () => opened(source, room.describe()));

    server.registerTool("doc_get_state", {
      title: "Read live document and selection",
      description: "Read a full document with numbered lines, the cursors in it, selected text and the text around it. "
        + "Without docId it reads the document that a person used last. Pass connectionId to read one person's document and selection.",
      inputSchema: z.object({ docId: docId.optional(), connectionId: z.string().min(1).max(128).optional() }),
      annotations: { readOnlyHint: true },
    }, async ({ docId, connectionId }) => act(() => {
      const state = room.getState(docId, connectionId);
      return done(JSON.stringify(state), state);
    }));

    server.registerTool("doc_apply_edit", {
      title: "Edit the live document",
      description: "Change a document. Say what you expect to find there, and the edit is refused if someone changed it. "
        + "Offsets are zero-based UTF-16. People see an agent cursor at the edit.",
      inputSchema: editInput,
      annotations: { destructiveHint: true },
    }, async (edit, { http }) => act(() => {
      const applied = room.applyEdit(edit, actorOf(http?.authInfo));
      return done(`Applied. ${applied.docId} is at revision ${applied.revision}. The text there now:\n${applied.snippet}`, applied);
    }));

    server.registerTool("doc_create", {
      title: "Create a live document",
      description: "Add an empty document that everyone can edit.",
      inputSchema: z.object({ docId }),
      annotations: { destructiveHint: false },
    }, async ({ docId }, { http }) => act(() => {
      const created = room.create(docId, actorOf(http?.authInfo));
      return done(`Created ${docId}. It is empty and at revision 0.`, created);
    }));

    registerAppResource(server, "Live co-editor", RESOURCE_URI, { mimeType: RESOURCE_MIME_TYPE },
      async () => ({ contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appPath, "utf8") }] }));
    return server;
  }

  return { room, registry, createServer };
}
