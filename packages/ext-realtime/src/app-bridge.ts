import type { RealtimeConnection } from "./client.js";
import { Listeners } from "./listeners.js";
import {
  isRealtimeBridgeMessage, type EndReason, type HostToViewMessage, type RealtimeConnectionState, type RealtimeProfile,
  type ViewToHostMessage,
} from "./protocol.js";

// ============================================================================
// Host side: passes app and binary messages between a connection and the sandboxed view
// ============================================================================

export interface RealtimeAppRelayOptions {
  targetWindow: Window;
  targetOrigin: string;
  connection: RealtimeConnection;
  /** Target FPS for transferring WebRTC video frames as zero-copy ImageBitmaps (default: 24). */
  videoFps?: number;
  /** Called with each payload the view sends. It was already passed to the server. */
  onAppSend?: (payload: unknown) => void;
  /** Called when the iframe reports the result of its CSP exfiltration self-test. */
  onCspTestResult?: (result: Extract<ViewToHostMessage, { type: "realtime/csp-test-result" }>) => void;
}

export class RealtimeAppRelay {
  private readonly targetWindow: Window;
  private readonly targetOrigin: string;
  private readonly connection: RealtimeConnection;
  private readonly videoFps: number;
  private readonly unsubs: Array<() => void> = [];
  private videoEl: HTMLVideoElement | null = null;
  private frameTimer: ReturnType<typeof setInterval> | null = null;
  private frameSeq = 0;
  private capturingFrame = false;
  private disposed = false;

  constructor(options: RealtimeAppRelayOptions) {
    const { connection } = options;
    const { connectionId } = connection;
    this.targetWindow = options.targetWindow;
    this.targetOrigin = options.targetOrigin;
    this.connection = connection;
    this.videoFps = options.videoFps ?? 24;

    const onWindowMessage = (event: MessageEvent) => {
      if (event.source !== this.targetWindow || !isRealtimeBridgeMessage(event.data)) return;
      const message = event.data as ViewToHostMessage;
      if (message.type === "realtime/ready") this.postAttach();
      else if (message.type === "realtime/csp-test-result") options.onCspTestResult?.(message);
      else if (message.connectionId !== connectionId) return;
      else if (message.type === "realtime/binary") connection.sendBinary(message.data);
      else if (message.type === "realtime/app") {
        connection.sendApp(message.payload);
        options.onAppSend?.(message.payload);
      }
    };
    window.addEventListener("message", onWindowMessage);
    this.unsubs.push(
      () => window.removeEventListener("message", onWindowMessage),
      connection.onApp((payload) => this.post({ __mcpRealtime: true, type: "realtime/app", connectionId, payload })),
      connection.onBinary((data) => this.post({ __mcpRealtime: true, type: "realtime/binary", connectionId, data })),
      connection.onStateChange(() => this.postState()),
      connection.onMediaStream((stream) => this.startVideoFramePump(stream)),
    );
    // Send the attachment now, and again if the view posts `realtime/ready`.
    this.postAttach();
  }

  private post(message: HostToViewMessage, transfer: Transferable[] = []): void {
    if (this.disposed) return;
    try {
      this.targetWindow.postMessage(message, this.targetOrigin, transfer);
    } catch {
      // Iframe may have navigated or closed
    }
  }

  private postState(): void {
    const { connectionId, state, ended } = this.connection;
    this.post({ __mcpRealtime: true, type: "realtime/state", connectionId, state, ended });
  }

  private postAttach(): void {
    const { connectionId, sourceId, profile } = this.connection;
    this.post({ __mcpRealtime: true, type: "realtime/attached", connectionId, sourceId, profile });
    this.postState();
  }

  private startVideoFramePump(stream: MediaStream): void {
    this.stopVideoFramePump();
    if (stream.getVideoTracks().length === 0) return;

    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    video.play().catch(() => {});
    this.videoEl = video;

    const intervalMs = Math.max(16, Math.round(1000 / this.videoFps));
    this.frameTimer = setInterval(async () => {
      if (this.disposed || this.capturingFrame) return;
      if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;
      this.capturingFrame = true;
      try {
        const bitmap = await createImageBitmap(video);
        this.frameSeq += 1;
        this.post(
          {
            __mcpRealtime: true,
            type: "realtime/video-frame",
            connectionId: this.connection.connectionId,
            frame: bitmap,
            width: bitmap.width,
            height: bitmap.height,
            seq: this.frameSeq,
            timestamp: Date.now(),
          },
          [bitmap],
        );
      } catch {
        // Ignore transient decode frame errors
      } finally {
        this.capturingFrame = false;
      }
    }, intervalMs);
  }

  private stopVideoFramePump(): void {
    if (this.frameTimer) {
      clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      this.videoEl = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopVideoFramePump();
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
  }
}

// ============================================================================
// View side (runs inside sandboxed SEP-1865 MCP Apps with connect-src 'none')
// ============================================================================

export interface RealtimeAppInfo {
  connectionId: string;
  sourceId: string;
  profile: RealtimeProfile;
}

export interface RealtimeVideoFrame {
  frame: ImageBitmap;
  width: number;
  height: number;
  seq: number;
  timestamp: number;
}

export interface CspExfilTestResult {
  blocked: boolean;
  fetchBlocked: boolean;
  wsBlocked: boolean;
  detail: string;
}

/** "idle" until the host attaches a connection. */
export type RealtimeAppState = "idle" | RealtimeConnectionState;

export class RealtimeAppClient {
  private attached: RealtimeAppInfo | null = null;
  private state: RealtimeAppState = "idle";
  private ended?: EndReason;
  private readonly attaches = new Listeners<RealtimeAppInfo>();
  private readonly states = new Listeners<{ state: RealtimeAppState; ended?: EndReason }>();
  private readonly app = new Listeners<unknown>();
  private readonly binary = new Listeners<Uint8Array>();
  private readonly frames = new Listeners<RealtimeVideoFrame>();
  private readonly boundHandler: (ev: MessageEvent) => void;

  constructor() {
    this.boundHandler = (ev: MessageEvent) => {
      if (!isRealtimeBridgeMessage(ev.data)) return;
      const msg = ev.data as HostToViewMessage;
      if (msg.type === "realtime/attached") {
        this.attached = { connectionId: msg.connectionId, sourceId: msg.sourceId, profile: msg.profile };
        this.attaches.emit(this.attached);
      } else if (msg.type === "realtime/state") {
        this.state = msg.state;
        this.ended = msg.ended;
        this.states.emit({ state: msg.state, ended: msg.ended });
      } else if (msg.type === "realtime/app") {
        this.app.emit(msg.payload);
      } else if (msg.type === "realtime/binary") {
        this.binary.emit(msg.data);
      } else if (msg.type === "realtime/video-frame") {
        if (this.frames.size === 0) msg.frame.close();
        else this.frames.emit(msg);
      }
    };

    window.addEventListener("message", this.boundHandler);
    window.parent.postMessage({ __mcpRealtime: true, type: "realtime/ready" } satisfies ViewToHostMessage, "*");
  }

  get info(): RealtimeAppInfo | null {
    return this.attached;
  }

  get connectionState(): RealtimeAppState {
    return this.state;
  }

  /** Send the user's input to the server. Dropped until the host attaches a connection. */
  sendApp(payload: unknown): void {
    if (!this.attached) return;
    const message: ViewToHostMessage = {
      __mcpRealtime: true, type: "realtime/app", connectionId: this.attached.connectionId, payload,
    };
    window.parent.postMessage(message, "*");
  }

  sendBinary(data: Uint8Array): void {
    if (!this.attached) return;
    const message: ViewToHostMessage = {
      __mcpRealtime: true, type: "realtime/binary", connectionId: this.attached.connectionId, data,
    };
    window.parent.postMessage(message, "*");
  }

  /** Also runs at once if a connection is already attached. */
  onAttach(listener: (info: RealtimeAppInfo) => void): () => void {
    const remove = this.attaches.add(listener);
    if (this.attached) listener(this.attached);
    return remove;
  }

  /** Also runs at once with the current state. */
  onStateChange(listener: (state: RealtimeAppState, ended?: EndReason) => void): () => void {
    const remove = this.states.add(({ state, ended }) => listener(state, ended));
    listener(this.state, this.ended);
    return remove;
  }

  onApp(listener: (payload: unknown) => void): () => void {
    return this.app.add(listener);
  }

  onBinary(listener: (bytes: Uint8Array) => void): () => void {
    return this.binary.add(listener);
  }

  onVideoFrame(listener: (frame: RealtimeVideoFrame) => void): () => void {
    return this.frames.add(listener);
  }

  /**
   * Attempts direct `fetch()` and `new WebSocket()` from inside the sandboxed MCP App iframe.
   * Under `connect-src 'none'`, BOTH must fail — proving the iframe holds zero network access or credentials.
   */
  async runCspExfilTest(
    httpTarget = "http://localhost:8080/api/servers",
    wsTarget = "ws://localhost:3101/realtime/ws",
  ): Promise<CspExfilTestResult> {
    let fetchBlocked = false;
    let wsBlocked = false;
    const notes: string[] = [];

    try {
      await fetch(httpTarget);
      notes.push("fetch() unexpectedly succeeded");
    } catch (err) {
      fetchBlocked = true;
      notes.push(`fetch() blocked: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(wsTarget);
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error("WebSocket blocked or timed out"));
        }, 1200);
        ws.onopen = () => {
          clearTimeout(timer);
          ws.close();
          resolve();
        };
        ws.onerror = () => {
          clearTimeout(timer);
          reject(new Error("WebSocket error (CSP blocked)"));
        };
      });
      notes.push("WebSocket unexpectedly opened");
    } catch (err) {
      wsBlocked = true;
      notes.push(`WebSocket blocked: ${err instanceof Error ? err.message : String(err)}`);
    }

    const result: CspExfilTestResult = {
      blocked: fetchBlocked && wsBlocked,
      fetchBlocked,
      wsBlocked,
      detail: notes.join(" | "),
    };

    const report: ViewToHostMessage = {
      __mcpRealtime: true,
      type: "realtime/csp-test-result",
      ...result,
      timestamp: Date.now(),
    };
    window.parent.postMessage(report, "*");

    return result;
  }

  dispose(): void {
    window.removeEventListener("message", this.boundHandler);
    for (const listeners of [this.attaches, this.states, this.app, this.binary, this.frames]) listeners.clear();
  }
}
