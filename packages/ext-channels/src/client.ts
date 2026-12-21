import type { Client, ClientExtension } from "@modelcontextprotocol/client";
import {
  CHANNEL_EXTENSION_ID,
  CHANNEL_METHODS,
  ChannelsCloseResultSchema,
  ChannelsListResultSchema,
  ChannelsOpenResultSchema,
  type ChannelConnectionState,
  type ChannelDescriptor,
  type ChannelsOpenParams,
  type ChannelsOpenResult,
  type ChannelStats,
  type ChannelTransport,
} from "./protocol.js";

export type { ChannelDescriptor, ChannelTransport, ChannelConnectionState, ChannelStats } from "./protocol.js";

/**
 * Official MCP SDK v2 `ClientExtension` advertising client support for Host-Owned Realtime Channels.
 */
export function createChannelsClientExtension(): ClientExtension {
  return {
    id: CHANNEL_EXTENSION_ID,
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

export async function listChannels(client: Client): Promise<ChannelDescriptor[]> {
  const result = await client.request(
    { method: CHANNEL_METHODS.LIST, params: {} },
    ChannelsListResultSchema,
  );
  return result.channels;
}

export async function openChannel(
  client: Client,
  params: ChannelsOpenParams,
): Promise<ChannelsOpenResult> {
  return client.request(
    { method: CHANNEL_METHODS.OPEN, params },
    ChannelsOpenResultSchema,
  );
}

export async function closeChannel(client: Client, sessionId: string): Promise<boolean> {
  const result = await client.request(
    { method: CHANNEL_METHODS.CLOSE, params: { sessionId } },
    ChannelsCloseResultSchema,
  );
  return result.closed;
}

// ============================================================================
// Unified Host-Owned Channel Session (WebSocket + WebRTC)
// ============================================================================

export type ChannelDataListener = (
  payload: unknown,
  meta: { timestamp: number; sender: "server" | "model" | "host"; isBinary?: boolean },
) => void;

export type ChannelStateListener = (state: ChannelConnectionState, error?: string) => void;
export type ChannelMediaStreamListener = (stream: MediaStream) => void;

export interface HostChannelSession {
  readonly sessionId: string;
  readonly channelId: string;
  readonly transport: ChannelTransport;
  readonly state: ChannelConnectionState;
  readonly meta?: Record<string, unknown>;
  readonly mediaStream: MediaStream | null;
  send(payload: unknown, origin?: "human" | "model" | "host"): void;
  /** Emits a local synthetic/model message to listeners without looping back to the server. */
  emitLocal(payload: unknown, sender: "model" | "host"): void;
  onData(listener: ChannelDataListener): () => void;
  onStateChange(listener: ChannelStateListener): () => void;
  onMediaStream(listener: ChannelMediaStreamListener): () => void;
  getStats(): ChannelStats;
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

export async function openWebSocketChannelSession(
  client: Client,
  channelId: string,
  options: OpenWebSocketSessionOptions = {},
): Promise<HostChannelSession> {
  const opened = await openChannel(client, {
    channelId,
    transport: "websocket",
    params: options.params,
  });

  if (opened.transport !== "websocket") {
    throw new Error(`Expected websocket channel response, received ${opened.transport}`);
  }

  const wsUrl = new URL(opened.url);
  wsUrl.searchParams.set("ticket", opened.ticket);
  wsUrl.searchParams.set("sessionId", opened.sessionId);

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
  let state: ChannelConnectionState = "connecting";
  const dataListeners = new Set<ChannelDataListener>();
  const stateListeners = new Set<ChannelStateListener>();
  const mediaListeners = new Set<ChannelMediaStreamListener>();
  const stats: ChannelStats = {
    messagesIn: 0,
    messagesOut: 0,
    videoFramesTransferred: 0,
  };

  const setState = (next: ChannelConnectionState, err?: string) => {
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
      console.error("[ext-channels] Failed to parse WS message:", err);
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

  const session: HostChannelSession = {
    sessionId: opened.sessionId,
    channelId: opened.channelId,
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
      ws.close(1000, "Host closed channel");
      setState("closed");
      try {
        await closeChannel(client, opened.sessionId);
      } catch {
        // Server may already have cleaned up on disconnect
      }
    },
  };

  return session;
}

// ============================================================================
// Browser WebRTC Host-Owned Channel Session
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

export async function openWebRTCChannelSession(
  client: Client,
  channelId: string,
  options: OpenWebRTCSessionOptions = {},
): Promise<HostChannelSession> {
  if (typeof RTCPeerConnection === "undefined") {
    throw new Error("RTCPeerConnection is not available in this runtime");
  }

  const pc = new RTCPeerConnection({
    iceServers: options.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }],
  });

  let state: ChannelConnectionState = "connecting";
  let currentStream: MediaStream | null = null;
  const dataListeners = new Set<ChannelDataListener>();
  const stateListeners = new Set<ChannelStateListener>();
  const mediaListeners = new Set<ChannelMediaStreamListener>();
  const stats: ChannelStats = {
    messagesIn: 0,
    messagesOut: 0,
    videoFramesTransferred: 0,
  };

  const setState = (next: ChannelConnectionState, err?: string) => {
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

  const bindDataChannel = (channel: RTCDataChannel) => {
    channel.onopen = () => {
      while (pendingQueue.length > 0 && channel.readyState === "open") {
        const next = pendingQueue.shift();
        if (next) channel.send(next);
      }
    };
    channel.onmessage = (ev) => {
      try {
        const parsed = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
        const timestamp = Date.now();
        stats.messagesIn += 1;
        stats.lastMessageAt = timestamp;
        for (const cb of dataListeners) cb(parsed, { timestamp, sender: "server" });
      } catch (err) {
        console.error("[ext-channels] WebRTC DataChannel parse error:", err);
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

  const opened = await openChannel(client, {
    channelId,
    transport: "webrtc",
    params: options.params,
    offerSdp: localSdp,
    dataChannelLabel: label,
  });

  if (opened.transport !== "webrtc") {
    pc.close();
    throw new Error(`Expected webrtc channel response, received ${opened.transport}`);
  }

  await pc.setRemoteDescription({
    type: "answer",
    sdp: opened.answerSdp,
  });

  const session: HostChannelSession = {
    sessionId: opened.sessionId,
    channelId: opened.channelId,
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
        await closeChannel(client, opened.sessionId);
      } catch {}
    },
  };

  return session;
}
