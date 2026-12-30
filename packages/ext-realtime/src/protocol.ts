import { z } from "zod";

/** Proposed extension ID, advertised under `capabilities.extensions` and used as the handoff key in `_meta`. */
export const REALTIME_EXTENSION_ID = "io.modelcontextprotocol/realtime" as const;

export const REALTIME_METHODS = {
  LIST: "realtime/list",
  OPEN: "realtime/open",
  CLOSE: "realtime/close",
} as const;

/** Label of the WebRTC data channel, which the host creates. */
export const DATA_CHANNEL_LABEL = "mcp-realtime";
/** WebSocket subprotocol the server selects. The host also offers `ticket.<ticket>`. */
export const WEBSOCKET_PROTOCOL = "mcp.realtime.v1";
export const TICKET_PROTOCOL_PREFIX = "ticket.";

// ============================================================================
// Sources and the handoff from a tool
// ============================================================================

export const RealtimeProfileSchema = z.enum(["webrtc", "websocket"]);
export type RealtimeProfile = z.infer<typeof RealtimeProfileSchema>;

export const IceServerSchema = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
});
export type IceServer = z.infer<typeof IceServerSchema>;

export const RealtimeMediaSchema = z.object({
  kind: z.enum(["audio", "video"]),
  direction: z.enum(["server-to-host", "host-to-server"]),
});
export type RealtimeMedia = z.infer<typeof RealtimeMediaSchema>;

export const RealtimeSourceSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  profiles: z.array(RealtimeProfileSchema).min(1),
  media: z.array(RealtimeMediaSchema).optional(),
  data: z.array(z.enum(["observations", "app"])).optional(),
  /**
   * Experiment: ways a host can take part that both sides know, such as "terminal". Each defines its own messages.
   * A host that knows none can still use the rest of the source.
   */
  interactions: z.array(z.string()).optional(),
  /** URI of a resource with the current state, for the model. Hosts can subscribe to it with `followState`. */
  stateResource: z.url().optional(),
  /** Needed before the host creates its offer. */
  iceServers: z.array(IceServerSchema).optional(),
}).refine((source) => !source.media?.length || source.profiles.includes("webrtc"), {
  message: "A source with media must offer the webrtc profile.",
});
export type RealtimeSource = z.infer<typeof RealtimeSourceSchema>;

const paramsSchema = z.record(z.string(), z.unknown()).optional();

export const RealtimeReferenceSchema = z.object({ sourceId: z.string(), params: paramsSchema });
export type RealtimeReference = z.infer<typeof RealtimeReferenceSchema>;

/** Server: refer to a source from a tool result. The rest of the result must be useful without it. */
export function withRealtimeReference<T extends { _meta?: Record<string, unknown> }>(
  result: T,
  reference: RealtimeReference,
): T & { _meta: Record<string, unknown> } {
  return { ...result, _meta: { ...result._meta, [REALTIME_EXTENSION_ID]: reference } };
}

/** Host: read the source a tool result refers to, if any. */
export function getRealtimeReference(result: { _meta?: Record<string, unknown> }): RealtimeReference | undefined {
  return RealtimeReferenceSchema.safeParse(result._meta?.[REALTIME_EXTENSION_ID]).data;
}

// ============================================================================
// Methods
// ============================================================================

export const RealtimeListParamsSchema = z.object({}).optional();
export const RealtimeListResultSchema = z.object({ sources: z.array(RealtimeSourceSchema) });

export const RealtimeOpenParamsSchema = z.discriminatedUnion("profile", [
  z.object({ sourceId: z.string(), profile: z.literal("webrtc"), offer: z.string(), params: paramsSchema }),
  z.object({ sourceId: z.string(), profile: z.literal("websocket"), params: paramsSchema }),
]);
export type RealtimeOpenParams = z.infer<typeof RealtimeOpenParamsSchema>;

export const RealtimeOpenResultSchema = z.discriminatedUnion("profile", [
  z.object({
    connectionId: z.string(), profile: z.literal("webrtc"), answer: z.string(), authorizedUntil: z.string().optional(),
  }),
  z.object({
    connectionId: z.string(), profile: z.literal("websocket"), url: z.string(),
    /** Belongs to the host. Never give it to a view or a model. */
    ticket: z.string(),
    ticketExpiresAt: z.string(), authorizedUntil: z.string().optional(),
  }),
]);
export type RealtimeOpenResult = z.infer<typeof RealtimeOpenResultSchema>;

export const RealtimeCloseParamsSchema = z.object({ connectionId: z.string() });
export const RealtimeCloseResultSchema = z.object({});

// ============================================================================
// Text frames on the connection. Binary frames are always application data.
// ============================================================================

export const ObservationContentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }),
]);
export type ObservationContent = z.infer<typeof ObservationContentSchema>;

export const ObservationSchema = z.object({
  kind: z.literal("observation"),
  seq: z.number().int(),
  content: z.array(ObservationContentSchema),
});
/** The complete current state, for the model. Replaces the previous one. Untrusted content from the server. */
export type Observation = z.infer<typeof ObservationSchema>;

export const EndReasonSchema = z.enum(["token_expiry", "insufficient_authorization", "revoked", "source_ended"]);
export type EndReason = z.infer<typeof EndReasonSchema>;

export const AppMessageSchema = z.object({ kind: z.literal("app"), payload: z.unknown() });

export const ServerMessageSchema = z.discriminatedUnion("kind", [
  ObservationSchema,
  AppMessageSchema,
  z.object({ kind: z.literal("ended"), reason: EndReasonSchema }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// ============================================================================
// Host <-> sandboxed MCP App view, over postMessage
// ============================================================================

export type RealtimeConnectionState = "open" | "closed";

export type HostToViewMessage = { __mcpRealtime: true; connectionId: string } & (
  | { type: "realtime/attached"; sourceId: string; profile: RealtimeProfile }
  | { type: "realtime/state"; state: RealtimeConnectionState; ended?: EndReason }
  | { type: "realtime/app"; payload: unknown }
  | { type: "realtime/binary"; data: Uint8Array }
  | { type: "realtime/video-frame"; frame: ImageBitmap; width: number; height: number; seq: number; timestamp: number }
);

export type ViewToHostMessage = { __mcpRealtime: true } & (
  | { type: "realtime/ready" }
  | { type: "realtime/app"; connectionId: string; payload: unknown }
  | { type: "realtime/binary"; connectionId: string; data: Uint8Array }
  | {
      type: "realtime/csp-test-result";
      blocked: boolean;
      fetchBlocked: boolean;
      wsBlocked: boolean;
      detail: string;
      timestamp: number;
    }
);

export function isRealtimeBridgeMessage(data: unknown): data is HostToViewMessage | ViewToHostMessage {
  return typeof data === "object" && data !== null &&
    (data as Record<string, unknown>).__mcpRealtime === true &&
    typeof (data as Record<string, unknown>).type === "string";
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
    title: "Live tldraw Canvas (WebSocket or WebRTC)",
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
  {
    id: "live-audio-server",
    title: "Live Audio, Both Directions (WebRTC)",
    port: 3111,
    url: "http://localhost:3111/mcp",
  },
  {
    id: "roundtable-server",
    title: "Agent Roundtable (WebRTC + WebSocket)",
    port: 3112,
    url: "http://localhost:3112/mcp",
  },
  {
    id: "car-telemetry-server",
    title: "Live Car Diagnosis (WebSocket)",
    port: 3113,
    url: "http://localhost:3113/mcp",
  },
  {
    id: "computer-ears-server",
    title: "Computer Ears (WebRTC)",
    port: 3114,
    url: "http://localhost:3114/mcp",
  },
] as const;
