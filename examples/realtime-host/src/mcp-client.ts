import {
  createChannelsClientExtension,
  listChannels,
  openWebRTCChannelSession,
  openWebSocketChannelSession,
  type HostChannelSession,
} from "@mcp-realtime/ext-channels/client";
import {
  CHANNEL_EXTENSION_ID,
  type ChannelDescriptor,
} from "@mcp-realtime/ext-channels/protocol";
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
  direction: "control-http" | "channel-ws" | "channel-webrtc" | "model";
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
  supportsChannels: boolean;
  tools: Tool[];
  resources: Resource[];
  channels: ChannelDescriptor[];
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
    extensions: [createChannelsClientExtension()],
  });

  try {
    const transport = new StreamableHTTPClientTransport(new URL(url));
    await client.connect(transport);

    const info = client.getServerVersion();
    const name = info?.name ?? url;
    const version = info?.version ?? "0.0.0";
    const protocolVersion = transport.protocolVersion ?? "2026-07-28";
    const serverCaps = client.getServerCapabilities() as Record<string, any> | undefined;
    const supportsChannels = Boolean(serverCaps?.extensions?.[CHANNEL_EXTENSION_ID]);

    onWireLog({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      serverName: name,
      method: protocolVersion >= "2026-07-28" ? "server/discover" : "initialize (legacy)",
      direction: "control-http",
      summary: `Connected stateless MCP ${protocolVersion} (${supportsChannels ? "io.modelcontextprotocol/channels advertised" : "no channels extension"})`,
      detail: { protocolVersion, capabilities: serverCaps },
    });

    const [toolsRes, resourcesRes] = await Promise.all([
      client.listTools().catch(() => ({ tools: [] as Tool[] })),
      client.listResources().catch(() => ({ resources: [] as Resource[] })),
    ]);

    let channels: ChannelDescriptor[] = [];
    if (supportsChannels) {
      channels = await listChannels(client);
      onWireLog({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        serverName: name,
        method: "channels/list",
        direction: "control-http",
        summary: `Discovered ${channels.length} realtime channel(s): ${channels.map((c) => `${c.id} [${c.transports.join("/")}]`).join(", ")}`,
        detail: channels,
      });
    }

    return {
      url,
      name,
      version,
      status: "online",
      client,
      supportsChannels,
      tools: toolsRes.tools,
      resources: resourcesRes.resources,
      channels,
    };
  } catch (err) {
    return {
      url,
      name: new URL(url).host,
      version: "-",
      status: "offline",
      error: err instanceof Error ? err.message : String(err),
      supportsChannels: false,
      tools: [],
      resources: [],
      channels: [],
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

export async function openHostChannel(
  server: ConnectedServer,
  descriptor: ChannelDescriptor,
  preferredTransport: "websocket" | "webrtc",
  params: Record<string, unknown> | undefined,
  onWireLog: (entry: WireLogEntry) => void,
): Promise<HostChannelSession> {
  if (!server.client) throw new Error("Server not connected");

  const transport = descriptor.transports.includes(preferredTransport)
    ? preferredTransport
    : descriptor.transports[0];

  onWireLog({
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    serverName: server.name,
    method: `channels/open (${descriptor.id})`,
    direction: "control-http",
    summary: `Negotiating host-owned ${transport.toUpperCase()} channel via stateless HTTP`,
    detail: { channelId: descriptor.id, transport, params },
  });

  const session =
    transport === "webrtc"
      ? await openWebRTCChannelSession(server.client, descriptor.id, {
          params,
          receiveVideo: descriptor.media.includes("video"),
          receiveAudio: descriptor.media.includes("audio"),
          iceServers: descriptor.iceServers,
        })
      : await openWebSocketChannelSession(server.client, descriptor.id, { params });

  onWireLog({
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    serverName: server.name,
    method: `${transport.toUpperCase()} connected`,
    direction: transport === "webrtc" ? "channel-webrtc" : "channel-ws",
    summary: `Host owns session ${session.sessionId} (iframe has zero credentials / connect-src 'none')`,
    detail: session.meta,
  });

  return session;
}
