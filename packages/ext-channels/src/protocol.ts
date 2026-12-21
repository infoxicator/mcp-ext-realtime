import { z } from "zod";

/**
 * Official-style extension ID advertised under `capabilities.extensions`.
 */
export const CHANNEL_EXTENSION_ID = "io.modelcontextprotocol/channels" as const;

export const CHANNEL_METHODS = {
  LIST: "channels/list",
  OPEN: "channels/open",
  CLOSE: "channels/close",
} as const;

export const ChannelTransportSchema = z.enum(["websocket", "webrtc"]);
export type ChannelTransport = z.infer<typeof ChannelTransportSchema>;

export const ChannelDirectionSchema = z.enum([
  "bidirectional",
  "server-to-host",
  "host-to-server",
]);
export type ChannelDirection = z.infer<typeof ChannelDirectionSchema>;

export const ChannelMediaKindSchema = z.enum(["video", "audio", "data"]);
export type ChannelMediaKind = z.infer<typeof ChannelMediaKindSchema>;

export const IceServerConfigSchema = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
});
export type IceServerConfig = z.infer<typeof IceServerConfigSchema>;

export const ChannelDescriptorSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  transports: z.array(ChannelTransportSchema).min(1),
  direction: ChannelDirectionSchema.default("bidirectional"),
  media: z.array(ChannelMediaKindSchema).default(["data"]),
  /** Optional MCP App UI resource URI (`ui://...`) associated with this channel. */
  appUri: z.string().optional(),
  /** Optional default params for `channels/open`. */
  defaultParams: z.record(z.string(), z.unknown()).optional(),
  /** Optional ICE/STUN/TURN servers advertised for remote WebRTC negotiation before `createOffer()`. */
  iceServers: z.array(IceServerConfigSchema).optional(),
  /** Optional JSON Schema describing messages the Host/client may send over this channel. */
  clientMessageSchema: z.record(z.string(), z.unknown()).optional(),
  /** Optional JSON Schema describing messages the Server emits over this channel. */
  serverMessageSchema: z.record(z.string(), z.unknown()).optional(),
  /** Hints for the Host's Model Bridge (sampling rate, triggers, summary). */
  modelHints: z
    .object({
      frameRateFps: z.number().positive().optional(),
      summary: z.string().optional(),
      triggerPatterns: z.array(z.string()).optional(),
      samplePrompt: z.string().optional(),
    })
    .optional(),
});
export type ChannelDescriptor = z.infer<typeof ChannelDescriptorSchema>;

// ============================================================================
// Stateless MCP Control-Plane Request / Result Schemas
// ============================================================================

export const ChannelsListParamsSchema = z.object({}).optional();
export const ChannelsListResultSchema = z.object({
  channels: z.array(ChannelDescriptorSchema),
});
export type ChannelsListResult = z.infer<typeof ChannelsListResultSchema>;

export const ChannelsOpenParamsSchema = z.object({
  channelId: z.string(),
  transport: ChannelTransportSchema,
  params: z.record(z.string(), z.unknown()).optional(),
  /** Required when `transport === "webrtc"`: full SDP offer (with gathered ICE candidates). */
  offerSdp: z.string().optional(),
  /** Optional WebRTC DataChannel label created by the Host. */
  dataChannelLabel: z.string().optional(),
});
export type ChannelsOpenParams = z.infer<typeof ChannelsOpenParamsSchema>;

export const WebSocketOpenResultSchema = z.object({
  sessionId: z.string(),
  channelId: z.string(),
  transport: z.literal("websocket"),
  url: z.string(),
  /** Short-lived single-use ticket owned ONLY by the Host (never exposed to iframes). */
  ticket: z.string(),
  expiresAt: z.string(),
  protocol: z.string().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type WebSocketOpenResult = z.infer<typeof WebSocketOpenResultSchema>;

export const WebRTCOpenResultSchema = z.object({
  sessionId: z.string(),
  channelId: z.string(),
  transport: z.literal("webrtc"),
  answerSdp: z.string(),
  iceServers: z.array(IceServerConfigSchema).optional(),
  dataChannelLabel: z.string().optional(),
  expiresAt: z.string(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type WebRTCOpenResult = z.infer<typeof WebRTCOpenResultSchema>;

export const ChannelsOpenResultSchema = z.discriminatedUnion("transport", [
  WebSocketOpenResultSchema,
  WebRTCOpenResultSchema,
]);
export type ChannelsOpenResult = z.infer<typeof ChannelsOpenResultSchema>;

export const ChannelsCloseParamsSchema = z.object({
  sessionId: z.string(),
});
export type ChannelsCloseParams = z.infer<typeof ChannelsCloseParamsSchema>;

export const ChannelsCloseResultSchema = z.object({
  sessionId: z.string(),
  closed: z.boolean(),
});
export type ChannelsCloseResult = z.infer<typeof ChannelsCloseResultSchema>;

// ============================================================================
// Host <-> Sandboxed MCP App Iframe Bridge Messages (over postMessage)
// ============================================================================

export type ChannelConnectionState = "idle" | "connecting" | "open" | "closed" | "error";

export interface ChannelStats {
  messagesIn: number;
  messagesOut: number;
  videoFramesTransferred: number;
  lastMessageAt?: number;
  fps?: number;
}

export type HostToAppChannelMessage =
  | {
      __mcpChannel: true;
      type: "channel/attached";
      sessionId: string;
      channelId: string;
      transport: ChannelTransport;
      meta?: Record<string, unknown>;
    }
  | {
      __mcpChannel: true;
      type: "channel/state";
      sessionId: string;
      state: ChannelConnectionState;
      stats?: ChannelStats;
      error?: string;
    }
  | {
      __mcpChannel: true;
      type: "channel/data";
      sessionId: string;
      payload: unknown;
      isBinary?: boolean;
      sender: "server" | "model" | "host";
      timestamp: number;
    }
  | {
      __mcpChannel: true;
      type: "channel/video-frame";
      sessionId: string;
      frame: ImageBitmap;
      width: number;
      height: number;
      seq: number;
      timestamp: number;
    };

export type AppToHostChannelMessage =
  | {
      __mcpChannel: true;
      type: "channel/ready";
    }
  | {
      __mcpChannel: true;
      type: "channel/send";
      sessionId: string;
      payload: unknown;
    }
  | {
      __mcpChannel: true;
      type: "channel/csp-test-result";
      blocked: boolean;
      fetchBlocked: boolean;
      wsBlocked: boolean;
      detail: string;
      timestamp: number;
    };

export type ChannelBridgeMessage = HostToAppChannelMessage | AppToHostChannelMessage;

export function isChannelBridgeMessage(data: unknown): data is ChannelBridgeMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as Record<string, unknown>).__mcpChannel === true &&
    typeof (data as Record<string, unknown>).type === "string"
  );
}

/**
 * Default port registry for the PoC demo servers so the Host and CLI discover them consistently.
 */
export const DEFAULT_DEMO_SERVERS = [
  {
    id: "security-cam-server",
    title: "Security Cam Feed (WebRTC + Astra)",
    port: 3101,
    url: "http://localhost:3101/mcp",
  },
  {
    id: "collab-canvas-server",
    title: "Live Collab Whiteboard (WebSocket)",
    port: 3102,
    url: "http://localhost:3102/mcp",
  },
  {
    id: "live-ops-server",
    title: "Live Ops & Telemetry (WebSocket)",
    port: 3103,
    url: "http://localhost:3103/mcp",
  },
  {
    id: "nasa-video-server",
    title: "NASA Video & ISS Telemetry (WebRTC)",
    port: 3104,
    url: "http://localhost:3104/mcp",
  },
  {
    id: "tokyo-traffic-server",
    title: "Tokyo Traffic Cam (WebRTC)",
    port: 3105,
    url: "http://localhost:3105/mcp",
  },
  {
    id: "watering-hole-server",
    title: "African Watering Hole (WebRTC)",
    port: 3106,
    url: "http://localhost:3106/mcp",
  },
  {
    id: "tldraw-mcp-server",
    title: "Live tldraw Canvas (WebSocket)",
    port: 3107,
    url: "http://localhost:3107/mcp",
  },
  {
    id: "browser-kvm-server",
    title: "Live Remote Browser (WebRTC)",
    port: 3108,
    url: "http://localhost:3108/mcp",
  },
  {
    id: "disco-synth-server",
    title: "Disco Synth & Voice Jam Studio (WebSocket)",
    port: 3109,
    url: "http://localhost:3109/mcp",
  },
  {
    id: "live-doc-server",
    title: "Live Document & Code Editor (WebSocket)",
    port: 3110,
    url: "http://localhost:3110/mcp",
  },
] as const;
