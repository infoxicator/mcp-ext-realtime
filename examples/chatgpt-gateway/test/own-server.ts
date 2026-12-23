/** For the extension's `e2e.mjs`: an App's own server, with a source that opens one room at a time and can end it. */
import { RealtimeRegistry, startRealtimeMcpServer, type RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const registry = new RealtimeRegistry();
const rooms: unknown[] = [];
let current: RealtimeServerConnection | undefined;

registry.registerSource({
  id: "race", title: "Race", profiles: ["websocket"], data: ["observations"], stateResource: "race://state",
}, {
  onConnect: (connection) => {
    current = connection;
    rooms.push(connection.params.room);
  },
  describeState: () => [{ type: "text", text: "Tyres: soft, 41% worn" }],
});

await startRealtimeMcpServer({
  name: "own-server", port: Number(process.env.PORT), registry,
  createMcpServer: () => {
    const server = new McpServer({ name: "own-server", version: "1" }, { extensions: [registry.createServerExtension()] });
    server.registerTool("rooms", {}, async () => ({ content: [{ type: "text", text: rooms.join(" ") }] }));
    server.registerTool("say", { inputSchema: z.object({ text: z.string() }) }, async ({ text }) => {
      current?.sendApp({ type: "voice:say", text });
      return { content: [] };
    });
    server.registerTool("end", {}, async () => {
      await current?.end("source_ended");
      return { content: [] };
    });
    return server;
  },
});
