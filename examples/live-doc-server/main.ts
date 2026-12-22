import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createDocServer, SERVER_NAME } from "./server.js";

const { registry, createServer } = createDocServer();
await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3110),
  registry,
  createMcpServer: createServer,
});
