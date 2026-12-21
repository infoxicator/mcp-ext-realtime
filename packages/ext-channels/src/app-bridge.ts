import type { HostChannelSession } from "./client.js";
import {
  isChannelBridgeMessage,
  type AppToHostChannelMessage,
  type ChannelConnectionState,
  type ChannelStats,
  type ChannelTransport,
  type HostToAppChannelMessage,
} from "./protocol.js";

// ============================================================================
// Host-Side Relay: HostChannelSession <-> Sandboxed MCP App Iframe
// ============================================================================

export interface IframeChannelRelayOptions {
  targetWindow: Window;
  targetOrigin: string;
  session: HostChannelSession;
  /** Target FPS for transferring WebRTC video frames as zero-copy ImageBitmaps (default: 24). */
  videoFps?: number;
  /** Called whenever the human inside the iframe sends a payload onto the channel. */
  onHumanSend?: (payload: unknown) => void;
  /** Called when the iframe reports the result of its CSP exfiltration self-test. */
  onCspTestResult?: (result: Extract<AppToHostChannelMessage, { type: "channel/csp-test-result" }>) => void;
}

export class IframeChannelRelay {
  private readonly targetWindow: Window;
  private readonly targetOrigin: string;
  private readonly session: HostChannelSession;
  private readonly videoFps: number;
  private readonly onHumanSend?: (payload: unknown) => void;
  private readonly onCspTestResult?: (
    result: Extract<AppToHostChannelMessage, { type: "channel/csp-test-result" }>,
  ) => void;

  private readonly unsubs: Array<() => void> = [];
  private videoEl: HTMLVideoElement | null = null;
  private frameTimer: ReturnType<typeof setInterval> | null = null;
  private frameSeq = 0;
  private capturingFrame = false;
  private disposed = false;

  constructor(options: IframeChannelRelayOptions) {
    this.targetWindow = options.targetWindow;
    this.targetOrigin = options.targetOrigin;
    this.session = options.session;
    this.videoFps = options.videoFps ?? 24;
    this.onHumanSend = options.onHumanSend;
    this.onCspTestResult = options.onCspTestResult;

    const onWindowMessage = (event: MessageEvent) => {
      if (event.source !== this.targetWindow) return;
      if (!isChannelBridgeMessage(event.data)) return;

      const msg = event.data as AppToHostChannelMessage;
      if (msg.type === "channel/ready") {
        this.postAttach();
      } else if (msg.type === "channel/send") {
        if (msg.sessionId === this.session.sessionId || !msg.sessionId) {
          this.session.send(msg.payload, "human");
          this.onHumanSend?.(msg.payload);
        }
      } else if (msg.type === "channel/csp-test-result") {
        this.onCspTestResult?.(msg);
      }
    };

    window.addEventListener("message", onWindowMessage);
    this.unsubs.push(() => window.removeEventListener("message", onWindowMessage));

    this.unsubs.push(
      this.session.onData((payload, meta) => {
        this.post({
          __mcpChannel: true,
          type: "channel/data",
          sessionId: this.session.sessionId,
          payload,
          isBinary: meta.isBinary,
          sender: meta.sender,
          timestamp: meta.timestamp,
        });
      }),
    );

    this.unsubs.push(
      this.session.onStateChange((state, error) => {
        this.post({
          __mcpChannel: true,
          type: "channel/state",
          sessionId: this.session.sessionId,
          state,
          stats: this.getRelayStats(),
          error,
        });
      }),
    );

    this.unsubs.push(
      this.session.onMediaStream((stream) => {
        this.startVideoFramePump(stream);
      }),
    );

    // Send initial attachment immediately (and again if iframe posts `channel/ready`)
    this.postAttach();
  }

  private getRelayStats(): ChannelStats {
    return {
      ...this.session.getStats(),
      videoFramesTransferred: this.frameSeq,
      fps: this.frameTimer ? this.videoFps : undefined,
    };
  }

  private post(message: HostToAppChannelMessage, transfer?: Transferable[]): void {
    if (this.disposed) return;
    try {
      if (transfer && transfer.length > 0) {
        this.targetWindow.postMessage(message, this.targetOrigin, transfer);
      } else {
        this.targetWindow.postMessage(message, this.targetOrigin);
      }
    } catch {
      // Iframe may have navigated or closed
    }
  }

  private postAttach(): void {
    this.post({
      __mcpChannel: true,
      type: "channel/attached",
      sessionId: this.session.sessionId,
      channelId: this.session.channelId,
      transport: this.session.transport,
      meta: this.session.meta,
    });
    this.post({
      __mcpChannel: true,
      type: "channel/state",
      sessionId: this.session.sessionId,
      state: this.session.state,
      stats: this.getRelayStats(),
    });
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
            __mcpChannel: true,
            type: "channel/video-frame",
            sessionId: this.session.sessionId,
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
// Iframe-Side Client (runs inside sandboxed SEP-1865 MCP Apps with connect-src 'none')
// ============================================================================

export interface AppChannelAttachedInfo {
  sessionId: string;
  channelId: string;
  transport: ChannelTransport;
  meta?: Record<string, unknown>;
}

export interface AppChannelVideoFrame {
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

export class AppChannelClient {
  private attached: AppChannelAttachedInfo | null = null;
  private state: ChannelConnectionState = "idle";
  private readonly attachListeners = new Set<(info: AppChannelAttachedInfo) => void>();
  private readonly stateListeners = new Set<(state: ChannelConnectionState, error?: string) => void>();
  private readonly dataListeners = new Set<
    (
      payload: unknown,
      meta: { sender: "server" | "model" | "host"; timestamp: number; isBinary?: boolean },
    ) => void
  >();
  private readonly frameListeners = new Set<(frame: AppChannelVideoFrame) => void>();
  private readonly boundHandler: (ev: MessageEvent) => void;

  constructor() {
    this.boundHandler = (ev: MessageEvent) => {
      if (!isChannelBridgeMessage(ev.data)) return;
      const msg = ev.data as HostToAppChannelMessage;

      if (msg.type === "channel/attached") {
        this.attached = {
          sessionId: msg.sessionId,
          channelId: msg.channelId,
          transport: msg.transport,
          meta: msg.meta,
        };
        for (const cb of this.attachListeners) cb(this.attached);
      } else if (msg.type === "channel/state") {
        this.state = msg.state;
        for (const cb of this.stateListeners) cb(msg.state, msg.error);
      } else if (msg.type === "channel/data") {
        for (const cb of this.dataListeners) {
          cb(msg.payload, { sender: msg.sender, timestamp: msg.timestamp, isBinary: msg.isBinary });
        }
      } else if (msg.type === "channel/video-frame") {
        if (this.frameListeners.size === 0) {
          msg.frame.close();
          return;
        }
        for (const cb of this.frameListeners) {
          cb({
            frame: msg.frame,
            width: msg.width,
            height: msg.height,
            seq: msg.seq,
            timestamp: msg.timestamp,
          });
        }
      }
    };

    window.addEventListener("message", this.boundHandler);
    this.notifyReady();
  }

  get info(): AppChannelAttachedInfo | null {
    return this.attached;
  }

  get connectionState(): ChannelConnectionState {
    return this.state;
  }

  notifyReady(): void {
    const msg: AppToHostChannelMessage = { __mcpChannel: true, type: "channel/ready" };
    window.parent.postMessage(msg, "*");
  }

  send(payload: unknown): void {
    const msg: AppToHostChannelMessage = {
      __mcpChannel: true,
      type: "channel/send",
      sessionId: this.attached?.sessionId ?? "",
      payload,
    };
    window.parent.postMessage(msg, "*");
  }

  onAttach(cb: (info: AppChannelAttachedInfo) => void): () => void {
    this.attachListeners.add(cb);
    if (this.attached) cb(this.attached);
    return () => this.attachListeners.delete(cb);
  }

  onStateChange(cb: (state: ChannelConnectionState, error?: string) => void): () => void {
    this.stateListeners.add(cb);
    cb(this.state);
    return () => this.stateListeners.delete(cb);
  }

  onData(
    cb: (
      payload: unknown,
      meta: { sender: "server" | "model" | "host"; timestamp: number; isBinary?: boolean },
    ) => void,
  ): () => void {
    this.dataListeners.add(cb);
    return () => this.dataListeners.delete(cb);
  }

  onVideoFrame(cb: (frame: AppChannelVideoFrame) => void): () => void {
    this.frameListeners.add(cb);
    return () => this.frameListeners.delete(cb);
  }

  /**
   * Attempts direct `fetch()` and `new WebSocket()` from inside the sandboxed MCP App iframe.
   * Under `connect-src 'none'`, BOTH must fail — proving the iframe holds zero network access or credentials.
   */
  async runCspExfilTest(
    httpTarget = "http://localhost:8080/api/servers",
    wsTarget = "ws://localhost:3101/channel/ws",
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

    const report: AppToHostChannelMessage = {
      __mcpChannel: true,
      type: "channel/csp-test-result",
      ...result,
      timestamp: Date.now(),
    };
    window.parent.postMessage(report, "*");

    return result;
  }

  dispose(): void {
    window.removeEventListener("message", this.boundHandler);
    this.attachListeners.clear();
    this.stateListeners.clear();
    this.dataListeners.clear();
    this.frameListeners.clear();
  }
}
