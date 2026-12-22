import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createCanvasServer, SERVER_NAME } from "./server.js";

const { registry, createServer } = createCanvasServer();
await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3107),
  registry,
  createMcpServer: createServer,
});
