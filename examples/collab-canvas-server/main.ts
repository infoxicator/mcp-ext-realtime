import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createBoardServer, SERVER_NAME } from "./server.js";

const { registry, createServer } = createBoardServer();
await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3102),
  registry,
  createMcpServer: createServer,
});
