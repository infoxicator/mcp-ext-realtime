import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { configureApp, createServer, registry, warm } from "./server.js";

await startRealtimeMcpServer({
  name: "nasa-video-server",
  port: Number(process.env.PORT ?? 3104),
  registry,
  createMcpServer: createServer,
  configureApp,
});

warm();
