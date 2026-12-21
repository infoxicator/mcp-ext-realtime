import crypto from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler, ProtocolError, ProtocolErrorCode, type McpServer, type ServerExtension,
} from "@modelcontextprotocol/server";
import cors from "cors";
import type { Express, Request, Response } from "express";
import { WebSocketServer, type WebSocket } from "ws";
import {
  REALTIME_EXTENSION_ID,
  REALTIME_METHODS,
  RealtimeCloseParamsSchema,
  RealtimeCloseResultSchema,
  RealtimeListParamsSchema,
  RealtimeListResultSchema,
  RealtimeOpenParamsSchema,
  RealtimeOpenResultSchema,
  IceServerConfigSchema,
  type RealtimeSource,
  type RealtimeOpenResult,
  type IceServerConfig,
  type WebRTCOpenResult,
  type WebSocketOpenResult,
} from "./protocol.js";

// ============================================================================
// Remote WebRTC ICE / STUN / TURN Configuration Helpers
// ============================================================================

export interface ServerWebRtcConfig {
  /** ICE servers passed to server-side `werift` `RTCPeerConnection`. */
  iceServers: Array<{ urls: string; username?: string; credential?: string }>;
  /** ICE servers advertised to browser/CLI clients in `realtime/list` and `realtime/open`. */
  clientIceServers?: IceServerConfig[];
  /** Optional ICE transport policy (`"all"` or `"relay"`). */
  iceTransportPolicy?: "all" | "relay";
  /** Optional UDP port range `[min, max]` for containerized/firewalled deployments. */
  icePortRange?: [number, number];
  /** Optional static public IP(s) for 1:1 NAT environments (e.g. Fly.io / VPS). */
  iceAdditionalHostAddresses?: string[];
  /** Force TURN over TCP (for platforms that block raw UDP). */
  forceTurnTCP?: boolean;
}

function parseIceServersEnv(raw?: string): IceServerConfig[] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = IceServerConfigSchema.array().parse(JSON.parse(trimmed));
    return parsed.length > 0 ? parsed : undefined;
  } catch (err) {
    console.warn("[ext-realtime] Ignoring invalid WEBRTC_ICE_SERVERS JSON:", (err as Error).message);
    return undefined;
  }
}

function parsePortRangeEnv(raw?: string): [number, number] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const match = trimmed.match(/^(\d+)\s*[-:]\s*(\d+)$/);
  if (!match) return undefined;
  const min = Number(match[1]);
  const max = Number(match[2]);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1024 || max > 65535 || min >= max) {
    return undefined;
  }
  return [min, max];
}

function toWeriftIceServers(servers: IceServerConfig[]): Array<{ urls: string; username?: string; credential?: string }> {
  const flat: Array<{ urls: string; username?: string; credential?: string }> = [];
  for (const entry of servers) {
    const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    for (const rawUrl of urls) {
      // werift parses `stun:host:port` and `turn:host:port` (not `turns:` or `?transport=...`).
      if (rawUrl.startsWith("turns:")) continue;
      const cleanUrl = rawUrl.split("?")[0];
      if (!cleanUrl.startsWith("stun:") && !cleanUrl.startsWith("turn:")) continue;
      flat.push({
        urls: cleanUrl,
        ...(entry.username ? { username: entry.username } : {}),
        ...(entry.credential ? { credential: entry.credential } : {}),
      });
    }
  }
  return flat;
}

let cachedCloudflareTurn: { iceServers: IceServerConfig[]; expiresAt: number } | undefined;
let pendingCloudflareTurn: Promise<IceServerConfig[] | undefined> | undefined;

async function fetchCloudflareTurnIceServers(): Promise<IceServerConfig[] | undefined> {
  const keyId = process.env.CF_TURN_KEY_ID?.trim();
  const apiToken = process.env.CF_TURN_API_TOKEN?.trim();
  if (!keyId || !apiToken) return undefined;

  if (cachedCloudflareTurn && Date.now() < cachedCloudflareTurn.expiresAt) {
    return cachedCloudflareTurn.iceServers;
  }
  if (pendingCloudflareTurn) return pendingCloudflareTurn;

  pendingCloudflareTurn = (async () => {
    try {
      const ttl = 86_400; // 24 hours
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl }),
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!res.ok) {
        throw new Error(`Cloudflare TURN API returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as { iceServers?: unknown };
      const rawList = Array.isArray(data.iceServers) ? data.iceServers : data.iceServers ? [data.iceServers] : [];
      const parsed = IceServerConfigSchema.array().parse(rawList);
      if (parsed.length > 0) {
        cachedCloudflareTurn = {
          iceServers: parsed,
          expiresAt: Date.now() + 12 * 3600_000, // Refresh well before 24h TTL
        };
        return parsed;
      }
      return undefined;
    } catch (err) {
      console.error("[ext-realtime] Cloudflare TURN credential generation failed:", (err as Error).message);
      return cachedCloudflareTurn?.iceServers;
    } finally {
      pendingCloudflareTurn = undefined;
    }
  })();

  return pendingCloudflareTurn;
}

/**
 * Resolves server-side and client-side WebRTC ICE/STUN/TURN settings from environment variables.
 * - Localhost default: empty `iceServers` for zero-latency offline development.
 * - Remote deployment (`PUBLIC_URL`, `FLY_APP_NAME`, `CF_TURN_KEY_ID`, `WEBRTC_PUBLIC_IP`,
 *   `WEBRTC_ICE_SERVERS`, or `WEBRTC_USE_STUN=1`): enables STUN/TURN, optional UDP port range,
 *   and public IP advertisement.
 */
export function getServerWebRtcConfig(dynamicIceServers?: IceServerConfig[]): ServerWebRtcConfig {
  const configured = dynamicIceServers ?? parseIceServersEnv(process.env.WEBRTC_ICE_SERVERS);
  const clientConfigured = parseIceServersEnv(process.env.WEBRTC_CLIENT_ICE_SERVERS);
  const isRemote = Boolean(
    configured ||
    process.env.PUBLIC_URL?.trim() ||
    process.env.FLY_APP_NAME?.trim() ||
    process.env.CF_TURN_KEY_ID?.trim() ||
    process.env.WEBRTC_PUBLIC_IP?.trim() ||
    process.env.WEBRTC_USE_STUN === "1" ||
    process.env.WEBRTC_USE_STUN === "true",
  );
  const effectiveServers: IceServerConfig[] =
    configured ?? (isRemote ? [{ urls: "stun:stun.cloudflare.com:3478" }, { urls: "stun:stun.l.google.com:19302" }] : []);
  const publicIps = process.env.WEBRTC_PUBLIC_IP
    ?.split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);
  const policyEnv = process.env.WEBRTC_ICE_TRANSPORT_POLICY?.trim();
  const iceTransportPolicy = policyEnv === "relay" ? "relay" : policyEnv === "all" ? "all" : undefined;

  return {
    iceServers: toWeriftIceServers(effectiveServers),
    clientIceServers: clientConfigured ?? (effectiveServers.length > 0 ? effectiveServers : undefined),
    iceTransportPolicy,
    icePortRange: parsePortRangeEnv(process.env.WEBRTC_ICE_PORT_RANGE),
    iceAdditionalHostAddresses: publicIps && publicIps.length > 0 ? publicIps : undefined,
    forceTurnTCP: process.env.WEBRTC_FORCE_TURN_TCP === "1" || process.env.WEBRTC_FORCE_TURN_TCP === "true",
  };
}

/**
 * Async version of `getServerWebRtcConfig()` that also mints short-lived Cloudflare Realtime TURN
 * credentials automatically when `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN` are configured.
 */
export async function resolveServerWebRtcConfig(): Promise<ServerWebRtcConfig> {
  const cfTurn = await fetchCloudflareTurnIceServers();
  return getServerWebRtcConfig(cfTurn);
}

/**
 * Strips private `typ host` ICE candidates when TURN relay is active and public (`srflx`/`relay`)
 * candidates are present. Prevents `werift`'s `TurnProtocol` from getting poisoned by `403 Forbidden`
 * errors when Cloudflare/coturn TURN servers reject `CreatePermission`/`ChannelBind` for RFC1918
 * or container-private IPs (e.g. `10.0.0.1`, `192.168.x.x`, `fd00::`, `.local`).
 */
export function sanitizeSdpForRemoteTurn(sdp: string, hasTurn: boolean): string {
  if (!hasTurn) return sdp;
  const lines = sdp.split(/\r?\n/);
  const hasPublicCandidate = lines.some(
    (line) => /^a=candidate:/.test(line) && /\styp (?:srflx|relay|prflx)\b/.test(line),
  );
  if (!hasPublicCandidate) return sdp;
  return lines.filter((line) => !/^a=candidate:.*\styp host\b/.test(line)).join("\r\n");
}

/**
 * Waits briefly for `werift` ICE gathering to finish when remote STUN/TURN servers are configured,
 * ensuring the returned SDP answer includes `srflx` / `relay` candidates for NAT traversal.
 */
export async function waitForWeriftIceGathering(
  peer: {
    iceGatheringState?: string;
    iceGatheringStateChange?: { subscribe: (cb: (state: string) => void) => { unSubscribe: () => void } };
  },
  timeoutMs = 1500,
): Promise<void> {
  if (peer.iceGatheringState === "complete" || !peer.iceGatheringStateChange) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    let sub: { unSubscribe: () => void } | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sub?.unSubscribe(); } catch {}
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    sub = peer.iceGatheringStateChange!.subscribe((state) => {
      if (state === "complete") finish();
    });
    if (peer.iceGatheringState === "complete") finish();
  });
}

// ============================================================================
// WebSocket Source Handler Types
// ============================================================================

export interface WebSocketSourceContext {
  connectionId: string;
  sourceId: string;
  params: Record<string, unknown>;
  socket: WebSocket;
  /**
   * Sends a message over the host-owned WebSocket.
   * `Uint8Array` / `ArrayBuffer` / `Buffer` payloads are sent as raw binary frames;
   * all other values are JSON-serialized as text frames.
   */
  send: (payload: unknown) => void;
  /** Closes the WebSocket session cleanly. */
  close: (code?: number, reason?: string) => void;
}

export interface WebSocketSourceHandlers {
  /** Optional hook during `realtime/open` to validate params or attach initial metadata. */
  onOpen?: (args: {
    connectionId: string;
    sourceId: string;
    params: Record<string, unknown>;
  }) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
  /** Called once the Host upgrades the WebSocket with a valid single-use ticket. */
  onConnect: (ctx: WebSocketSourceContext) => void | Promise<void>;
  /** Called for each message (parsed JSON or raw binary `Uint8Array`) received from the Host. */
  onMessage?: (
    ctx: WebSocketSourceContext,
    payload: unknown,
    meta: { isBinary: boolean },
  ) => void | Promise<void>;
  /** Called when the WebSocket disconnects or `realtime/close` is invoked. */
  onClose?: (ctx: WebSocketSourceContext) => void | Promise<void>;
}

// ============================================================================
// WebRTC Source Handler Types
// ============================================================================

export interface WebRTCOpenContext {
  connectionId: string;
  sourceId: string;
  offerSdp: string;
  dataChannelLabel?: string;
  params: Record<string, unknown>;
}

export interface WebRTCOpenResponse {
  answerSdp: string;
  iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  dataChannelLabel?: string;
  meta?: Record<string, unknown>;
  onClose?: () => void | Promise<void>;
}

export interface WebRTCSourceHandlers {
  onOpen: (ctx: WebRTCOpenContext) => Promise<WebRTCOpenResponse>;
}

// ============================================================================
// Ticket Store & Registry
// ============================================================================

interface PendingTicket {
  ticket: string;
  connectionId: string;
  sourceId: string;
  params: Record<string, unknown>;
  expiresAt: number;
}

interface ActiveSession {
  connectionId: string;
  sourceId: string;
  transport: "websocket" | "webrtc";
  createdAt: number;
  close: () => Promise<void> | void;
}

export interface RealtimeRegistryOptions {
  /** Public WebSocket base URL advertised in `realtime/open` (e.g. `ws://localhost:3102/realtime/ws`). */
  wsPublicUrl?: string;
  /** Single-use ticket TTL in milliseconds (default: 30 seconds). */
  ticketTtlMs?: number;
}

export class RealtimeRegistry {
  private readonly descriptors = new Map<string, RealtimeSource>();
  private readonly wsHandlers = new Map<string, WebSocketSourceHandlers>();
  private readonly webrtcHandlers = new Map<string, WebRTCSourceHandlers>();
  private readonly pendingTickets = new Map<string, PendingTicket>();
  private readonly activeSessions = new Map<string, ActiveSession>();
  private wsPublicUrl: string;
  private readonly ticketTtlMs: number;

  constructor(options: RealtimeRegistryOptions = {}) {
    this.wsPublicUrl = options.wsPublicUrl ?? "ws://localhost:3001/realtime/ws";
    this.ticketTtlMs = options.ticketTtlMs ?? 30_000;
  }

  setWsPublicUrl(url: string): void {
    this.wsPublicUrl = url;
  }

  registerWebSocketSource(
    descriptor: Omit<RealtimeSource, "transports"> & { transports?: Array<"websocket" | "webrtc"> },
    handlers: WebSocketSourceHandlers,
  ): void {
    const existing = this.descriptors.get(descriptor.id);
    const transports = new Set<"websocket" | "webrtc">(existing?.transports ?? []);
    transports.add("websocket");
    for (const t of descriptor.transports ?? []) transports.add(t);

    this.descriptors.set(descriptor.id, {
      ...existing,
      ...descriptor,
      transports: Array.from(transports),
      direction: descriptor.direction ?? existing?.direction ?? "bidirectional",
      media: descriptor.media ?? existing?.media ?? ["data"],
    });
    this.wsHandlers.set(descriptor.id, handlers);
  }

  registerWebRTCSource(
    descriptor: Omit<RealtimeSource, "transports"> & { transports?: Array<"websocket" | "webrtc"> },
    handlers: WebRTCSourceHandlers,
  ): void {
    const existing = this.descriptors.get(descriptor.id);
    const transports = new Set<"websocket" | "webrtc">(existing?.transports ?? []);
    transports.add("webrtc");
    for (const t of descriptor.transports ?? []) transports.add(t);

    this.descriptors.set(descriptor.id, {
      ...existing,
      ...descriptor,
      transports: Array.from(transports),
      direction: descriptor.direction ?? existing?.direction ?? "bidirectional",
      media: descriptor.media ?? existing?.media ?? ["video", "data"],
    });
    this.webrtcHandlers.set(descriptor.id, handlers);
  }

  listDescriptors(): RealtimeSource[] {
    const { clientIceServers } = getServerWebRtcConfig();
    return Array.from(this.descriptors.values()).map((descriptor) => {
      if (descriptor.transports.includes("webrtc") && !descriptor.iceServers && clientIceServers?.length) {
        return { ...descriptor, iceServers: clientIceServers };
      }
      return descriptor;
    });
  }

  async listDescriptorsAsync(): Promise<RealtimeSource[]> {
    const { clientIceServers } = await resolveServerWebRtcConfig();
    return Array.from(this.descriptors.values()).map((descriptor) => {
      if (descriptor.transports.includes("webrtc") && !descriptor.iceServers && clientIceServers?.length) {
        return { ...descriptor, iceServers: clientIceServers };
      }
      return descriptor;
    });
  }

  async openSource(args: {
    sourceId: string;
    transport: "websocket" | "webrtc";
    params?: Record<string, unknown>;
    offerSdp?: string;
    dataChannelLabel?: string;
  }): Promise<RealtimeOpenResult> {
    const descriptor = this.descriptors.get(args.sourceId);
    if (!descriptor) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown sourceId: ${args.sourceId}`);
    }
    if (!descriptor.transports.includes(args.transport)) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Source "${args.sourceId}" does not support transport "${args.transport}" (supported: ${descriptor.transports.join(", ")})`,
      );
    }

    const connectionId = `rt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const params = { ...(descriptor.defaultParams ?? {}), ...(args.params ?? {}) };

    if (args.transport === "websocket") {
      const handler = this.wsHandlers.get(args.sourceId);
      if (!handler) {
        throw new Error(`No WebSocket handler registered for "${args.sourceId}"`);
      }

      const meta = (await handler.onOpen?.({ connectionId, sourceId: args.sourceId, params })) ?? undefined;
      const ticket = crypto.randomBytes(24).toString("base64url");
      const expiresAtMs = Date.now() + this.ticketTtlMs;

      this.pendingTickets.set(ticket, {
        ticket,
        connectionId,
        sourceId: args.sourceId,
        params,
        expiresAt: expiresAtMs,
      });

      // Clean up expired tickets lazily
      const now = Date.now();
      for (const [k, v] of this.pendingTickets.entries()) {
        if (v.expiresAt < now) this.pendingTickets.delete(k);
      }

      const result: WebSocketOpenResult = {
        connectionId,
        sourceId: args.sourceId,
        transport: "websocket",
        url: this.wsPublicUrl,
        ticket,
        expiresAt: new Date(expiresAtMs).toISOString(),
        meta,
      };
      return result;
    }

    // WebRTC negotiation (single HTTP round-trip SDP offer/answer)
    const webrtcHandler = this.webrtcHandlers.get(args.sourceId);
    if (!webrtcHandler) {
      throw new Error(`No WebRTC handler registered for "${args.sourceId}"`);
    }
    if (!args.offerSdp) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `WebRTC realtime/open requires "offerSdp"`);
    }

    const response = await webrtcHandler.onOpen({
      connectionId,
      sourceId: args.sourceId,
      offerSdp: args.offerSdp,
      dataChannelLabel: args.dataChannelLabel,
      params,
    });

    this.activeSessions.set(connectionId, {
      connectionId,
      sourceId: args.sourceId,
      transport: "webrtc",
      createdAt: Date.now(),
      close: async () => {
        await response.onClose?.();
      },
    });

    const result: WebRTCOpenResult = {
      connectionId,
      sourceId: args.sourceId,
      transport: "webrtc",
      answerSdp: response.answerSdp,
      iceServers: response.iceServers,
      dataChannelLabel: response.dataChannelLabel ?? args.dataChannelLabel ?? "mcp-control",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      meta: response.meta,
    };
    return result;
  }

  async closeConnection(connectionId: string): Promise<boolean> {
    // Also revoke any unredeemed ticket for this connectionId
    for (const [ticket, pending] of this.pendingTickets.entries()) {
      if (pending.connectionId === connectionId) {
        this.pendingTickets.delete(ticket);
      }
    }

    const active = this.activeSessions.get(connectionId);
    if (!active) return false;
    this.activeSessions.delete(connectionId);
    await active.close();
    return true;
  }

  async closeAllSessions(): Promise<void> {
    const ids = Array.from(this.activeSessions.keys());
    await Promise.allSettled(ids.map((id) => this.closeConnection(id)));
  }

  /**
   * Consumes a single-use WebSocket ticket during HTTP Upgrade.
   */
  consumeWebSocketTicket(ticket: string | null, expectedSessionId?: string | null): PendingTicket | null {
    if (!ticket) return null;
    const entry = this.pendingTickets.get(ticket);
    if (!entry) return null;
    // Always single-use
    this.pendingTickets.delete(ticket);
    if (entry.expiresAt < Date.now()) return null;
    if (expectedSessionId && entry.connectionId !== expectedSessionId) return null;
    return entry;
  }

  /**
   * Binds an upgraded WebSocket to its registered source handler.
   */
  attachWebSocket(socket: WebSocket, pending: PendingTicket): void {
    const handler = this.wsHandlers.get(pending.sourceId);
    if (!handler) {
      socket.close(1011, "Unknown source handler");
      return;
    }

    const ctx: WebSocketSourceContext = {
      connectionId: pending.connectionId,
      sourceId: pending.sourceId,
      params: pending.params,
      socket,
      send: (payload: unknown) => {
        if (socket.readyState !== socket.OPEN) return;
        if (payload instanceof Uint8Array || Buffer.isBuffer(payload)) {
          socket.send(payload, { binary: true });
        } else if (payload instanceof ArrayBuffer) {
          socket.send(new Uint8Array(payload), { binary: true });
        } else {
          socket.send(JSON.stringify(payload));
        }
      },
      close: (code = 1000, reason = "Source closed") => {
        if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) {
          socket.close(code, reason);
        }
      },
    };

    let closed = false;
    const cleanup = async () => {
      if (closed) return;
      closed = true;
      this.activeSessions.delete(pending.connectionId);
      await handler.onClose?.(ctx);
    };

    this.activeSessions.set(pending.connectionId, {
      connectionId: pending.connectionId,
      sourceId: pending.sourceId,
      transport: "websocket",
      createdAt: Date.now(),
      close: async () => {
        ctx.close(1000, "Closed via realtime/close");
        await cleanup();
      },
    });

    socket.on("message", async (raw, isBinary) => {
      try {
        if (isBinary) {
          let bytes: Uint8Array;
          if (raw instanceof Uint8Array) {
            bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
          } else if (raw instanceof ArrayBuffer) {
            bytes = new Uint8Array(raw);
          } else if (Array.isArray(raw)) {
            const combined = Buffer.concat(raw);
            bytes = new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength);
          } else {
            bytes = new Uint8Array(Buffer.from(String(raw)));
          }
          await handler.onMessage?.(ctx, bytes, { isBinary: true });
          return;
        }

        const text =
          typeof raw === "string"
            ? raw
            : Array.isArray(raw)
              ? Buffer.concat(raw).toString("utf8")
              : Buffer.from(raw as ArrayBuffer).toString("utf8");
        const parsed = JSON.parse(text);
        await handler.onMessage?.(ctx, parsed, { isBinary: false });
      } catch (err) {
        console.error(`[ext-realtime] WS message error (${pending.sourceId}):`, err);
      }
    });

    socket.on("close", () => {
      cleanup().catch((err) => console.error("[ext-realtime] WS close cleanup error:", err));
    });

    socket.on("error", (err) => {
      console.error(`[ext-realtime] WS socket error (${pending.sourceId}):`, err);
    });

    Promise.resolve(handler.onConnect(ctx)).catch((err) => {
      console.error(`[ext-realtime] WS onConnect error (${pending.sourceId}):`, err);
      ctx.close(1011, "Handler initialization failed");
    });
  }

  /**
   * Returns an official MCP SDK v2 `ServerExtension` advertising `io.modelcontextprotocol/realtime`
   * and serving `realtime/list`, `realtime/open`, and `realtime/close` on stateless HTTP MCP requests.
   */
  createServerExtension(): ServerExtension {
    const registry = this;
    return {
      id: REALTIME_EXTENSION_ID,
      setup(ctx) {
        const supportedTransports = Array.from(
          new Set(registry.listDescriptors().flatMap((d) => d.transports)),
        );
        ctx.capability({
          version: "0.1.0-poc",
          transports: supportedTransports.length > 0 ? supportedTransports : ["websocket", "webrtc"],
        });

        ctx.setRequestHandler(
          REALTIME_METHODS.LIST,
          {
            params: RealtimeListParamsSchema,
            result: RealtimeListResultSchema,
          },
          async () => ({
            sources: await registry.listDescriptorsAsync(),
          }),
        );

        ctx.setRequestHandler(
          REALTIME_METHODS.OPEN,
          {
            params: RealtimeOpenParamsSchema,
            result: RealtimeOpenResultSchema,
          },
          async (params) => registry.openSource(params),
        );

        ctx.setRequestHandler(
          REALTIME_METHODS.CLOSE,
          {
            params: RealtimeCloseParamsSchema,
            result: RealtimeCloseResultSchema,
          },
          async ({ connectionId }) => ({
            connectionId,
            closed: await registry.closeConnection(connectionId),
          }),
        );
      },
    };
  }
}

// ============================================================================
// Stateless MCP 2026-07-28 HTTP Server + WebSocket Source Upgrade Server
// ============================================================================

export interface StartRealtimeMcpServerOptions {
  name: string;
  port: number;
  host?: string;
  wsPath?: string;
  /** Public base URL (e.g. `https://nasa-mcp.fly.dev`). Falls back to `PUBLIC_URL` / `FLY_APP_NAME` / request Host. */
  publicUrl?: string;
  /** How 2025-era Streamable HTTP clients are handled (`'stateless'` default, or `'reject'` for strict 2026-07-28 only). */
  legacy?: "stateless" | "reject";
  /** Response shaping for modern 2026-07-28 exchanges (`'auto'` returns pure JSON for stateless RPCs). */
  responseMode?: "auto" | "json" | "sse";
  registry: RealtimeRegistry;
  createMcpServer: () => McpServer;
  /** Optional callback to add extra Express routes (e.g. demo debug endpoints). */
  configureApp?: (app: Express) => void;
  /** Await demo-owned resources after source sessions close and before the server exits. */
  onShutdown?: () => void | Promise<void>;
}

export interface RunningRealtimeMcpServer {
  app: Express;
  httpServer: http.Server;
  wss: WebSocketServer;
  close: () => Promise<void>;
}

function resolveConfiguredPublicUrl(options: StartRealtimeMcpServerOptions): string | undefined {
  const explicit = options.publicUrl?.trim() || process.env.PUBLIC_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const flyApp = process.env.FLY_APP_NAME?.trim();
  if (flyApp) return `https://${flyApp}.fly.dev`;
  return undefined;
}

function toWsUrl(httpBaseUrl: string, wsPath: string): string {
  const url = new URL(httpBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = wsPath;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function requestBaseUrl(req: Request, fallbackPort: number): string {
  const forwardedProto = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const proto = forwardedProto || req.protocol || "http";
  const host = req.get("x-forwarded-host")?.split(",")[0]?.trim() || req.get("host") || `localhost:${fallbackPort}`;
  return `${proto}://${host}`;
}

function verifyOptionalBearerToken(req: Request, res: Response): boolean {
  const expected = process.env.MCP_BEARER_TOKEN?.trim();
  if (!expected) return true;
  const auth = req.get("authorization") ?? "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const provided = match?.[1]?.trim() ?? "";
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="mcp"');
    res.status(401).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized: invalid or missing Bearer token" },
      id: null,
    });
    return false;
  }
  return true;
}

export async function startRealtimeMcpServer(
  options: StartRealtimeMcpServerOptions,
): Promise<RunningRealtimeMcpServer> {
  const host = options.host ?? "0.0.0.0";
  const wsPath = options.wsPath ?? "/realtime/ws";
  const configuredPublicUrl = resolveConfiguredPublicUrl(options);
  const initialHttpBase = configuredPublicUrl ?? `http://localhost:${options.port}`;
  options.registry.setWsPublicUrl(toWsUrl(initialHttpBase, wsPath));

  const legacyMode: "stateless" | "reject" =
    options.legacy ?? (process.env.MCP_LEGACY_MODE === "reject" ? "reject" : "stateless");

  const app = createMcpExpressApp({ host });
  app.set("trust proxy", true);
  app.use(
    cors({
      origin: true,
      exposedHeaders: ["MCP-Protocol-Version", "Mcp-Session-Id", "WWW-Authenticate"],
    }),
  );

  app.get("/health", async (req: Request, res: Response) => {
    const base = configuredPublicUrl ?? requestBaseUrl(req, options.port);
    const webrtc = await resolveServerWebRtcConfig();
    res.json({
      ok: true,
      name: options.name,
      port: options.port,
      protocol: "2026-07-28",
      stateless: true,
      legacyMode,
      mcpUrl: `${base}/mcp`,
      wsUrl: toWsUrl(base, wsPath),
      webrtcRemoteReady: webrtc.iceServers.length > 0 || Boolean(webrtc.iceAdditionalHostAddresses?.length),
      cloudflareTurnConfigured: Boolean(process.env.CF_TURN_KEY_ID?.trim() && process.env.CF_TURN_API_TOKEN?.trim()),
      sources: await options.registry.listDescriptorsAsync(),
    });
  });

  options.configureApp?.(app);

  // Modern 2026-07-28 stateless per-request MCP handler (`server/discover` + pure JSON responses).
  const mcpHandler = createMcpHandler(() => options.createMcpServer(), {
    legacy: legacyMode,
    responseMode: options.responseMode ?? "auto",
    onerror: (error) => {
      console.error(`[${options.name}] MCP handler error:`, error);
    },
  });
  const nodeHandler = toNodeHandler(mcpHandler, {
    onerror: (error) => {
      console.error(`[${options.name}] MCP node adapter error:`, error);
    },
  });

  app.all("/mcp", async (req: Request, res: Response) => {
    if (!verifyOptionalBearerToken(req, res)) return;
    if (!configuredPublicUrl) {
      options.registry.setWsPublicUrl(toWsUrl(requestBaseUrl(req, options.port), wsPath));
    }
    await nodeHandler(req, res, req.body);
  });

  const wss = new WebSocketServer({ noServer: true });

  const httpServer = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(options.port, host, (err?: Error) => {
      if (err) reject(err);
      else resolve(srv);
    });
  });

  httpServer.on("upgrade", (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      if (url.pathname !== wsPath) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }

      const ticket = url.searchParams.get("ticket");
      const connectionId = url.searchParams.get("connectionId");
      const pending = options.registry.consumeWebSocketTicket(ticket, connectionId);

      if (!pending) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        options.registry.attachWebSocket(ws, pending);
      });
    } catch (err) {
      console.error(`[${options.name}] WS upgrade error:`, err);
      socket.destroy();
    }
  });

  console.log(`[${options.name}] MCP Stateless HTTP (2026-07-28, legacy=${legacyMode}): ${initialHttpBase}/mcp`);
  console.log(`[${options.name}] Source WS: ${toWsUrl(initialHttpBase, wsPath)}`);

  const close = async () => {
    await options.registry.closeAllSessions();
    await options.onShutdown?.();
    await mcpHandler.close().catch(() => {});
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  };

  const handleSignal = () => {
    console.log(`\n[${options.name}] Shutting down...`);
    close().finally(() => process.exit(0));
  };

  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  return { app, httpServer, wss, close };
}
