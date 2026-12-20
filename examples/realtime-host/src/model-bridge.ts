import type { HostChannelSession } from "@mcp-realtime/ext-channels/client";

export type ModelProviderKind = "mock-astra" | "openai-astra-webrtc" | "gemini-live";

export interface ModelFeedEntry {
  id: string;
  timestamp: number;
  role: "user" | "model" | "system" | "action";
  provider: ModelProviderKind;
  text: string;
  meta?: unknown;
}

export interface ModelBridgeCallbacks {
  onEntry: (entry: ModelFeedEntry) => void;
  onStatusChange: (status: string) => void;
}

/**
 * Captures a single JPEG frame (base64, without data: prefix) from a live MediaStream.
 */
export async function captureFrameJpegBase64(stream: MediaStream): Promise<string | null> {
  if (stream.getVideoTracks().length === 0) return null;
  const video = document.createElement("video");
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play().catch(() => {});

  const deadline = Date.now() + 1500;
  while ((video.readyState < 2 || video.videoWidth === 0) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 60));
  }
  if (video.videoWidth === 0 || video.videoHeight === 0) {
    video.srcObject = null;
    return null;
  }

  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 640 / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  video.srcObject = null;

  const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
  return dataUrl.split(",")[1] ?? null;
}

/**
 * Host-side Live Multimodal Model Bridge.
 *
 * Consumes the exact same Host-Owned `HostChannelSession` concurrently with the sandboxed MCP App iframe:
 * - Zero-Key Mock Astra: instant local multimodal/collab/ops watcher so every demo works out of the box.
 * - GPT-6.3 Astra WebRTC: patches the remote camera's `MediaStreamTrack` directly into an OpenAI WebRTC PeerConnection.
 * - Gemini Live / Vision: streams 1fps JPEG frames from the remote WebRTC track to `/api/gemini/describe`.
 */
export class LiveModelBridge {
  private provider: ModelProviderKind = "mock-astra";
  private apiKey = "";
  private session: HostChannelSession | null = null;
  private unsubs: Array<() => void> = [];
  private astraPc: RTCPeerConnection | null = null;
  private astraDc: RTCDataChannel | null = null;
  private astraAudioEl: HTMLAudioElement | null = null;
  private geminiTimer: ReturnType<typeof setInterval> | null = null;
  private lastSceneState: Record<string, unknown> | null = null;
  private lastOpsAlertAt = 0;
  private lastCollabReactionAt = 0;
  private autoReact = true;

  constructor(private readonly callbacks: ModelBridgeCallbacks) {}

  configure(options: { provider?: ModelProviderKind; apiKey?: string; autoReact?: boolean }): void {
    if (options.provider) this.provider = options.provider;
    if (options.apiKey !== undefined) this.apiKey = options.apiKey;
    if (options.autoReact !== undefined) this.autoReact = options.autoReact;
  }

  attachSession(session: HostChannelSession): void {
    this.detachSession();
    this.session = session;
    this.lastSceneState = null;

    this.callbacks.onEntry({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      role: "system",
      provider: this.provider,
      text: `Model Bridge attached to host-owned ${session.transport.toUpperCase()} channel "${session.channelId}" (${session.sessionId}). Dual fan-out active.`,
    });

    this.unsubs.push(
      session.onData((payload, meta) => {
        if (meta.sender !== "server") return;
        this.handleChannelPayload(payload);
      }),
    );

    this.unsubs.push(
      session.onMediaStream((stream) => {
        this.callbacks.onEntry({
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          role: "system",
          provider: this.provider,
          text: `Received remote WebRTC MediaStream (${stream.getVideoTracks().length} video, ${stream.getAudioTracks().length} audio track). Ready for direct model fan-out.`,
        });

        if (this.provider === "openai-astra-webrtc") {
          this.connectOpenAIAstraWebRTC(stream).catch((err) => {
            this.callbacks.onEntry({
              id: crypto.randomUUID(),
              timestamp: Date.now(),
              role: "system",
              provider: this.provider,
              text: `GPT-6.3 Astra WebRTC failed (${err instanceof Error ? err.message : String(err)}). You can switch to Mock Astra for instant zero-key demo.`,
            });
          });
        } else if (this.provider === "gemini-live") {
          this.startGeminiFrameLoop(stream);
        } else {
          this.callbacks.onStatusChange("Mock Astra watching remote WebRTC stream");
        }
      }),
    );
  }

  /**
   * Called when the human sends a message from inside the sandboxed MCP App iframe.
   */
  notifyHumanChannelAction(payload: unknown): void {
    if (!this.session || !this.autoReact) return;
    if (this.provider !== "mock-astra") return;
    if (typeof payload !== "object" || payload === null) return;

    const msg = payload as Record<string, any>;

    // Demo 2 (collab-canvas-server): react live to human canvas ops without updateModelContext round-trip!
    if (
      this.session.channelId.includes("canvas") ||
      this.session.channelId.includes("collab") ||
      typeof msg.type === "string" && msg.type.startsWith("shape:")
    ) {
      const now = Date.now();
      if (now - this.lastCollabReactionAt < 650) return;
      if (msg.type === "shape:upsert" || msg.type === "shape:add" || msg.type === "shape:move") {
        this.lastCollabReactionAt = now;
        const shape = msg.shape ?? msg;
        const label = shape?.label || shape?.text || shape?.id || "element";
        this.callbacks.onEntry({
          id: crypto.randomUUID(),
          timestamp: now,
          role: "model",
          provider: this.provider,
          text: `Live channel delta seen (~15ms, 0 updateModelContext round-trips): Human updated "${label}". Moving agent cursor & syncing collaborative review.`,
        });
      }
    }
  }

  private handleChannelPayload(payload: unknown): void {
    if (!this.session || typeof payload !== "object" || payload === null) return;
    const msg = payload as Record<string, any>;

    // Track scene metadata from security-cam-server DataChannel
    if (msg.type === "scene:state" || msg.type === "camera:telemetry" || msg.scene) {
      const prevAlert = this.lastSceneState?.anomaly ?? this.lastSceneState?.alert;
      this.lastSceneState = (msg.scene as Record<string, unknown>) ?? msg;
      const currentAlert = this.lastSceneState?.anomaly ?? this.lastSceneState?.alert;

      if (this.autoReact && currentAlert && currentAlert !== prevAlert) {
        this.callbacks.onEntry({
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          role: "model",
          provider: this.provider,
          text: `[Live Visual Alert] Motion/event detected on "${this.session.channelId}": ${JSON.stringify(currentAlert)}. Sending DataChannel flag acknowledgment.`,
        });
        this.sendModelAction({
          type: "camera:flag",
          actor: "model",
          reason: String(currentAlert),
          timestamp: Date.now(),
        });
      }
      return;
    }

    // Demo 3 (live-ops-server): smart threshold trigger on high-frequency telemetry / process alerts
    if (msg.type === "telemetry:tick" || msg.type === "ops:telemetry" || msg.type === "process:output") {
      const temp = Number(msg.tempC ?? msg.temperature ?? 0);
      const cpu = Number(msg.cpuPercent ?? msg.cpu ?? 0);
      const line = typeof msg.line === "string" ? msg.line : typeof msg.text === "string" ? msg.text : "";
      const breach =
        msg.fault === true ||
        temp >= 88 ||
        cpu >= 92 ||
        /\b(OVERHEAT|CRITICAL|FATAL|PANIC|RUNAWAY)\b/i.test(line);

      if (breach && this.autoReact && Date.now() - this.lastOpsAlertAt > 3000) {
        this.lastOpsAlertAt = Date.now();
        this.callbacks.onEntry({
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          role: "model",
          provider: this.provider,
          text: `Threshold breach detected on "${this.session.channelId}" (${temp ? `temp=${temp.toFixed(1)}°C` : line || "fault"}). Triggering immediate E-STOP / interrupt over host-owned WebSocket!`,
        });
        this.sendModelAction({
          type: msg.type === "process:output" ? "process:interrupt" : "ops:estop",
          actor: "model",
          reason: temp >= 88 ? `Temperature ${temp.toFixed(1)}°C exceeded 88°C` : line || "Fault trigger",
          timestamp: Date.now(),
        });
      }
    }
  }

  sendModelAction(payload: Record<string, unknown>): void {
    if (!this.session) return;
    this.session.send(payload, "model");
    this.session.emitLocal(payload, "model");
    this.callbacks.onEntry({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      role: "action",
      provider: this.provider,
      text: `Model → Channel: ${JSON.stringify(payload)}`,
      meta: payload,
    });
  }

  async sendUserPrompt(prompt: string): Promise<void> {
    this.callbacks.onEntry({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      role: "user",
      provider: this.provider,
      text: prompt,
    });

    if (!this.session) {
      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "model",
        provider: this.provider,
        text: "No realtime channel is open yet. Open a channel on the left (or click the Security Cam quick-launch button above) so the Host can fan the live feed to me.",
      });
      return;
    }

    // Provider 1: GPT-6.3 Astra WebRTC DataChannel prompt
    if (this.provider === "openai-astra-webrtc" && this.astraDc?.readyState === "open") {
      this.astraDc.send(
        JSON.stringify({
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: prompt }],
          },
        }),
      );
      this.astraDc.send(JSON.stringify({ type: "response.create" }));
      return;
    }

    // Provider 2: Gemini Live / Vision frame description via Host backend proxy
    if (this.provider === "gemini-live" && this.session.mediaStream) {
      const frame = await captureFrameJpegBase64(this.session.mediaStream);
      if (frame) {
        const resp = await fetch("/api/gemini/describe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt,
            imageBase64: frame,
            apiKey: this.apiKey || undefined,
          }),
        });
        const data = await resp.json();
        this.callbacks.onEntry({
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          role: "model",
          provider: this.provider,
          text: data.text || data.error || "No response from Gemini",
        });
        return;
      }
    }

    // Provider 3: Zero-Key Local Mock Astra (works immediately on all 3 demos!)
    await this.runMockAstraResponse(prompt);
  }

  private async runMockAstraResponse(prompt: string): Promise<void> {
    if (!this.session) return;
    const lower = prompt.toLowerCase();

    if (this.session.transport === "webrtc") {
      const hasVideo = (this.session.mediaStream?.getVideoTracks().length ?? 0) > 0;
      const scene = this.lastSceneState;
      const sceneSummary = scene
        ? `Live scene metadata: camera="${scene.cameraName ?? scene.cameraId ?? this.session.channelId}", status="${scene.status ?? "active"}", objects=${JSON.stringify(scene.objects ?? scene.entities ?? [])}, anomaly=${JSON.stringify(scene.anomaly ?? "none")}.`
        : `Receiving live WebRTC video track (${hasVideo ? "active" : "negotiating"}) directly via Host dual fan-out.`;

      let extra = "";
      if (lower.includes("pan") || lower.includes("left") || lower.includes("right") || lower.includes("zoom")) {
        const direction = lower.includes("left") ? "left" : lower.includes("right") ? "right" : "zoom_in";
        this.sendModelAction({ type: "ptz:move", actor: "model", direction, timestamp: Date.now() });
        extra = ` I also sent a PTZ "${direction}" command over the Host-owned WebRTC DataChannel.`;
      } else if (lower.includes("spotlight") || lower.includes("light")) {
        this.sendModelAction({ type: "camera:spotlight", actor: "model", enabled: true, timestamp: Date.now() });
        extra = " I toggled the camera spotlight over the WebRTC DataChannel.";
      }

      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "model",
        provider: this.provider,
        text: `[Mock Astra — Live WebRTC Feed] I'm viewing your remote "${this.session.channelId}" feed directly through the Host (iframe stays connect-src 'none'). ${sceneSummary}${extra}`,
      });
      return;
    }

    // WebSocket demos (collab-canvas or live-ops)
    if (lower.includes("stop") || lower.includes("interrupt") || lower.includes("ctrl-c")) {
      this.sendModelAction({ type: "ops:estop", actor: "model", reason: prompt, timestamp: Date.now() });
      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "model",
        provider: this.provider,
        text: `Sent immediate E-STOP / interrupt over host-owned WebSocket channel "${this.session.channelId}".`,
      });
      return;
    }

    if (lower.includes("add") || lower.includes("draw") || lower.includes("node") || lower.includes("diagram")) {
      this.sendModelAction({
        type: "agent:request",
        actor: "model",
        prompt,
        timestamp: Date.now(),
      });
      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "model",
        provider: this.provider,
        text: `Streamed live collaborative edit instruction onto "${this.session.channelId}" — updating the shared board immediately with zero updateModelContext round-trip.`,
      });
      return;
    }

    this.callbacks.onEntry({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      role: "model",
      provider: this.provider,
      text: `[Mock Agent] Connected to host-owned WS channel "${this.session.channelId}". Stats: ${JSON.stringify(this.session.getStats())}.`,
    });
  }

  /**
   * Connects directly to GPT-6.3 Astra / OpenAI Realtime WebRTC by patching the
   * remote MCP camera's incoming `MediaStreamTrack` onto the model's PeerConnection!
   */
  private async connectOpenAIAstraWebRTC(remoteCameraStream: MediaStream): Promise<void> {
    this.cleanupExternalModel();
    this.callbacks.onStatusChange("Negotiating GPT-6.3 Astra WebRTC (patching remote camera track)...");

    const pc = new RTCPeerConnection();
    this.astraPc = pc;

    // Directly patch remote MCP camera video track into GPT-6.3 Astra's PeerConnection!
    for (const track of remoteCameraStream.getVideoTracks()) {
      pc.addTrack(track, remoteCameraStream);
    }

    // Play Astra's spoken audio response
    const audioEl = document.createElement("audio");
    audioEl.autoplay = true;
    this.astraAudioEl = audioEl;
    pc.ontrack = (ev) => {
      audioEl.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
    };

    const dc = pc.createDataChannel("oai-events");
    this.astraDc = dc;
    dc.onopen = () => {
      this.callbacks.onStatusChange("GPT-6.3 Astra WebRTC LIVE (remote camera track patched!)");
      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "system",
        provider: "openai-astra-webrtc",
        text: "GPT-6.3 Astra WebRTC session connected! Remote MCP camera track is streaming directly to Astra.",
      });
    };
    dc.onmessage = (ev) => {
      try {
        const event = JSON.parse(ev.data);
        if (event.type === "response.text.done" || event.type === "response.audio_transcript.done") {
          this.callbacks.onEntry({
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            role: "model",
            provider: "openai-astra-webrtc",
            text: event.text || event.transcript || JSON.stringify(event),
          });
        }
      } catch {}
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const response = await fetch("/api/v1/live/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sdp: pc.localDescription?.sdp,
        model: "gpt-6.3-astra",
        apiKey: this.apiKey || undefined,
      }),
    });
    const data = await response.json();
    if (!response.ok || !data.sdp) {
      throw new Error(data.error || "Missing SDP answer from /api/v1/live/sessions");
    }

    await pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
  }

  private startGeminiFrameLoop(remoteCameraStream: MediaStream): void {
    this.cleanupExternalModel();
    this.callbacks.onStatusChange("Gemini Vision polling remote WebRTC track (every 5s or on prompt)");
    this.geminiTimer = setInterval(async () => {
      if (!this.autoReact) return;
      const frame = await captureFrameJpegBase64(remoteCameraStream);
      if (!frame) return;
      try {
        const resp = await fetch("/api/gemini/describe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: "Briefly describe what you see right now in 1 sentence.",
            imageBase64: frame,
            apiKey: this.apiKey || undefined,
          }),
        });
        const data = await resp.json();
        if (data.text) {
          this.callbacks.onEntry({
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            role: "model",
            provider: "gemini-live",
            text: data.text,
          });
        }
      } catch {}
    }, 8000);
  }

  private cleanupExternalModel(): void {
    if (this.geminiTimer) {
      clearInterval(this.geminiTimer);
      this.geminiTimer = null;
    }
    if (this.astraDc) {
      try {
        this.astraDc.close();
      } catch {}
      this.astraDc = null;
    }
    if (this.astraPc) {
      this.astraPc.close();
      this.astraPc = null;
    }
    if (this.astraAudioEl) {
      this.astraAudioEl.srcObject = null;
      this.astraAudioEl = null;
    }
  }

  detachSession(): void {
    this.cleanupExternalModel();
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.session = null;
  }
}
