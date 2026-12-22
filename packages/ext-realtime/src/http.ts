import crypto from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, type AuthInfo, type McpServer } from "@modelcontextprotocol/server";
import cors from "cors";
import type { Express, Request, Response } from "express";
import { WebSocketServer } from "ws";
import { resolveServerWebRtcConfig } from "./ice.js";
import { TICKET_PROTOCOL_PREFIX, WEBSOCKET_PROTOCOL } from "./protocol.js";
import type { RealtimeRegistry } from "./registry.js";

export interface StartRealtimeMcpServerOptions {
  name: string;
  /** 0 picks a free port; read it from `httpServer.address()`. */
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
  /**
   * Verifies an MCP request. Return its authorization, or undefined to answer 401. The registry then
   * needs `identifyCaller`. The default checks `MCP_BEARER_TOKEN` when it is set and otherwise accepts
   * every request; either way there is one caller.
   */
  authenticate?: (req: Request) => AuthInfo | undefined | Promise<AuthInfo | undefined>;
  /** Optional callback to add extra Express routes (e.g. demo debug endpoints). */
  configureApp?: (app: Express) => void;
  /** Await demo-owned resources after connections close and before the server exits. */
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

function firstHeader(value: string | null | undefined): string | undefined {
  return value?.split(",")[0]?.trim() || undefined;
}

function requestBaseUrl(headers: { get(name: string): string | null | undefined }, port: number): string {
  const host = firstHeader(headers.get("x-forwarded-host")) ?? headers.get("host") ?? `localhost:${port}`;
  return `${firstHeader(headers.get("x-forwarded-proto")) ?? "http"}://${host}`;
}

function checkBearerToken(req: Request, expected: string): AuthInfo | undefined {
  const token = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  const [a, b] = [Buffer.from(token), Buffer.from(expected)];
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { token, clientId: "bearer", scopes: [] } : undefined;
}

function ticketFrom(request: http.IncomingMessage): string | undefined {
  const protocols = request.headers["sec-websocket-protocol"]?.split(",").map((protocol) => protocol.trim()) ?? [];
  if (!protocols.includes(WEBSOCKET_PROTOCOL)) return undefined;
  return protocols.find((protocol) => protocol.startsWith(TICKET_PROTOCOL_PREFIX))?.slice(TICKET_PROTOCOL_PREFIX.length);
}

/** Stateless MCP over HTTP, plus the WebSocket endpoint for the registry's sources. */
export async function startRealtimeMcpServer(options: StartRealtimeMcpServerOptions): Promise<RunningRealtimeMcpServer> {
  const { name, registry } = options;
  if (options.authenticate && !registry.identifyCaller) {
    throw new Error(
      `[${name}] This server authenticates requests, so its RealtimeRegistry needs identifyCaller: ` +
      "return an account ID that stays the same when the access token is refreshed.",
    );
  }
  const host = options.host ?? "0.0.0.0";
  const wsPath = options.wsPath ?? "/realtime/ws";
  const configuredPublicUrl = resolveConfiguredPublicUrl(options);
  const legacyMode = options.legacy ?? (process.env.MCP_LEGACY_MODE === "reject" ? "reject" : "stateless");
  let port = options.port;
  const baseUrl = (headers: { get(name: string): string | null | undefined }) =>
    configuredPublicUrl ?? requestBaseUrl(headers, port);

  registry.webSocketUrl = (request) => toWsUrl(baseUrl(request?.headers ?? new Headers()), wsPath);

  const app = createMcpExpressApp({ host });
  app.set("trust proxy", true);
  app.use(
    cors({
      origin: true,
      exposedHeaders: ["MCP-Protocol-Version", "Mcp-Session-Id", "WWW-Authenticate"],
    }),
  );

  app.get("/health", async (req: Request, res: Response) => {
    const base = baseUrl(req);
    const webrtc = await resolveServerWebRtcConfig();
    // Unauthenticated, so it does not list sources.
    res.json({
      ok: true,
      name,
      port,
      protocol: "2026-07-28",
      stateless: true,
      legacyMode,
      mcpUrl: `${base}/mcp`,
      wsUrl: toWsUrl(base, wsPath),
      webrtcRemoteReady: webrtc.iceServers.length > 0 || Boolean(webrtc.iceAdditionalHostAddresses?.length),
      cloudflareTurnConfigured: Boolean(process.env.CF_TURN_KEY_ID?.trim() && process.env.CF_TURN_API_TOKEN?.trim()),
    });
  });

  options.configureApp?.(app);

  // Modern 2026-07-28 stateless per-request MCP handler (`server/discover` + pure JSON responses).
  const mcpHandler = createMcpHandler(() => options.createMcpServer(), {
    legacy: legacyMode,
    responseMode: options.responseMode ?? "auto",
    onerror: (error) => console.error(`[${name}] MCP handler error:`, error),
  });
  const nodeHandler = toNodeHandler(mcpHandler, {
    onerror: (error) => console.error(`[${name}] MCP node adapter error:`, error),
  });

  const bearerToken = process.env.MCP_BEARER_TOKEN?.trim();
  const authenticate = options.authenticate ?? (bearerToken ? (req: Request) => checkBearerToken(req, bearerToken) : undefined);
  // The token stands for one account, also after it is replaced.
  if (bearerToken && !options.authenticate) registry.identifyCaller ??= () => "bearer";

  app.all("/mcp", async (req: Request, res: Response) => {
    const auth = await authenticate?.(req);
    if (authenticate && !auth) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="mcp"');
      res.status(401).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Unauthorized: invalid or missing Bearer token" },
        id: null,
      });
      return;
    }
    await nodeHandler(Object.assign(req, { auth }), res, req.body);
  });

  const wss = new WebSocketServer({ noServer: true, handleProtocols: () => WEBSOCKET_PROTOCOL });

  const httpServer = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(options.port, host, (err?: Error) => {
      if (err) reject(err);
      else resolve(srv);
    });
  });
  const address = httpServer.address();
  if (address && typeof address === "object") port = address.port;

  httpServer.on("upgrade", async (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    try {
      if (new URL(request.url ?? "/", "http://localhost").pathname !== wsPath) return refuse("404 Not Found");
      const ticket = ticketFrom(request);
      const record = ticket && await registry.redeemTicket(ticket);
      if (!record) return refuse("401 Unauthorized");
      wss.handleUpgrade(request, socket, head, (ws) => registry.attachWebSocket(ws, record));
    } catch (err) {
      console.error(`[${name}] WS upgrade error:`, err);
      socket.destroy();
    }
  });

  const localBase = configuredPublicUrl ?? `http://localhost:${port}`;
  console.log(`[${name}] MCP Stateless HTTP (2026-07-28, legacy=${legacyMode}): ${localBase}/mcp`);
  console.log(`[${name}] Source WS: ${toWsUrl(localBase, wsPath)}`);

  const handleSignal = () => {
    console.log(`\n[${name}] Shutting down...`);
    close().finally(() => process.exit(0));
  };
  const close = async () => {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    await registry.closeAll();
    await options.onShutdown?.();
    await mcpHandler.close().catch(() => {});
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  return { app, httpServer, wss, close };
}
