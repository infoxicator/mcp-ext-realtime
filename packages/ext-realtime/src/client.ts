import type { Client, ClientExtension } from "@modelcontextprotocol/client";
import { Listeners } from "./listeners.js";
import {
  DATA_CHANNEL_LABEL, REALTIME_EXTENSION_ID, REALTIME_METHODS, RealtimeCloseResultSchema, RealtimeListResultSchema,
  RealtimeOpenResultSchema, ServerMessageSchema, TICKET_PROTOCOL_PREFIX, WEBSOCKET_PROTOCOL,
  type EndReason, type Observation, type RealtimeConnectionState, type RealtimeOpenParams, type RealtimeOpenResult,
  type RealtimeProfile, type RealtimeSource,
} from "./protocol.js";

export { getRealtimeReference } from "./protocol.js";

export function createRealtimeClientExtension(): ClientExtension {
  return { id: REALTIME_EXTENSION_ID, setup: (ctx) => ctx.capability({}) };
}

export async function listSources(client: Client): Promise<RealtimeSource[]> {
  return (await client.request({ method: REALTIME_METHODS.LIST, params: {} }, RealtimeListResultSchema)).sources;
}

/** The bare request. Hosts normally use `connectSource`. */
export function openSource(client: Client, params: RealtimeOpenParams, signal?: AbortSignal): Promise<RealtimeOpenResult> {
  return client.request({ method: REALTIME_METHODS.OPEN, params }, RealtimeOpenResultSchema, { signal });
}

/** Only for a connection that cannot be closed normally. */
export async function closeConnection(client: Client, connectionId: string): Promise<void> {
  await client.request({ method: REALTIME_METHODS.CLOSE, params: { connectionId } }, RealtimeCloseResultSchema);
}

/** A connection the host owns, the same for both profiles. */
export interface RealtimeConnection {
  readonly connectionId: string;
  readonly sourceId: string;
  readonly profile: RealtimeProfile;
  /** The server ends the connection then. Connect again to continue. */
  readonly authorizedUntil?: Date;
  readonly state: RealtimeConnectionState;
  /** Why the server ended the connection, if it said. */
  readonly ended?: EndReason;
  /** The latest observation. Older ones are not kept. Give it to the model as untrusted content. */
  readonly observation?: Observation;
  /** All audio and video from the server, or null before any arrived. */
  readonly mediaStream: MediaStream | null;
  /** Pass the user's input from the view to the server. */
  sendApp(payload: unknown): void;
  sendBinary(bytes: Uint8Array): void;
  /** Each returns a function that removes the listener. */
  onObservation(listener: (observation: Observation) => void): () => void;
  onApp(listener: (payload: unknown) => void): () => void;
  onBinary(listener: (bytes: Uint8Array) => void): () => void;
  onStateChange(listener: (state: RealtimeConnectionState) => void): () => void;
  /** Also runs at once if media already arrived. */
  onMediaStream(listener: (stream: MediaStream) => void): () => void;
  getStats(): { messagesIn: number; messagesOut: number };
  close(): Promise<void>;
}

type WebSocketConstructor = new (url: string, protocols: string[]) => WebSocket;

export interface ConnectSourceOptions {
  params?: Record<string, unknown>;
  /** Default: the source's first profile. */
  profile?: RealtimeProfile;
  /**
   * Microphone or camera tracks to send, for a source that accepts them. Nothing is sent without one,
   * so get the user's explicit consent before passing it. The caller stops the tracks.
   */
  tracks?: MediaStreamTrack[];
  /** Use "relay" to keep network addresses from the server. */
  iceTransportPolicy?: RTCIceTransportPolicy;
  signal?: AbortSignal;
  /** For runtimes without these globals, such as `ws` and `werift` in Node. */
  WebSocket?: WebSocketConstructor;
  createPeer?: (config: RTCConfiguration) => RTCPeerConnection;
}

const CONNECT_TIMEOUT_MS = 20_000;
const ICE_GATHERING_TIMEOUT_MS = 1_200;

class HostConnection implements RealtimeConnection {
  state: RealtimeConnectionState = "open";
  ended?: EndReason;
  observation?: Observation;
  mediaStream: MediaStream | null = null;
  readonly sourceId: string;
  readonly connectionId: string;
  readonly profile: RealtimeProfile;
  readonly authorizedUntil?: Date;
  private readonly observations = new Listeners<Observation>();
  private readonly app = new Listeners<unknown>();
  private readonly binary = new Listeners<Uint8Array>();
  private readonly states = new Listeners<RealtimeConnectionState>();
  private readonly media = new Listeners<MediaStream>();
  private readonly stats = { messagesIn: 0, messagesOut: 0 };

  constructor(
    sourceId: string,
    opened: RealtimeOpenResult,
    private readonly link: { send(data: string | Uint8Array): void; close(): void | Promise<void> },
  ) {
    this.sourceId = sourceId;
    this.connectionId = opened.connectionId;
    this.profile = opened.profile;
    if (opened.authorizedUntil) this.authorizedUntil = new Date(opened.authorizedUntil);
  }

  receive(data: string | Uint8Array) {
    if (this.state === "closed") return;
    this.stats.messagesIn += 1;
    if (typeof data !== "string") return this.binary.emit(data);
    let message;
    try {
      message = ServerMessageSchema.parse(JSON.parse(data));
    } catch {
      console.warn(`[ext-realtime] Ignored an invalid message from ${this.sourceId}.`);
      return;
    }
    if (message.kind === "app") return this.app.emit(message.payload);
    if (message.kind === "ended") {
      this.ended = message.reason;
      void this.close();
    } else if (!this.observation || message.seq > this.observation.seq) {
      this.observation = message;
      this.observations.emit(message);
    }
  }

  addMedia(stream: MediaStream) {
    this.mediaStream = stream;
    this.media.emit(stream);
  }

  private send(data: string | Uint8Array) {
    if (this.state === "closed") return;
    this.link.send(data);
    this.stats.messagesOut += 1;
  }

  sendApp(payload: unknown) {
    this.send(JSON.stringify({ kind: "app", payload }));
  }

  sendBinary(bytes: Uint8Array) {
    this.send(bytes);
  }

  onObservation(listener: (observation: Observation) => void) { return this.observations.add(listener); }
  onApp(listener: (payload: unknown) => void) { return this.app.add(listener); }
  onBinary(listener: (bytes: Uint8Array) => void) { return this.binary.add(listener); }
  onStateChange(listener: (state: RealtimeConnectionState) => void) { return this.states.add(listener); }
  onMediaStream(listener: (stream: MediaStream) => void) {
    const remove = this.media.add(listener);
    if (this.mediaStream) listener(this.mediaStream);
    return remove;
  }

  getStats() {
    return { ...this.stats };
  }

  async close() {
    if (this.state === "closed") return;
    this.state = "closed";
    this.states.emit("closed");
    await this.link.close();
  }
}

/** Opens a source and resolves once messages can flow. Rejects if that fails. */
export async function connectSource(
  client: Client,
  source: RealtimeSource,
  options: ConnectSourceOptions = {},
): Promise<RealtimeConnection> {
  const profile = options.profile ?? source.profiles[0];
  const connect = profile === "webrtc" ? connectWebRtc : connectWebSocket;
  options.signal?.throwIfAborted();

  // Hold early messages, and a close that follows them, until the caller had a chance to add listeners.
  let held: Array<() => void> | undefined = [];
  const connection = await connect(client, source, options, (event) => held ? held.push(event) : event());
  setTimeout(() => {
    const events = held!;
    held = undefined;
    for (const event of events) event();
  }, 0);
  return connection;
}

/** Waits for `start` to call `resolve`, but not forever. */
function whenOpen(options: ConnectSourceOptions, start: (resolve: () => void, reject: (error: Error) => void) => void) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("The realtime connection timed out.")), CONNECT_TIMEOUT_MS);
    const onAbort = () => finish(options.signal!.reason as Error);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    start(finish, finish);
  });
}

type Deliver = (event: () => void) => void;

/** Text stays text. Anything else is bytes: ArrayBuffer in browsers, Buffer in `werift`. */
function toMessage(data: unknown): string | Uint8Array {
  return typeof data === "string" ? data : data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data as ArrayBuffer);
}

async function connectWebSocket(client: Client, source: RealtimeSource, options: ConnectSourceOptions, deliver: Deliver) {
  const WebSocketImpl = options.WebSocket ?? globalThis.WebSocket as WebSocketConstructor | undefined;
  if (!WebSocketImpl) throw new Error("No WebSocket implementation is available in this runtime.");
  const opened = await openSource(client, { sourceId: source.id, profile: "websocket", params: options.params }, options.signal);
  if (opened.profile !== "websocket") throw new Error("The server opened a different profile.");

  const socket = new WebSocketImpl(opened.url, [WEBSOCKET_PROTOCOL, `${TICKET_PROTOCOL_PREFIX}${opened.ticket}`]);
  socket.binaryType = "arraybuffer";
  const connection = new HostConnection(source.id, opened, {
    send: (data) => socket.send(data as Uint8Array<ArrayBuffer>),
    close: () => socket.close(1000),
  });
  socket.addEventListener("message", ({ data }) => deliver(() => connection.receive(toMessage(data))));
  try {
    await whenOpen(options, (resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("close", () => {
        reject(new Error("The WebSocket connection failed."));
        deliver(() => void connection.close());
      });
      socket.addEventListener("error", () => reject(new Error("The WebSocket connection failed.")));
    });
  } catch (error) {
    socket.close();
    void closeConnection(client, opened.connectionId).catch(() => {});
    throw error;
  }
  return connection;
}

/** One transceiver per track the source declares. Offers to send only what the caller passed. */
function addMedia(peer: RTCPeerConnection, source: RealtimeSource, tracks: MediaStreamTrack[]) {
  for (const kind of ["audio", "video"] as const) {
    const count = (direction: string) =>
      source.media?.filter((media) => media.kind === kind && media.direction === direction).length ?? 0;
    const outgoing = tracks.filter((track) => track.kind === kind);
    const incoming = count("server-to-host");
    if (outgoing.length > count("host-to-server")) throw new Error(`Source "${source.id}" does not accept this ${kind}.`);
    for (let index = 0; index < Math.max(incoming, outgoing.length); index++) {
      const track = outgoing[index];
      peer.addTransceiver(track ?? kind, {
        direction: !track ? "recvonly" : index < incoming ? "sendrecv" : "sendonly",
      });
    }
  }
}

async function connectWebRtc(client: Client, source: RealtimeSource, options: ConnectSourceOptions, deliver: Deliver) {
  if (!options.createPeer && typeof RTCPeerConnection === "undefined") {
    throw new Error("No RTCPeerConnection implementation is available in this runtime.");
  }
  const config: RTCConfiguration = { iceServers: source.iceServers ?? [], iceTransportPolicy: options.iceTransportPolicy ?? "all" };
  const peer = options.createPeer?.(config) ?? new RTCPeerConnection(config);
  let connection: HostConnection | undefined;
  let stream: MediaStream | undefined;
  try {
    addMedia(peer, source, options.tracks ?? []);
    const dataChannel = peer.createDataChannel(DATA_CHANNEL_LABEL);
    dataChannel.binaryType = "arraybuffer";
    dataChannel.onmessage = ({ data }) => deliver(() => connection!.receive(toMessage(data)));
    peer.ontrack = ({ track, streams }) => {
      // Servers may put each track in its own stream, but listeners get one with everything.
      if (typeof MediaStream === "undefined") stream ??= streams[0];
      else (stream ??= new MediaStream()).addTrack(track);
      if (stream) connection?.addMedia(stream);
    };

    await peer.setLocalDescription(await peer.createOffer());
    await gatherCandidates(peer);
    options.signal?.throwIfAborted();
    const opened = await openSource(client, {
      sourceId: source.id, profile: "webrtc", offer: peer.localDescription!.sdp, params: options.params,
    }, options.signal);
    if (opened.profile !== "webrtc") throw new Error("The server opened a different profile.");

    const opening = connection = new HostConnection(source.id, opened, {
      // Older type definitions of `werift` accept only a Buffer.
      send: (data) => dataChannel.send((typeof data === "string" || typeof Buffer === "undefined" ? data : Buffer.from(data)) as string),
      async close() {
        // Stop the microphone and camera first, then let the server see an orderly close.
        for (const sender of peer.getSenders()) void sender.replaceTrack(null).catch(() => {});
        if (dataChannel.readyState === "open") {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 500);
            dataChannel.onclose = () => { clearTimeout(timer); resolve(); };
            dataChannel.close();
          });
        }
        peer.close();
      },
    });
    await whenOpen(options, (resolve, reject) => {
      const closed = () => {
        reject(new Error("The WebRTC connection failed."));
        deliver(() => void opening.close());
      };
      dataChannel.onopen = () => resolve();
      dataChannel.onclose = closed;
      peer.onconnectionstatechange = () => {
        if (["disconnected", "failed", "closed"].includes(peer.connectionState)) closed();
      };
      peer.setRemoteDescription({ type: "answer", sdp: opened.answer }).catch(reject);
    });
    if (stream) opening.addMedia(stream);
    return opening;
  } catch (error) {
    peer.close();
    if (connection) void closeConnection(client, connection.connectionId).catch(() => {});
    throw error;
  }
}

async function gatherCandidates(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (peer.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, ICE_GATHERING_TIMEOUT_MS);
    peer.addEventListener("icegatheringstatechange", onChange);
  });
}
