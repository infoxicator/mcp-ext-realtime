import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createStudio, SERVER_NAME } from "./server.js";

const studio = createStudio();
const server = await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3109),
  registry: studio.registry,
  createMcpServer: studio.createServer,
});
const clock = setInterval(() => studio.engine.advance(), 10).unref();
server.httpServer.once("close", () => clearInterval(clock));
