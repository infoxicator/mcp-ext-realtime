import crypto from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { McpServer, ServerExtension } from "@modelcontextprotocol/server";
import cors from "cors";
import type { Express, Request, Response } from "express";
import { WebSocketServer, type WebSocket } from "ws";
import {
  CHANNEL_EXTENSION_ID,
  CHANNEL_METHODS,
  ChannelsCloseParamsSchema,
  ChannelsCloseResultSchema,
  ChannelsListParamsSchema,
  ChannelsListResultSchema,
  ChannelsOpenParamsSchema,
  ChannelsOpenResultSchema,
  type ChannelDescriptor,
  type ChannelsOpenResult,
  type WebRTCOpenResult,
  type WebSocketOpenResult,
} from "./protocol.js";

// ============================================================================
// WebSocket Channel Handler Types
// ============================================================================

export interface WebSocketChannelContext {
  sessionId: string;
  channelId: string;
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

export interface WebSocketChannelHandlers {
  /** Optional hook during `channels/open` to validate params or attach initial metadata. */
  onOpen?: (args: {
    sessionId: string;
    channelId: string;
    params: Record<string, unknown>;
  }) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
  /** Called once the Host upgrades the WebSocket with a valid single-use ticket. */
  onConnect: (ctx: WebSocketChannelContext) => void | Promise<void>;
  /** Called for each message (parsed JSON or raw binary `Uint8Array`) received from the Host. */
  onMessage?: (
    ctx: WebSocketChannelContext,
    payload: unknown,
    meta: { isBinary: boolean },
  ) => void | Promise<void>;
  /** Called when the WebSocket disconnects or `channels/close` is invoked. */
  onClose?: (ctx: WebSocketChannelContext) => void | Promise<void>;
}

// ============================================================================
// WebRTC Channel Handler Types
// ============================================================================

export interface WebRTCOpenContext {
  sessionId: string;
  channelId: string;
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

export interface WebRTCChannelHandlers {
  onOpen: (ctx: WebRTCOpenContext) => Promise<WebRTCOpenResponse>;
}

// ============================================================================
// Ticket Store & Registry
// ============================================================================

interface PendingTicket {
  ticket: string;
  sessionId: string;
  channelId: string;
  params: Record<string, unknown>;
  expiresAt: number;
}

interface ActiveSession {
  sessionId: string;
  channelId: string;
  transport: "websocket" | "webrtc";
  createdAt: number;
  close: () => Promise<void> | void;
}

export interface ChannelRegistryOptions {
  /** Public WebSocket base URL advertised in `channels/open` (e.g. `ws://localhost:3102/channel/ws`). */
  wsPublicUrl?: string;
  /** Single-use ticket TTL in milliseconds (default: 30 seconds). */
  ticketTtlMs?: number;
}

export class ChannelRegistry {
  private readonly descriptors = new Map<string, ChannelDescriptor>();
  private readonly wsHandlers = new Map<string, WebSocketChannelHandlers>();
  private readonly webrtcHandlers = new Map<string, WebRTCChannelHandlers>();
  private readonly pendingTickets = new Map<string, PendingTicket>();
  private readonly activeSessions = new Map<string, ActiveSession>();
  private wsPublicUrl: string;
  private readonly ticketTtlMs: number;

  constructor(options: ChannelRegistryOptions = {}) {
    this.wsPublicUrl = options.wsPublicUrl ?? "ws://localhost:3001/channel/ws";
    this.ticketTtlMs = options.ticketTtlMs ?? 30_000;
  }

  setWsPublicUrl(url: string): void {
    this.wsPublicUrl = url;
  }

  registerWebSocketChannel(
    descriptor: Omit<ChannelDescriptor, "transports"> & { transports?: Array<"websocket" | "webrtc"> },
    handlers: WebSocketChannelHandlers,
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

  registerWebRTCChannel(
    descriptor: Omit<ChannelDescriptor, "transports"> & { transports?: Array<"websocket" | "webrtc"> },
    handlers: WebRTCChannelHandlers,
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

  listDescriptors(): ChannelDescriptor[] {
    return Array.from(this.descriptors.values());
  }

  async openChannel(args: {
    channelId: string;
    transport: "websocket" | "webrtc";
    params?: Record<string, unknown>;
    offerSdp?: string;
    dataChannelLabel?: string;
  }): Promise<ChannelsOpenResult> {
    const descriptor = this.descriptors.get(args.channelId);
    if (!descriptor) {
      throw new Error(`Unknown channelId: ${args.channelId}`);
    }
    if (!descriptor.transports.includes(args.transport)) {
      throw new Error(
        `Channel "${args.channelId}" does not support transport "${args.transport}" (supported: ${descriptor.transports.join(", ")})`,
      );
    }

    const sessionId = `ch_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const params = { ...(descriptor.defaultParams ?? {}), ...(args.params ?? {}) };

    if (args.transport === "websocket") {
      const handler = this.wsHandlers.get(args.channelId);
      if (!handler) {
        throw new Error(`No WebSocket handler registered for "${args.channelId}"`);
      }

      const meta = (await handler.onOpen?.({ sessionId, channelId: args.channelId, params })) ?? undefined;
      const ticket = crypto.randomBytes(24).toString("base64url");
      const expiresAtMs = Date.now() + this.ticketTtlMs;

      this.pendingTickets.set(ticket, {
        ticket,
        sessionId,
        channelId: args.channelId,
        params,
        expiresAt: expiresAtMs,
      });

      // Clean up expired tickets lazily
      const now = Date.now();
      for (const [k, v] of this.pendingTickets.entries()) {
        if (v.expiresAt < now) this.pendingTickets.delete(k);
      }

      const result: WebSocketOpenResult = {
        sessionId,
        channelId: args.channelId,
        transport: "websocket",
        url: this.wsPublicUrl,
        ticket,
        expiresAt: new Date(expiresAtMs).toISOString(),
        meta,
      };
      return result;
    }

    // WebRTC negotiation (single HTTP round-trip SDP offer/answer)
    const webrtcHandler = this.webrtcHandlers.get(args.channelId);
    if (!webrtcHandler) {
      throw new Error(`No WebRTC handler registered for "${args.channelId}"`);
    }
    if (!args.offerSdp) {
      throw new Error(`WebRTC channels/open requires "offerSdp"`);
    }

    const response = await webrtcHandler.onOpen({
      sessionId,
      channelId: args.channelId,
      offerSdp: args.offerSdp,
      dataChannelLabel: args.dataChannelLabel,
      params,
    });

    this.activeSessions.set(sessionId, {
      sessionId,
      channelId: args.channelId,
      transport: "webrtc",
      createdAt: Date.now(),
      close: async () => {
        await response.onClose?.();
      },
    });

    const result: WebRTCOpenResult = {
      sessionId,
      channelId: args.channelId,
      transport: "webrtc",
      answerSdp: response.answerSdp,
      iceServers: response.iceServers,
      dataChannelLabel: response.dataChannelLabel ?? args.dataChannelLabel ?? "mcp-control",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      meta: response.meta,
    };
    return result;
  }

  async closeChannel(sessionId: string): Promise<boolean> {
    // Also revoke any unredeemed ticket for this sessionId
    for (const [ticket, pending] of this.pendingTickets.entries()) {
      if (pending.sessionId === sessionId) {
        this.pendingTickets.delete(ticket);
      }
    }

    const active = this.activeSessions.get(sessionId);
    if (!active) return false;
    this.activeSessions.delete(sessionId);
    await active.close();
    return true;
  }

  async closeAllSessions(): Promise<void> {
    const ids = Array.from(this.activeSessions.keys());
    await Promise.allSettled(ids.map((id) => this.closeChannel(id)));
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
    if (expectedSessionId && entry.sessionId !== expectedSessionId) return null;
    return entry;
  }

  /**
   * Binds an upgraded WebSocket to its registered channel handler.
   */
  attachWebSocket(socket: WebSocket, pending: PendingTicket): void {
    const handler = this.wsHandlers.get(pending.channelId);
    if (!handler) {
      socket.close(1011, "Unknown channel handler");
      return;
    }

    const ctx: WebSocketChannelContext = {
      sessionId: pending.sessionId,
      channelId: pending.channelId,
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
      close: (code = 1000, reason = "Channel closed") => {
        if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) {
          socket.close(code, reason);
        }
      },
    };

    let closed = false;
    const cleanup = async () => {
      if (closed) return;
      closed = true;
      this.activeSessions.delete(pending.sessionId);
      await handler.onClose?.(ctx);
    };

    this.activeSessions.set(pending.sessionId, {
      sessionId: pending.sessionId,
      channelId: pending.channelId,
      transport: "websocket",
      createdAt: Date.now(),
      close: async () => {
        ctx.close(1000, "Closed via channels/close");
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
        console.error(`[ext-channels] WS message error (${pending.channelId}):`, err);
      }
    });

    socket.on("close", () => {
      cleanup().catch((err) => console.error("[ext-channels] WS close cleanup error:", err));
    });

    socket.on("error", (err) => {
      console.error(`[ext-channels] WS socket error (${pending.channelId}):`, err);
    });

    Promise.resolve(handler.onConnect(ctx)).catch((err) => {
      console.error(`[ext-channels] WS onConnect error (${pending.channelId}):`, err);
      ctx.close(1011, "Handler initialization failed");
    });
  }

  /**
   * Returns an official MCP SDK v2 `ServerExtension` advertising `io.modelcontextprotocol/channels`
   * and serving `channels/list`, `channels/open`, and `channels/close` on stateless HTTP MCP requests.
   */
  createServerExtension(): ServerExtension {
    const registry = this;
    return {
      id: CHANNEL_EXTENSION_ID,
      setup(ctx) {
        const supportedTransports = Array.from(
          new Set(registry.listDescriptors().flatMap((d) => d.transports)),
        );
        ctx.capability({
          version: "0.1.0-poc",
          transports: supportedTransports.length > 0 ? supportedTransports : ["websocket", "webrtc"],
        });

        ctx.setRequestHandler(
          CHANNEL_METHODS.LIST,
          {
            params: ChannelsListParamsSchema,
            result: ChannelsListResultSchema,
          },
          async () => ({
            channels: registry.listDescriptors(),
          }),
        );

        ctx.setRequestHandler(
          CHANNEL_METHODS.OPEN,
          {
            params: ChannelsOpenParamsSchema,
            result: ChannelsOpenResultSchema,
          },
          async (params) => registry.openChannel(params),
        );

        ctx.setRequestHandler(
          CHANNEL_METHODS.CLOSE,
          {
            params: ChannelsCloseParamsSchema,
            result: ChannelsCloseResultSchema,
          },
          async ({ sessionId }) => ({
            sessionId,
            closed: await registry.closeChannel(sessionId),
          }),
        );
      },
    };
  }
}

// ============================================================================
// Stateless Streamable HTTP MCP Server + WebSocket Channel Upgrade Server
// ============================================================================

export interface StartRealtimeMcpServerOptions {
  name: string;
  port: number;
  host?: string;
  wsPath?: string;
  registry: ChannelRegistry;
  createMcpServer: () => McpServer;
  /** Optional callback to add extra Express routes (e.g. demo debug endpoints). */
  configureApp?: (app: Express) => void;
}

export interface RunningRealtimeMcpServer {
  app: Express;
  httpServer: http.Server;
  wss: WebSocketServer;
  close: () => Promise<void>;
}

export async function startRealtimeMcpServer(
  options: StartRealtimeMcpServerOptions,
): Promise<RunningRealtimeMcpServer> {
  const host = options.host ?? "0.0.0.0";
  const wsPath = options.wsPath ?? "/channel/ws";
  options.registry.setWsPublicUrl(`ws://localhost:${options.port}${wsPath}`);

  const app = createMcpExpressApp({ host });
  app.use(cors());

  app.get("/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      name: options.name,
      port: options.port,
      mcpUrl: `http://localhost:${options.port}/mcp`,
      channels: options.registry.listDescriptors(),
    });
  });

  options.configureApp?.(app);

  // Stateless Streamable HTTP MCP endpoint (same pattern as ext-apps/examples)
  app.all("/mcp", async (req: Request, res: Response) => {
    const server = options.createMcpServer();
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error(`[${options.name}] MCP request error:`, error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  const wss = new WebSocketServer({ noServer: true });

  const httpServer = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(options.port, (err?: Error) => {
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
      const sessionId = url.searchParams.get("sessionId");
      const pending = options.registry.consumeWebSocketTicket(ticket, sessionId);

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

  console.log(`[${options.name}] MCP HTTP: http://localhost:${options.port}/mcp`);
  console.log(`[${options.name}] Channel WS: ws://localhost:${options.port}${wsPath}`);

  const close = async () => {
    await options.registry.closeAllSessions();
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
