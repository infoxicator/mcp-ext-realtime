import { startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import { createServer, name, port, registry, stopOpeningChannels } from "./server.js";
import { playgroundHtml } from "./src/playground.js";
import { PLAYGROUND_PATH } from "./src/protocol.js";

await startRealtimeMcpServer({
  name,
  port,
  host: process.env.BROWSER_KVM_HOST || "127.0.0.1",
  registry,
  createMcpServer: createServer,
  configureApp(app) {
    app.get(PLAYGROUND_PATH, (_req, res) => {
      res.set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'");
      res.type("html").send(playgroundHtml);
    });
  },
});
process.prependOnceListener("SIGINT", stopOpeningChannels);
process.prependOnceListener("SIGTERM", stopOpeningChannels);
