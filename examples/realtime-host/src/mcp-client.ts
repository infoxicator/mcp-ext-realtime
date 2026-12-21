import {
  createRealtimeClientExtension,
  listSources,
  openWebRTCConnection,
  openWebSocketConnection,
  type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import {
  REALTIME_EXTENSION_ID,
  type RealtimeSource,
} from "@mcp-realtime/ext-realtime/protocol";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type Resource,
  type Tool,
} from "@modelcontextprotocol/client";
import { getToolUiResourceUri, type McpUiResourceCsp, type McpUiResourcePermissions } from "@modelcontextprotocol/ext-apps/app-bridge";

export interface WireLogEntry {
  id: string;
  timestamp: number;
  serverName: string;
  method: string;
  direction: "control-http" | "realtime-ws" | "realtime-webrtc" | "model";
  summary: string;
  detail?: unknown;
}

export interface ConnectedServer {
  url: string;
  name: string;
  version: string;
  status: "online" | "offline";
  error?: string;
  client?: Client;
  supportsRealtime: boolean;
  tools: Tool[];
  resources: Resource[];
  sources: RealtimeSource[];
}

export interface UiResourcePayload {
  uri: string;
  html: string;
  csp?: McpUiResourceCsp;
  permissions?: McpUiResourcePermissions;
}

const HOST_IMPLEMENTATION = {
  name: "MCP Realtime Host Playground",
  version: "0.1.0",
};

export async function probeAndConnectServer(
  url: string,
  onWireLog: (entry: WireLogEntry) => void,
): Promise<ConnectedServer> {
  const client = new Client(HOST_IMPLEMENTATION, {
    versionNegotiation: { mode: "auto" },
    extensions: [createRealtimeClientExtension()],
  });

  try {
    const transport = new StreamableHTTPClientTransport(new URL(url));
    await client.connect(transport);

    const info = client.getServerVersion();
    const name = info?.name ?? url;
    const version = info?.version ?? "0.0.0";
    const protocolVersion = transport.protocolVersion ?? "2026-07-28";
    const serverCaps = client.getServerCapabilities() as Record<string, any> | undefined;
    const supportsRealtime = Boolean(serverCaps?.extensions?.[REALTIME_EXTENSION_ID]);

    onWireLog({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      serverName: name,
      method: protocolVersion >= "2026-07-28" ? "server/discover" : "initialize (legacy)",
      direction: "control-http",
      summary: `Connected stateless MCP ${protocolVersion} (${supportsRealtime ? "io.modelcontextprotocol/realtime advertised" : "no sources extension"})`,
      detail: { protocolVersion, capabilities: serverCaps },
    });

    const [toolsRes, resourcesRes] = await Promise.all([
      client.listTools().catch(() => ({ tools: [] as Tool[] })),
      client.listResources().catch(() => ({ resources: [] as Resource[] })),
    ]);

    let sources: RealtimeSource[] = [];
    if (supportsRealtime) {
      sources = await listSources(client);
      onWireLog({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        serverName: name,
        method: "realtime/list",
        direction: "control-http",
        summary: `Discovered ${sources.length} realtime source(s): ${sources.map((c) => `${c.id} [${c.transports.join("/")}]`).join(", ")}`,
        detail: sources,
      });
    }

    return {
      url,
      name,
      version,
      status: "online",
      client,
      supportsRealtime,
      tools: toolsRes.tools,
      resources: resourcesRes.resources,
      sources,
    };
  } catch (err) {
    return {
      url,
      name: new URL(url).host,
      version: "-",
      status: "offline",
      error: err instanceof Error ? err.message : String(err),
      supportsRealtime: false,
      tools: [],
      resources: [],
      sources: [],
    };
  }
}

export async function readAppUiResource(
  server: ConnectedServer,
  uri: string,
): Promise<UiResourcePayload> {
  if (!server.client) throw new Error("Server not connected");
  const result = await server.client.readResource({ uri });
  const first = result.contents[0];
  if (!first) throw new Error(`Empty UI resource: ${uri}`);

  let html = "";
  if ("text" in first && typeof first.text === "string") {
    html = first.text;
  } else if ("blob" in first && typeof first.blob === "string") {
    html = atob(first.blob);
  }

  const uiMeta = (first._meta as Record<string, any> | undefined)?.ui;
  return {
    uri,
    html,
    csp: uiMeta?.csp as McpUiResourceCsp | undefined,
    permissions: uiMeta?.permissions as McpUiResourcePermissions | undefined,
  };
}

export function findUiUriForTool(tool: Tool): string | undefined {
  return getToolUiResourceUri(tool);
}

export async function invokeServerTool(
  server: ConnectedServer,
  toolName: string,
  args: Record<string, unknown>,
  onWireLog: (entry: WireLogEntry) => void,
): Promise<CallToolResult> {
  if (!server.client) throw new Error("Server not connected");
  onWireLog({
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    serverName: server.name,
    method: `tools/call (${toolName})`,
    direction: "control-http",
    summary: `Invoking tool ${toolName}`,
    detail: args,
  });
  return (await server.client.callTool({ name: toolName, arguments: args })) as CallToolResult;
}

export async function openHostSource(
  server: ConnectedServer,
  descriptor: RealtimeSource,
  preferredTransport: "websocket" | "webrtc",
  params: Record<string, unknown> | undefined,
  onWireLog: (entry: WireLogEntry) => void,
): Promise<RealtimeConnection> {
  if (!server.client) throw new Error("Server not connected");

  const transport = descriptor.transports.includes(preferredTransport)
    ? preferredTransport
    : descriptor.transports[0];

  onWireLog({
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    serverName: server.name,
    method: `realtime/open (${descriptor.id})`,
    direction: "control-http",
    summary: `Negotiating host-owned ${transport.toUpperCase()} source via stateless HTTP`,
    detail: { sourceId: descriptor.id, transport, params },
  });

  const session =
    transport === "webrtc"
      ? await openWebRTCConnection(server.client, descriptor.id, {
          params,
          receiveVideo: descriptor.media.includes("video"),
          receiveAudio: descriptor.media.includes("audio"),
          iceServers: descriptor.iceServers,
        })
      : await openWebSocketConnection(server.client, descriptor.id, { params });

  onWireLog({
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    serverName: server.name,
    method: `${transport.toUpperCase()} connected`,
    direction: transport === "webrtc" ? "realtime-webrtc" : "realtime-ws",
    summary: `Host owns session ${session.connectionId} (iframe has zero credentials / connect-src 'none')`,
    detail: session.meta,
  });

  return session;
}
