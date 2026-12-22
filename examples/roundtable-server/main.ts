import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createRoundtableServer, SERVER_NAME } from "./server.js";

const port = Number(process.env.PORT ?? 3112);
const { registry, createServer, close } = createRoundtableServer({
  url: () => `http://localhost:${port}/mcp`,
  ...(process.env.WAKE_MS && { wakeMs: Number(process.env.WAKE_MS) }),
});

await startRealtimeMcpServer({
  name: SERVER_NAME,
  port,
  // A tool starts programs on this computer, so the server accepts no connections from others.
  host: "localhost",
  registry,
  createMcpServer: createServer,
  onShutdown: close,
});
