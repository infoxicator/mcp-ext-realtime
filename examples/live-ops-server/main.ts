import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createServer, engine, ptyManager, ptyRequest, registry, SERVER_NAME } from "./server.js";

// If the launching process dies, writes to its closed pipes must not crash us before terminals are cleaned up.
for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});

let shuttingDown = false;

const running = await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3103),
  host: "localhost",
  registry,
  createMcpServer: createServer,
  onShutdown: () => ptyManager.close(),
  configureApp(app) {
    app.use("/mcp", (request, response, next) => {
      if (shuttingDown) {
        response.set("Connection", "close").sendStatus(503);
        return;
      }
      const origin = request.get("origin");
      const host = request.get("host") ?? "";
      const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
      const originAllowed = origin === undefined
        || /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(origin);
      ptyRequest.run(loopback.test(host) && originAllowed, next);
    });
  },
});

function closeMcpRequests(): void {
  shuttingDown = true;
  // Open MCP event streams would otherwise keep the HTTP server alive.
  running.httpServer.closeAllConnections();
}

process.once("SIGINT", closeMcpRequests);
process.once("SIGTERM", closeMcpRequests);
running.httpServer.once("close", () => engine.close());
