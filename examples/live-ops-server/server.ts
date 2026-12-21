import { readFile } from "node:fs/promises";
import { ChannelRegistry } from "@mcp-realtime/ext-channels/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getSystemInfo, OpsEngine } from "./src/ops-engine.js";
import {
  APP_URI,
  opsClientMessageSchema,
  opsServerMessageSchema,
  PROCESS_CHANNEL,
  TELEMETRY_CHANNEL,
} from "./src/ops-protocol.js";

export const SERVER_NAME = "live-ops-server";
export const engine = new OpsEngine();
export const registry = new ChannelRegistry();

registry.registerWebSocketChannel({
  id: TELEMETRY_CHANNEL,
  title: "Live Ops Telemetry",
  description: "20 Hz reactor telemetry, host CPU and memory, and full-duplex controls.",
  transports: ["websocket"],
  direction: "bidirectional",
  media: ["data"],
  appUri: APP_URI,
  clientMessageSchema: opsClientMessageSchema,
  serverMessageSchema: opsServerMessageSchema,
  modelHints: {
    summary: "Watch for temperature at or above 88°C or process fault output. Send ops:estop or process:interrupt with actor model.",
    triggerPatterns: ["fault", "OVERHEAT", "CRITICAL", "RUNAWAY"],
  },
}, engine.handlers);

registry.registerWebSocketChannel({
  id: PROCESS_CHANNEL,
  title: "Live Ops Processes",
  description: "Start an allowlisted job, stream stdout and stderr, write stdin, and send Ctrl-C.",
  transports: ["websocket"],
  direction: "bidirectional",
  media: ["data"],
  appUri: APP_URI,
  clientMessageSchema: opsClientMessageSchema,
  serverMessageSchema: opsServerMessageSchema,
}, engine.handlers);

export function createServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: "0.1.0" },
    { extensions: [registry.createServerExtension()] },
  );

  registerAppTool(server, "open_ops_console", {
    title: "Open Live Ops Console",
    description: "Show the host system summary and open the Live Ops dashboard.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: APP_URI } },
  }, async () => {
    const system = getSystemInfo();
    const channels = registry.listDescriptors().map(({ id }) => id);
    return {
      content: [{ type: "text", text: `${system.hostname} · ${system.platform} · ${system.cpuCores} logical CPUs · ${(system.totalMemoryBytes / 2 ** 30).toFixed(1)} GiB RAM. Channels: ${channels.join(", ")}.` }],
      structuredContent: { system, channels },
    };
  });

  server.registerTool("get_system_info", {
    title: "Get System Info",
    description: "Read the host name, platform, CPU model, logical core count, and installed memory.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => {
    const system = getSystemInfo();
    return {
      content: [{ type: "text", text: JSON.stringify(system) }],
      structuredContent: system,
    };
  });

  const htmlUrl = new URL(
    import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html",
    import.meta.url,
  );
  registerAppResource(server, "Live Ops Console", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlUrl, "utf8") }],
  }));

  return server;
}
