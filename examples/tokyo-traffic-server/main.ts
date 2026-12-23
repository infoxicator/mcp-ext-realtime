import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { configureApp, createServer, registry, warm } from "./server.js";

await startRealtimeMcpServer({
  name: "tokyo-traffic-server",
  port: Number(process.env.PORT ?? 3105),
  registry,
  createMcpServer: createServer,
  configureApp,
});

warm();
