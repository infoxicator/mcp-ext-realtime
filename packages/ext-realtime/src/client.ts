import type { Client, ClientExtension } from "@modelcontextprotocol/client";
import {
  REALTIME_EXTENSION_ID,
  REALTIME_METHODS,
  RealtimeCloseResultSchema,
  RealtimeListResultSchema,
  RealtimeOpenResultSchema,
  type RealtimeConnectionState,
  type RealtimeSource,
  type RealtimeOpenParams,
  type RealtimeOpenResult,
  type RealtimeStats,
  type RealtimeProfile,
} from "./protocol.js";

export type { RealtimeSource, RealtimeProfile, RealtimeConnectionState, RealtimeStats } from "./protocol.js";

/**
 * Official MCP SDK v2 `ClientExtension` advertising client support for Host-Owned Realtime Connections.
 */
export function createRealtimeClientExtension(): ClientExtension {
  return {
    id: REALTIME_EXTENSION_ID,
    setup(ctx) {
      ctx.capability({
        version: "0.1.0-poc",
        transports: ["websocket", "webrtc"],
      });
    },
  };
}

// ============================================================================
// Stateless Control-Plane Helpers
// ============================================================================

export async function listSources(client: Client): Promise<RealtimeSource[]> {
  const result = await client.request(
    { method: REALTIME_METHODS.LIST, params: {} },
    RealtimeListResultSchema,
  );
  return result.sources;
}

export async function openSource(
  client: Client,
  params: RealtimeOpenParams,
): Promise<RealtimeOpenResult> {
  return client.request(
    { method: REALTIME_METHODS.OPEN, params },
    RealtimeOpenResultSchema,
  );
}

export async function closeConnection(client: Client, connectionId: string): Promise<boolean> {
  const result = await client.request(
    { method: REALTIME_METHODS.CLOSE, params: { connectionId } },
    RealtimeCloseResultSchema,
  );
  return result.closed;
}

// ============================================================================
// Unified Host-Owned Connection Session (WebSocket + WebRTC)
// ============================================================================

export type RealtimeDataListener = (
  payload: unknown,
  meta: { timestamp: number; sender: "server" | "model" | "host"; isBinary?: boolean },
) => void;

export type RealtimeStateListener = (state: RealtimeConnectionState, error?: string) => void;
export type RealtimeMediaStreamListener = (stream: MediaStream) => void;

export interface RealtimeConnection {
  readonly connectionId: string;
  readonly sourceId: string;
  readonly transport: RealtimeProfile;
  readonly state: RealtimeConnectionState;
  readonly meta?: Record<string, unknown>;
  readonly mediaStream: MediaStream | null;
  send(payload: unknown, origin?: "human" | "model" | "host"): void;
  /** Emits a local synthetic/model message to listeners without looping back to the server. */
  emitLocal(payload: unknown, sender: "model" | "host"): void;
  onData(listener: RealtimeDataListener): () => void;
  onStateChange(listener: RealtimeStateListener): () => void;
  onMediaStream(listener: RealtimeMediaStreamListener): () => void;
  getStats(): RealtimeStats;
  close(): Promise<void>;
}

export interface WebSocketLike {
  readonly readyState: number;
  binaryType?: string;
  send(data: string | Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  addEventListener?(type: string, listener: (ev: any) => void): void;
  on?(event: string, listener: (...args: any[]) => void): void;
}

export interface OpenWebSocketSessionOptions {
  params?: Record<string, unknown>;
  /** Optional WebSocket constructor override (e.g., `ws` in Node CLI). Defaults to globalThis.WebSocket. */
  WebSocketCtor?: new (url: string) => WebSocketLike;
}

export async function openWebSocketConnection(
  client: Client,
  sourceId: string,
  options: OpenWebSocketSessionOptions = {},
): Promise<RealtimeConnection> {
  const opened = await openSource(client, {
    sourceId,
    transport: "websocket",
    params: options.params,
  });

  if (opened.transport !== "websocket") {
    throw new Error(`Expected websocket source response, received ${opened.transport}`);
  }

  const wsUrl = new URL(opened.url);
  wsUrl.searchParams.set("ticket", opened.ticket);
  wsUrl.searchParams.set("connectionId", opened.connectionId);

  const Ctor = (options.WebSocketCtor ?? globalThis.WebSocket) as unknown as new (
    url: string,
  ) => WebSocketLike;
  if (!Ctor) {
    throw new Error("No WebSocket implementation available in this runtime");
  }

  const ws = new Ctor(wsUrl.toString());
  try {
    ws.binaryType = "arraybuffer";
  } catch {
    // Ignore runtimes with read-only binaryType
  }
  let state: RealtimeConnectionState = "connecting";
  const dataListeners = new Set<RealtimeDataListener>();
  const stateListeners = new Set<RealtimeStateListener>();
  const mediaListeners = new Set<RealtimeMediaStreamListener>();
  const stats: RealtimeStats = {
    messagesIn: 0,
    messagesOut: 0,
    videoFramesTransferred: 0,
  };

  const setState = (next: RealtimeConnectionState, err?: string) => {
    state = next;
    for (const cb of stateListeners) cb(next, err);
  };

  const emitServerData = (payload: unknown, isBinary: boolean) => {
    const timestamp = Date.now();
    stats.messagesIn += 1;
    stats.lastMessageAt = timestamp;
    for (const cb of dataListeners) cb(payload, { timestamp, sender: "server", isBinary });
  };

  const handleRawMessage = (rawData: unknown, explicitBinary?: boolean) => {
    try {
      // Binary frame path: preserve raw bytes without attempting JSON.parse
      if (explicitBinary === true) {
        if (rawData instanceof Uint8Array) {
          emitServerData(
            new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength),
            true,
          );
          return;
        }
        if (rawData instanceof ArrayBuffer) {
          emitServerData(new Uint8Array(rawData), true);
          return;
        }
        if (Array.isArray(rawData) && typeof Buffer !== "undefined") {
          const combined = Buffer.concat(rawData);
          emitServerData(
            new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength),
            true,
          );
          return;
        }
      }

      if (explicitBinary === undefined) {
        if (rawData instanceof ArrayBuffer) {
          emitServerData(new Uint8Array(rawData), true);
          return;
        }
        if (rawData instanceof Uint8Array) {
          emitServerData(
            new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength),
            true,
          );
          return;
        }
        if (typeof Blob !== "undefined" && rawData instanceof Blob) {
          void rawData.arrayBuffer().then((buf) => emitServerData(new Uint8Array(buf), true));
          return;
        }
      }

      // Text/JSON frame path
      const text =
        typeof rawData === "string"
          ? rawData
          : rawData instanceof ArrayBuffer
            ? new TextDecoder().decode(rawData)
            : typeof Buffer !== "undefined" && Buffer.isBuffer(rawData)
              ? rawData.toString("utf8")
              : String(rawData);
      const parsed = JSON.parse(text);
      emitServerData(parsed, false);
    } catch (err) {
      console.error("[ext-realtime] Failed to parse WS message:", err);
    }
  };

  const readyPromise = new Promise<void>((resolve, reject) => {
    if (typeof ws.addEventListener === "function") {
      ws.addEventListener("open", () => {
        setState("open");
        resolve();
      });
      ws.addEventListener("message", (ev: { data: unknown }) => handleRawMessage(ev.data));
      ws.addEventListener("close", () => setState("closed"));
      ws.addEventListener("error", () => {
        setState("error", "WebSocket transport error");
        reject(new Error("WebSocket connection failed"));
      });
    } else if (typeof ws.on === "function") {
      ws.on("open", () => {
        setState("open");
        resolve();
      });
      ws.on("message", (data: unknown, isBinary?: boolean) => handleRawMessage(data, Boolean(isBinary)));
      ws.on("close", () => setState("closed"));
      ws.on("error", (err: Error) => {
        setState("error", err.message);
        reject(err);
      });
    }
  });

  await readyPromise;

  const session: RealtimeConnection = {
    connectionId: opened.connectionId,
    sourceId: opened.sourceId,
    transport: "websocket",
    get state() {
      return state;
    },
    meta: opened.meta,
    mediaStream: null,
    send(payload: unknown) {
      if (ws.readyState !== 1) return;
      if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
        ws.send(payload);
      } else {
        ws.send(JSON.stringify(payload));
      }
      stats.messagesOut += 1;
    },
    emitLocal(payload: unknown, sender: "model" | "host") {
      const timestamp = Date.now();
      for (const cb of dataListeners) cb(payload, { timestamp, sender });
    },
    onData(listener) {
      dataListeners.add(listener);
      return () => dataListeners.delete(listener);
    },
    onStateChange(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    onMediaStream(listener) {
      mediaListeners.add(listener);
      return () => mediaListeners.delete(listener);
    },
    getStats() {
      return { ...stats };
    },
    async close() {
      ws.close(1000, "Host closed source");
      setState("closed");
      try {
        await closeConnection(client, opened.connectionId);
      } catch {
        // Server may already have cleaned up on disconnect
      }
    },
  };

  return session;
}

// ============================================================================
// Browser WebRTC Host-Owned Connection Session
// ============================================================================

export interface OpenWebRTCSessionOptions {
  params?: Record<string, unknown>;
  receiveVideo?: boolean;
  receiveAudio?: boolean;
  dataChannelLabel?: string;
  iceServers?: RTCIceServer[];
  iceGatherTimeoutMs?: number;
}

async function waitForIceGathering(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);

    const onChange = () => {
      if (pc.iceGatheringState === "complete") {
        cleanup();
        resolve();
      }
    };

    const cleanup = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onChange);
    };

    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

export async function openWebRTCConnection(
  client: Client,
  sourceId: string,
  options: OpenWebRTCSessionOptions = {},
): Promise<RealtimeConnection> {
  if (typeof RTCPeerConnection === "undefined") {
    throw new Error("RTCPeerConnection is not available in this runtime");
  }

  const pc = new RTCPeerConnection({
    iceServers: options.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }],
  });

  let state: RealtimeConnectionState = "connecting";
  let currentStream: MediaStream | null = null;
  const dataListeners = new Set<RealtimeDataListener>();
  const stateListeners = new Set<RealtimeStateListener>();
  const mediaListeners = new Set<RealtimeMediaStreamListener>();
  const stats: RealtimeStats = {
    messagesIn: 0,
    messagesOut: 0,
    videoFramesTransferred: 0,
  };

  const setState = (next: RealtimeConnectionState, err?: string) => {
    state = next;
    for (const cb of stateListeners) cb(next, err);
  };

  if (options.receiveVideo !== false) {
    pc.addTransceiver("video", { direction: "recvonly" });
  }
  if (options.receiveAudio) {
    pc.addTransceiver("audio", { direction: "recvonly" });
  }

  const label = options.dataChannelLabel ?? "mcp-control";
  const dc = pc.createDataChannel(label, { ordered: true });
  const pendingQueue: string[] = [];

  const bindDataChannel = (source: RTCDataChannel) => {
    source.onopen = () => {
      while (pendingQueue.length > 0 && source.readyState === "open") {
        const next = pendingQueue.shift();
        if (next) source.send(next);
      }
    };
    source.onmessage = (ev) => {
      try {
        const parsed = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
        const timestamp = Date.now();
        stats.messagesIn += 1;
        stats.lastMessageAt = timestamp;
        for (const cb of dataListeners) cb(parsed, { timestamp, sender: "server" });
      } catch (err) {
        console.error("[ext-realtime] WebRTC DataChannel parse error:", err);
      }
    };
  };

  bindDataChannel(dc);
  pc.ondatachannel = (ev) => bindDataChannel(ev.channel);

  pc.ontrack = (ev) => {
    const stream = ev.streams[0] ?? new MediaStream([ev.track]);
    currentStream = stream;
    for (const cb of mediaListeners) cb(stream);
  };

  pc.onconnectionstatechange = () => {
    switch (pc.connectionState) {
      case "connected":
        setState("open");
        break;
      case "failed":
        setState("error", "WebRTC ICE/DTLS connection failed");
        break;
      case "closed":
      case "disconnected":
        setState("closed");
        break;
      default:
        break;
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await waitForIceGathering(pc, options.iceGatherTimeoutMs ?? 1200);

  const localSdp = pc.localDescription?.sdp;
  if (!localSdp) {
    pc.close();
    throw new Error("Failed to gather local SDP offer");
  }

  const opened = await openSource(client, {
    sourceId,
    transport: "webrtc",
    params: options.params,
    offerSdp: localSdp,
    dataChannelLabel: label,
  });

  if (opened.transport !== "webrtc") {
    pc.close();
    throw new Error(`Expected webrtc source response, received ${opened.transport}`);
  }

  await pc.setRemoteDescription({
    type: "answer",
    sdp: opened.answerSdp,
  });

  const session: RealtimeConnection = {
    connectionId: opened.connectionId,
    sourceId: opened.sourceId,
    transport: "webrtc",
    get state() {
      return state;
    },
    meta: opened.meta,
    get mediaStream() {
      return currentStream;
    },
    send(payload: unknown) {
      const text = JSON.stringify(payload);
      if (dc.readyState === "open") {
        dc.send(text);
        stats.messagesOut += 1;
      } else {
        pendingQueue.push(text);
      }
    },
    emitLocal(payload: unknown, sender: "model" | "host") {
      const timestamp = Date.now();
      for (const cb of dataListeners) cb(payload, { timestamp, sender });
    },
    onData(listener) {
      dataListeners.add(listener);
      return () => dataListeners.delete(listener);
    },
    onStateChange(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    onMediaStream(listener) {
      mediaListeners.add(listener);
      if (currentStream) listener(currentStream);
      return () => mediaListeners.delete(listener);
    },
    getStats() {
      return { ...stats };
    },
    async close() {
      try {
        dc.close();
      } catch {}
      pc.close();
      setState("closed");
      try {
        await closeConnection(client, opened.connectionId);
      } catch {}
    },
  };

  return session;
}
