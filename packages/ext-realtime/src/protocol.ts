import { z } from "zod";

/**
 * Official-style extension ID advertised under `capabilities.extensions`.
 */
export const REALTIME_EXTENSION_ID = "io.modelcontextprotocol/realtime" as const;

export const REALTIME_METHODS = {
  LIST: "realtime/list",
  OPEN: "realtime/open",
  CLOSE: "realtime/close",
} as const;

export const RealtimeProfileSchema = z.enum(["websocket", "webrtc"]);
export type RealtimeProfile = z.infer<typeof RealtimeProfileSchema>;

export const RealtimeDirectionSchema = z.enum([
  "bidirectional",
  "server-to-host",
  "host-to-server",
]);
export type RealtimeDirection = z.infer<typeof RealtimeDirectionSchema>;

export const RealtimeMediaKindSchema = z.enum(["video", "audio", "data"]);
export type RealtimeMediaKind = z.infer<typeof RealtimeMediaKindSchema>;

export const IceServerConfigSchema = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
});
export type IceServerConfig = z.infer<typeof IceServerConfigSchema>;

export const RealtimeSourceSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  transports: z.array(RealtimeProfileSchema).min(1),
  direction: RealtimeDirectionSchema.default("bidirectional"),
  media: z.array(RealtimeMediaKindSchema).default(["data"]),
  /** Optional MCP App UI resource URI (`ui://...`) associated with this source. */
  appUri: z.string().optional(),
  /** Optional default params for `realtime/open`. */
  defaultParams: z.record(z.string(), z.unknown()).optional(),
  /** Optional ICE/STUN/TURN servers advertised for remote WebRTC negotiation before `createOffer()`. */
  iceServers: z.array(IceServerConfigSchema).optional(),
  /** Optional JSON Schema describing messages the Host/client may send over this source. */
  clientMessageSchema: z.record(z.string(), z.unknown()).optional(),
  /** Optional JSON Schema describing messages the Server emits over this source. */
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
export type RealtimeSource = z.infer<typeof RealtimeSourceSchema>;

// ============================================================================
// Stateless MCP Control-Plane Request / Result Schemas
// ============================================================================

export const RealtimeListParamsSchema = z.object({}).optional();
export const RealtimeListResultSchema = z.object({
  sources: z.array(RealtimeSourceSchema),
});
export type RealtimeListResult = z.infer<typeof RealtimeListResultSchema>;

export const RealtimeOpenParamsSchema = z.object({
  sourceId: z.string(),
  transport: RealtimeProfileSchema,
  params: z.record(z.string(), z.unknown()).optional(),
  /** Required when `transport === "webrtc"`: full SDP offer (with gathered ICE candidates). */
  offerSdp: z.string().optional(),
  /** Optional WebRTC DataChannel label created by the Host. */
  dataChannelLabel: z.string().optional(),
});
export type RealtimeOpenParams = z.infer<typeof RealtimeOpenParamsSchema>;

export const WebSocketOpenResultSchema = z.object({
  connectionId: z.string(),
  sourceId: z.string(),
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
  connectionId: z.string(),
  sourceId: z.string(),
  transport: z.literal("webrtc"),
  answerSdp: z.string(),
  iceServers: z.array(IceServerConfigSchema).optional(),
  dataChannelLabel: z.string().optional(),
  expiresAt: z.string(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type WebRTCOpenResult = z.infer<typeof WebRTCOpenResultSchema>;

export const RealtimeOpenResultSchema = z.discriminatedUnion("transport", [
  WebSocketOpenResultSchema,
  WebRTCOpenResultSchema,
]);
export type RealtimeOpenResult = z.infer<typeof RealtimeOpenResultSchema>;

export const RealtimeCloseParamsSchema = z.object({
  connectionId: z.string(),
});
export type RealtimeCloseParams = z.infer<typeof RealtimeCloseParamsSchema>;

export const RealtimeCloseResultSchema = z.object({
  connectionId: z.string(),
  closed: z.boolean(),
});
export type RealtimeCloseResult = z.infer<typeof RealtimeCloseResultSchema>;

// ============================================================================
// Host <-> Sandboxed MCP App Iframe Bridge Messages (over postMessage)
// ============================================================================

export type RealtimeConnectionState = "idle" | "connecting" | "open" | "closed" | "error";

export interface RealtimeStats {
  messagesIn: number;
  messagesOut: number;
  videoFramesTransferred: number;
  lastMessageAt?: number;
  fps?: number;
}

export type HostToAppMessage =
  | {
      __mcpRealtime: true;
      type: "realtime/attached";
      connectionId: string;
      sourceId: string;
      transport: RealtimeProfile;
      meta?: Record<string, unknown>;
    }
  | {
      __mcpRealtime: true;
      type: "realtime/state";
      connectionId: string;
      state: RealtimeConnectionState;
      stats?: RealtimeStats;
      error?: string;
    }
  | {
      __mcpRealtime: true;
      type: "realtime/data";
      connectionId: string;
      payload: unknown;
      isBinary?: boolean;
      sender: "server" | "model" | "host";
      timestamp: number;
    }
  | {
      __mcpRealtime: true;
      type: "realtime/video-frame";
      connectionId: string;
      frame: ImageBitmap;
      width: number;
      height: number;
      seq: number;
      timestamp: number;
    };

export type AppToHostMessage =
  | {
      __mcpRealtime: true;
      type: "realtime/ready";
    }
  | {
      __mcpRealtime: true;
      type: "realtime/send";
      connectionId: string;
      payload: unknown;
    }
  | {
      __mcpRealtime: true;
      type: "realtime/csp-test-result";
      blocked: boolean;
      fetchBlocked: boolean;
      wsBlocked: boolean;
      detail: string;
      timestamp: number;
    };

export type RealtimeBridgeMessage = HostToAppMessage | AppToHostMessage;

export function isRealtimeBridgeMessage(data: unknown): data is RealtimeBridgeMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as Record<string, unknown>).__mcpRealtime === true &&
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
