import http from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport, type ClientExtension } from "@modelcontextprotocol/client";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer, type ServerExtension } from "@modelcontextprotocol/server";
import { WebSocketServer, type WebSocket } from "ws";

export interface BaselineServer {
  port: number;
  /** Tells every `subscriptions/listen` stream that opted in that a resource changed. */
  resourceUpdated: (uri: string) => void;
  close: () => Promise<void>;
}

/** An MCP server with existing features only. `appSocket` is an App's own private connection. */
export async function startBaselineServer(options: {
  name: string;
  register: (server: McpServer) => void;
  extensions?: ServerExtension[];
  appSocket?: (socket: WebSocket) => void;
  /** Where to listen. Default: loopback, on a free port. */
  host?: string;
  port?: number;
  /** Answers plain HTTP requests that are not MCP. Returns false to leave one to MCP. */
  other?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean;
}): Promise<BaselineServer> {
  const handler = createMcpHandler(() => {
    const server = new McpServer(
      { name: options.name, version: "0.1.0" },
      { capabilities: { tools: {}, resources: { subscribe: true } }, extensions: options.extensions },
    );
    options.register(server);
    return server;
  }, { onerror: (error) => console.error(`[${options.name}]`, error.message) });
  const node = toNodeHandler(handler, { onerror: () => {} });
  const server = http.createServer((req, res) => { if (!options.other?.(req, res)) void node(req, res); });
  const wss = new WebSocketServer({ server, path: "/app" });
  wss.on("connection", (socket) => options.appSocket?.(socket));
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    resourceUpdated: (uri) => handler.notify.resourceUpdated(uri),
    close: async () => {
      await handler.close().catch(() => {});
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function connect(url: string, extensions: ClientExtension[] = []): Promise<Client> {
  const client = new Client(
    { name: "evidence-host", version: "0.1.0" },
    { versionNegotiation: { mode: "auto" }, extensions },
  );
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

export type ToolContent = Array<{ type: string; text?: string; data?: string; mimeType?: string }>;

export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) {
  const result = await client.callTool({ name, arguments: args }, { signal });
  if (result.isError) throw new Error(`${name} failed: ${JSON.stringify(result.content)}`);
  return result as unknown as { content: ToolContent; structuredContent?: Record<string, unknown> };
}
