import { startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import { createServer, registry, SERVER_NAME } from "./server.js";

await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3110),
  registry,
  createMcpServer: createServer,
});
