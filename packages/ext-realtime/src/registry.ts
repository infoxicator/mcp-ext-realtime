import crypto from "node:crypto";
import { ProtocolError, ProtocolErrorCode, type AuthInfo, type ServerExtension } from "@modelcontextprotocol/server";
import type { RTCPeerConnection } from "werift";
import type { WebSocket } from "ws";
import { ServerConnection, type ConnectionHandlers, type RealtimeServerConnection } from "./connection.js";
import { resolveServerWebRtcConfig } from "./ice.js";
import {
  REALTIME_EXTENSION_ID, REALTIME_METHODS, RealtimeCloseParamsSchema, RealtimeCloseResultSchema, RealtimeListParamsSchema,
  RealtimeListResultSchema, RealtimeOpenParamsSchema, RealtimeOpenResultSchema, RealtimeSourceSchema,
  type RealtimeOpenParams, type RealtimeOpenResult, type RealtimeSource,
} from "./protocol.js";
import { MemoryRealtimeStore, type ConnectionRecord, type RealtimeStore } from "./store.js";
import { answerOffer } from "./webrtc.js";

const MAX_TICKET_TTL_MS = 30_000;
const HEARTBEAT_MS = 15_000;

/** Who sent a request, from its MCP authorization. */
export interface RealtimeCaller {
  id: string;
  /** When their access token expires. A connection never outlives it. */
  expiresAt?: Date;
}

export interface RealtimeSourceHandlers extends ConnectionHandlers {
  /**
   * May this caller open the source, and until when? Without it, every caller may. Also called for
   * `realtime/list`, which leaves out refused sources; `params` is then empty.
   */
  authorize?: (request: { caller: string; params: Record<string, unknown> }) =>
    boolean | { authorizedUntil: Date } | Promise<boolean | { authorizedUntil: Date }>;
  /** WebRTC only, before the answer: add the source's tracks, or listen for the host's with `peer.onTrack`. */
  onPeer?: (connection: RealtimeServerConnection, peer: RTCPeerConnection) => void | Promise<void>;
}

export interface RealtimeRegistryOptions {
  /** Share one between instances so that tickets and `realtime/close` work on any of them. Default: in memory. */
  store?: RealtimeStore;
  /** At most 30 seconds, which is the default. */
  ticketTtlMs?: number;
  /**
   * Names the account that authorized a request, for example its user ID. It must stay the same when the
   * access token is refreshed, so don't derive it from the token. Required when the server authenticates
   * requests. Without authentication, everyone is the same "anonymous" caller.
   */
  identifyCaller?: (authInfo: AuthInfo | undefined) => string;
}

export class RealtimeRegistry {
  private readonly sources = new Map<string, { source: RealtimeSource; handlers: RealtimeSourceHandlers }>();
  private readonly connections = new Set<ServerConnection>();
  private readonly store: RealtimeStore;
  private readonly ticketTtlMs: number;
  /** From the options. The HTTP server sets it when `MCP_BEARER_TOKEN` is the only account. */
  identifyCaller?: RealtimeRegistryOptions["identifyCaller"];
  private stopping = false;

  constructor(options: RealtimeRegistryOptions = {}) {
    this.store = options.store ?? new MemoryRealtimeStore();
    this.ticketTtlMs = Math.min(options.ticketTtlMs ?? MAX_TICKET_TTL_MS, MAX_TICKET_TTL_MS);
    this.identifyCaller = options.identifyCaller;
  }

  registerSource(source: RealtimeSource, handlers: RealtimeSourceHandlers): void {
    this.sources.set(source.id, { source: RealtimeSourceSchema.parse(source), handlers });
  }

  private async access(sourceId: string, caller: RealtimeCaller, params: Record<string, unknown>) {
    const entry = this.sources.get(sourceId);
    const access = entry && (await entry.handlers.authorize?.({ caller: caller.id, params }) ?? true);
    if (!entry || !access) return undefined;
    const deadlines = [caller.expiresAt, access === true ? undefined : access.authorizedUntil]
      .flatMap((date) => date ? [date.getTime()] : []);
    const authorizedUntil = deadlines.length > 0 ? Math.min(...deadlines) : undefined;
    if (authorizedUntil !== undefined && !(authorizedUntil > Date.now())) return undefined;
    return { ...entry, authorizedUntil };
  }

  async list(caller: RealtimeCaller): Promise<RealtimeSource[]> {
    const { clientIceServers } = await resolveServerWebRtcConfig();
    const entries = await Promise.all([...this.sources.keys()].map((id) => this.access(id, caller, {})));
    return entries.flatMap((entry) => {
      if (!entry) return [];
      const { source } = entry;
      return source.profiles.includes("webrtc") && !source.iceServers && clientIceServers
        ? [{ ...source, iceServers: clientIceServers }] : [source];
    });
  }

  /** `httpRequest` is the MCP request, used to find the address the host can reach. */
  async open(request: RealtimeOpenParams, caller: RealtimeCaller, httpRequest?: globalThis.Request): Promise<RealtimeOpenResult> {
    const params = request.params ?? {};
    const access = await this.access(request.sourceId, caller, params);
    // The same answer for both, so that it does not reveal which sources exist.
    if (!access) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown source, or no access to it.");
    const { source, handlers, authorizedUntil } = access;
    if (!source.profiles.includes(request.profile)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `This source supports: ${source.profiles.join(", ")}.`);
    }
    if (this.stopping) throw new Error("The server is shutting down.");

    const connectionId = `rt_${crypto.randomBytes(8).toString("hex")}`;
    const record: ConnectionRecord = {
      connectionId, sourceId: source.id, caller: caller.id, profile: request.profile, params,
      ...(authorizedUntil !== undefined && { authorizedUntil }),
    };
    const until = authorizedUntil === undefined ? {} : { authorizedUntil: new Date(authorizedUntil).toISOString() };

    if (request.profile === "websocket") {
      const ticket = crypto.randomBytes(24).toString("base64url");
      const ticketExpiresAt = Date.now() + this.ticketTtlMs;
      await this.store.add(record, { ticket, ticketExpiresAt });
      return {
        connectionId, profile: "websocket", url: this.webSocketUrl(httpRequest), ticket,
        ticketExpiresAt: new Date(ticketExpiresAt).toISOString(), ...until,
      };
    }

    await this.store.add(record);
    const { answer, connection } = await answerOffer({
      offer: request.offer,
      createConnection: (link) => this.track(record, handlers, link),
      onPeer: handlers.onPeer?.bind(handlers),
    }).catch(async (error) => {
      await this.store.remove(connectionId);
      throw error;
    });
    if (this.stopping) {
      await connection.close();
      throw new Error("The server is shutting down.");
    }
    return { connectionId, profile: "webrtc", answer, ...until };
  }

  /** Works on any instance that shares the store. */
  async close(connectionId: string, caller: RealtimeCaller): Promise<void> {
    const record = await this.store.get(connectionId);
    if (!record || record.caller !== caller.id) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown connection, or no access to it.");
    }
    await this.store.remove(connectionId);
    await [...this.connections].find((connection) => connection.connectionId === connectionId)?.close();
  }

  async closeAll(): Promise<void> {
    this.stopping = true;
    await Promise.all([...this.connections].map((connection) => connection.end("source_ended")));
  }

  private track(record: ConnectionRecord, handlers: ConnectionHandlers, link: ConstructorParameters<typeof ServerConnection>[2]) {
    const connection: ServerConnection = new ServerConnection(record, handlers, link, async () => {
      unwatch();
      this.connections.delete(connection);
      await this.store.remove(record.connectionId);
    });
    this.connections.add(connection);
    const unwatch = this.store.watch(record.connectionId, () => void connection.close());
    return connection;
  }

  /** Redeems the ticket from a WebSocket upgrade. The ticket is spent whatever the outcome. */
  async redeemTicket(ticket: string): Promise<ConnectionRecord | undefined> {
    const record = await this.store.redeem(ticket);
    if (!record) return undefined;
    const expired = record.authorizedUntil !== undefined && record.authorizedUntil <= Date.now();
    if (!expired && !this.stopping && this.sources.has(record.sourceId)) return record;
    await this.store.remove(record.connectionId);
    return undefined;
  }

  attachWebSocket(socket: WebSocket, record: ConnectionRecord): void {
    const { handlers } = this.sources.get(record.sourceId)!;
    const connection = this.track(record, handlers, {
      get bufferedAmount() {
        return socket.bufferedAmount;
      },
      send: (data) => socket.send(data),
      close: () => socket.close(1000),
    });
    // A host that lost its network sends no close, so ask for a sign of life.
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, HEARTBEAT_MS);
    socket.on("pong", () => { alive = true; });
    socket.on("message", (data, isBinary) => {
      const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      connection.receive(isBinary ? new Uint8Array(buffer) : buffer.toString("utf8"));
    });
    socket.on("close", () => {
      clearInterval(heartbeat);
      void connection.close();
    });
    socket.on("error", (error) => console.error(`[ext-realtime] WebSocket error on ${record.sourceId}:`, error));
    connection.connected();
  }

  private callerId(authInfo: AuthInfo | undefined): string {
    const id = this.identifyCaller ? this.identifyCaller(authInfo) : authInfo ? undefined : "anonymous";
    if (!id) throw new Error("Cannot tell which account sent this request. Check the registry's identifyCaller.");
    return id;
  }

  /** Serves the `realtime/*` methods. */
  createServerExtension(): ServerExtension {
    return {
      id: REALTIME_EXTENSION_ID,
      setup: (ctx) => {
        const callerOf = (authInfo: AuthInfo | undefined): RealtimeCaller => ({
          id: this.callerId(authInfo),
          ...(authInfo?.expiresAt !== undefined && { expiresAt: new Date(authInfo.expiresAt * 1000) }),
        });
        ctx.setRequestHandler(
          REALTIME_METHODS.LIST,
          { params: RealtimeListParamsSchema, result: RealtimeListResultSchema },
          async (_params, { http }) => ({ sources: await this.list(callerOf(http?.authInfo)) }),
        );
        ctx.setRequestHandler(
          REALTIME_METHODS.OPEN,
          { params: RealtimeOpenParamsSchema, result: RealtimeOpenResultSchema },
          async (params, { http }) => this.open(params, callerOf(http?.authInfo), http?.req),
        );
        ctx.setRequestHandler(
          REALTIME_METHODS.CLOSE,
          { params: RealtimeCloseParamsSchema, result: RealtimeCloseResultSchema },
          async ({ connectionId }, { http }) => {
            await this.close(connectionId, callerOf(http?.authInfo));
            return {};
          },
        );
      },
    };
  }

  /** Set by the HTTP server that accepts this registry's WebSockets. */
  webSocketUrl: (request: globalThis.Request | undefined) => string = () => {
    throw new Error("This server does not accept WebSocket connections.");
  };
}
