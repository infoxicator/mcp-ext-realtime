import { startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import { createServer, engine, registry, SERVER_NAME } from "./server.js";

let shuttingDown = false;

const running = await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3103),
  host: "localhost",
  registry,
  createMcpServer: createServer,
  configureApp(app) {
    app.use("/mcp", (_request, response, next) => {
      if (shuttingDown) {
        response.set("Connection", "close").sendStatus(503);
        return;
      }
      next();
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
