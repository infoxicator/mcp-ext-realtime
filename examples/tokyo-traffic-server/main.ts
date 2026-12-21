import { startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import { createServer, registry, stopOpeningChannels, warmFeeds } from "./server.js";

await startRealtimeMcpServer({
  name: "tokyo-traffic-server",
  port: Number(process.env.PORT ?? 3105),
  registry,
  createMcpServer: createServer,
});

process.prependOnceListener("SIGINT", stopOpeningChannels);
process.prependOnceListener("SIGTERM", stopOpeningChannels);
warmFeeds();
