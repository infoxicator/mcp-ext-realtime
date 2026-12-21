import { startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import { createServer, registry } from "./server.js";

await startRealtimeMcpServer({
  name: "security-cam-server",
  port: Number(process.env.PORT ?? 3101),
  registry,
  createMcpServer: createServer,
});
