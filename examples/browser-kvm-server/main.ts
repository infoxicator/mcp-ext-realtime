import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createBrowserServer, name } from "./server.js";
import { PLAYGROUND_PATH } from "./src/protocol.js";
import { addTestSite } from "./src/test-site.js";

const port = Number(process.env.PORT ?? 3108);
const { registry, createServer, close } = createBrowserServer({
  startUrl: () => `http://127.0.0.1:${port}${PLAYGROUND_PATH}`,
  idleMs: Number(process.env.BROWSER_KVM_IDLE_MS ?? 5 * 60_000),
});

await startRealtimeMcpServer({
  name,
  port,
  host: process.env.BROWSER_KVM_HOST || "127.0.0.1",
  registry,
  createMcpServer: createServer,
  configureApp: addTestSite,
  onShutdown: close,
});
