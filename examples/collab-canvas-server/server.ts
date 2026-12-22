import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { act, done, opened, type Actor } from "@mcp-realtime/demo-state";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { edgeLabelSchema, idSchema, labelSchema, nodeKinds, RESOURCE_URI, SOURCE_ID, STATE_URI } from "./src/board-protocol.js";
import { BoardState } from "./src/board-state.js";

export const SERVER_NAME = "collab-canvas-server";
const htmlPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);
const source = {
  id: SOURCE_ID,
  title: "Collaborative whiteboard",
  description: "A shared architecture diagram of typed nodes and connections, with who changed what.",
  stateResource: STATE_URI,
};

export function createBoardServer() {
  const registry = new RealtimeRegistry();
  const board = new BoardState(() => registry.stateChanged(SOURCE_ID));

  registry.registerSource({ ...source, profiles: ["websocket"], data: ["observations", "app"] }, {
    describeState: () => [{ type: "text", text: board.describe() }],
    onConnect: (connection) => board.connect(connection.connectionId, connection.caller, (event) => connection.sendApp(event)),
    onApp: ({ connectionId }, payload) => board.receive(connectionId, payload),
    onClose: ({ connectionId }) => board.disconnect(connectionId),
  });

  const actorOf = (authInfo: AuthInfo | undefined): Actor => ({ caller: registry.callerId(authInfo), via: "tool" });
  const revision = z.number().int().nonnegative().describe("The board revision you last saw. The edit is refused if the node changed after it.");
  const nodeId = idSchema.describe("The node's ID, as listed on the board");

  function createServer(): McpServer {
    const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" }, { extensions: [registry.createServerExtension()] });

    registerAppTool(server, "open_collab_board", {
      title: "Open collaborative board",
      description: "Open the shared architecture whiteboard and read what is on it.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    }, async () => opened(source, board.describe(), board.summary()));

    server.registerTool("get_board", {
      title: "Read the board",
      description: "Read the nodes, connections, selections and recent changes.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    }, async () => done(board.describe(), board.summary()));

    server.registerTool("add_node", {
      title: "Add a node",
      description: "Add a service, database, cache, queue or note. Without a position it goes in an open space.",
      inputSchema: z.object({
        kind: z.enum(nodeKinds), label: labelSchema,
        x: z.number().optional(), y: z.number().optional(),
      }),
      annotations: { destructiveHint: false },
    }, async (input, { http }) => act(() => {
      const node = board.addNode(actorOf(http?.authInfo), { ...input, id: `${input.kind}-${crypto.randomBytes(3).toString("hex")}` });
      return done(`Added ${node.id} at (${node.x}, ${node.y}). The board is at revision ${board.revision}.`, { node, revision: board.revision });
    }));

    server.registerTool("update_node", {
      title: "Move or rename a node",
      description: "Change a node's label, or its position, or both.",
      inputSchema: z.object({
        id: nodeId, revision, label: labelSchema.optional(),
        position: z.object({ x: z.number(), y: z.number() }).optional(),
      }),
      annotations: { destructiveHint: false },
    }, async ({ id, revision, label, position }, { http }) => act(() => {
      if (label === undefined && !position) throw new Error("Give a label or a position.");
      const node = board.updateNode(actorOf(http?.authInfo), id, { label, position }, { seen: revision });
      return done(`${id} is now "${node.label}" at (${node.x}, ${node.y}). The board is at revision ${board.revision}.`, {
        node, revision: board.revision,
      });
    }));

    server.registerTool("delete_node", {
      title: "Delete a node",
      description: "Delete a node and its connections.",
      inputSchema: z.object({ id: nodeId, revision }),
      annotations: { destructiveHint: true },
    }, async ({ id, revision }, { http }) => act(() => {
      const node = board.deleteNode(actorOf(http?.authInfo), id, revision);
      return done(`Deleted "${node.label}" and its connections. The board is at revision ${board.revision}.`, { deleted: id, revision: board.revision });
    }));

    server.registerTool("connect_nodes", {
      title: "Connect two nodes",
      description: "Draw an arrow from one node to another.",
      inputSchema: z.object({ from: nodeId, to: nodeId, label: edgeLabelSchema.optional() }),
      annotations: { destructiveHint: false },
    }, async ({ from, to, label }, { http }) => act(() => {
      const edge = board.connectNodes(actorOf(http?.authInfo), { id: `edge-${crypto.randomBytes(3).toString("hex")}`, from, to, label });
      return done(`Connected ${from} to ${to}. The board is at revision ${board.revision}.`, { edge, revision: board.revision });
    }));

    server.registerTool("reset_board", {
      title: "Reset collaborative board",
      description: "Replace the shared board with Client -> API Gateway -> App Service. Everyone's work on it is lost.",
      inputSchema: z.object({
        revision: z.number().int().nonnegative().describe("The board revision you last saw. Refused if anything changed after it."),
      }),
      annotations: { destructiveHint: true },
    }, async ({ revision }, { http }) => act(() => {
      board.reset(actorOf(http?.authInfo), revision);
      return done(board.describe(), board.summary());
    }));

    registerAppResource(server, "Collaborative whiteboard", RESOURCE_URI, {
      mimeType: RESOURCE_MIME_TYPE,
    }, async () => ({
      contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlPath, "utf8") }],
    }));

    return server;
  }

  return { board, registry, createServer };
}
