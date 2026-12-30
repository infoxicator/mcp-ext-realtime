import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { ALLOWED_ORIGINS, createEarsServer, name } from "./server.js";
import { Mac } from "./src/mac.js";

const wanted = process.env.COMPUTER_EARS_APPS === "1";
if (wanted && process.platform !== "darwin") console.error(`[${name}] Real apps can only be heard on a Mac, so there is only the demo player.`);
const realApps = wanted && process.platform === "darwin";
const { registry, createServer, close } = createEarsServer({ computer: realApps ? new Mac() : undefined });

await startRealtimeMcpServer({
  name,
  port: Number(process.env.PORT ?? 3114),
  // Never on the network: whoever reaches it can hear this computer. The MCP SDK also refuses websites.
  host: "127.0.0.1",
  allowedOrigins: ALLOWED_ORIGINS,
  registry,
  createMcpServer: createServer,
  onShutdown: close,
});
console.log(`[${name}] ${realApps ? "The apps on this Mac can be heard." : "Only the demo player can be heard. To hear real apps on a Mac: pnpm ears"}`);
