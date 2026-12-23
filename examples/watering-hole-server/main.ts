import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { configureApp, createServer, registry, warm } from "./server.js";

await startRealtimeMcpServer({
  name: "watering-hole-server",
  port: Number(process.env.PORT ?? 3106),
  registry,
  createMcpServer: createServer,
  configureApp,
});

warm();
