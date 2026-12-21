import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createServer, registry, stopOpening, warmFeeds } from "./server.js";

await startRealtimeMcpServer({
  name: "nasa-video-server",
  port: Number(process.env.PORT ?? 3104),
  registry,
  createMcpServer: createServer,
});

process.prependOnceListener("SIGINT", stopOpening);
process.prependOnceListener("SIGTERM", stopOpening);
warmFeeds();
