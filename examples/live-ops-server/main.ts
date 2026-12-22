import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createOpsServer, SERVER_NAME } from "./server.js";

// If the launching process dies, writes to its closed pipes must not crash us before terminals are cleaned up.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});

const { registry, createServer, close } = createOpsServer();

await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3103),
  // The tools run programs on this computer. With a loopback address, the server accepts no connections from
  // others, and the SDK refuses requests that a web page sends with another Host or Origin.
  host: "localhost",
  registry,
  createMcpServer: createServer,
  onShutdown: close,
});
