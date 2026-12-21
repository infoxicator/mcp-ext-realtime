import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createServer, registry, stopOpening, warmFeeds } from "./server.js";

await startRealtimeMcpServer({
  name: "watering-hole-server",
  port: Number(process.env.PORT ?? 3106),
  registry,
  createMcpServer: createServer,
});

process.prependOnceListener("SIGINT", stopOpening);
process.prependOnceListener("SIGTERM", stopOpening);
warmFeeds();
