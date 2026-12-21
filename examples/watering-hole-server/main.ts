import { startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import { createServer, registry, stopOpeningChannels, warmFeeds } from "./server.js";

await startRealtimeMcpServer({
  name: "watering-hole-server",
  port: Number(process.env.PORT ?? 3106),
  registry,
  createMcpServer: createServer,
});

process.prependOnceListener("SIGINT", stopOpeningChannels);
process.prependOnceListener("SIGTERM", stopOpeningChannels);
warmFeeds();
