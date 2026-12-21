import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getSystemInfo, OpsEngine } from "./src/ops-engine.js";
import {
  APP_URI,
  opsClientMessageSchema,
  opsServerMessageSchema,
  PROCESS_SOURCE,
  PROCESS_SOURCE_ALIAS,
  TELEMETRY_SOURCE,
} from "./src/ops-protocol.js";
import {
  PTY_SOURCE, ptyCommandSchema, ptyInputFields, ptyMessageSchema, ptySignalSchema,
} from "./src/pty-protocol.js";
import { PtySessionManager } from "./src/pty-session.js";

export const SERVER_NAME = "live-ops-server";
export const engine = new OpsEngine();
export const registry = new RealtimeRegistry();
export const ptyRequest = new AsyncLocalStorage<boolean>();

function requireLocalPtyRequest(): void {
  if (!ptyRequest.getStore()) throw new Error("The interactive terminal is available to local MCP clients only.");
}

export const ptyManager = new PtySessionManager(requireLocalPtyRequest);

registry.registerWebSocketSource({
  id: PTY_SOURCE,
  title: "Live Interactive Terminal (PTY)",
  description: "Share a real terminal with a human or model. Start a shell or demo, stream keystrokes, resize, and signal foreground jobs.",
  transports: ["websocket"],
  direction: "bidirectional",
  media: ["data"],
  appUri: APP_URI,
  clientMessageSchema: z.toJSONSchema(ptyCommandSchema),
  serverMessageSchema: z.toJSONSchema(ptyMessageSchema),
  modelHints: {
    summary: "Send pty:input with raw keystrokes (include a carriage return for Enter). On a runaway-worker alert, send pty:signal with SIGINT. Ask before confirming deployment.",
    triggerPatterns: ["RUNAWAY FAULT", "[y/N]", "Error:"],
  },
}, ptyManager.handlers);

registry.registerWebSocketSource({
  id: TELEMETRY_SOURCE,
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

for (const id of [PROCESS_SOURCE, PROCESS_SOURCE_ALIAS]) registry.registerWebSocketSource({
  id,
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
    description: "Show the host system summary and discover the Live Ops sources, including the interactive terminal.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: APP_URI } },
  }, async () => {
    const system = getSystemInfo();
    const sources = registry.listDescriptors().map(({ id }) => id);
    return {
      content: [{ type: "text", text: `${system.hostname} · ${system.platform} · ${system.cpuCores} logical CPUs · ${(system.totalMemoryBytes / 2 ** 30).toFixed(1)} GiB RAM. Sources: ${sources.join(", ")}.` }],
      structuredContent: { system, sources, sourceId: PTY_SOURCE },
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

  const connectionId = z.string().regex(/^rt_[a-f0-9]{16}$/).optional().describe("Select a particular open ops-pty source session.");
  server.registerTool("pty_get_screen", {
    title: "Read Live Terminal",
    description: "Read what is on the terminal screen as plain text, with recent scrollback and process state. Uses the latest running terminal by default.",
    inputSchema: z.object({ connectionId }),
    annotations: { readOnlyHint: true },
  }, async ({ connectionId }) => ptyTool(() => ptyManager.select(connectionId).screen()));

  server.registerTool("pty_send_input", {
    title: "Type in Live Terminal",
    description: "Send raw keystrokes as the agent in an open PTY. Include a carriage return to press Enter.",
    inputSchema: z.object({ connectionId, ...ptyInputFields }),
  }, async ({ connectionId, ...input }) => ptyTool(() => {
    const session = ptyManager.select(connectionId, true);
    session.input({ ...input, actor: "agent" });
    return { sent: true, connectionId: session.id };
  }));

  server.registerTool("pty_send_signal", {
    title: "Send Live Terminal Signal",
    description: "Send SIGINT (Ctrl-C), SIGTERM, or terminal EOF to the foreground process of an open PTY.",
    inputSchema: z.object({ connectionId, signal: ptySignalSchema }),
  }, async ({ connectionId, signal }) => ptyTool(() => {
    const session = ptyManager.select(connectionId, true);
    session.signal({ signal, actor: "agent" });
    return { sent: true, connectionId: session.id };
  }));

  const htmlUrl = new URL(
    import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html",
    import.meta.url,
  );
  registerAppResource(server, "Live Ops Console", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlUrl, "utf8") }],
  }));

  return server;
}

async function ptyTool(result: () => Record<string, unknown> | Promise<Record<string, unknown>>) {
  try {
    requireLocalPtyRequest();
    const structuredContent = await result();
    return {
      content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
      structuredContent,
    };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
    };
  }
}
