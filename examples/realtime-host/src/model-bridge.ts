import type { HostChannelSession } from "@mcp-realtime/ext-channels/client";
import type { ChannelDescriptor } from "@mcp-realtime/ext-channels/protocol";

export type ModelProviderKind = "mock-astra" | "openai-astra-webrtc" | "gemini-vision-http";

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

// ============================================================================
// Helpers: Schema Inspection, WebRTC ICE Gathering & Frame Capture
// ============================================================================

/**
 * Extracts declared message `type` discriminator values from a channel's JSON Schema
 * (`anyOf` / `oneOf` discriminated union or single `properties.type.const`).
 */
export function extractSchemaMessageTypes(schema?: Record<string, unknown>): string[] {
  if (!schema || typeof schema !== "object") return [];
  const types = new Set<string>();

  const inspect = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const props = obj.properties as Record<string, Record<string, unknown>> | undefined;
    const typeProp = props?.type;
    if (typeProp) {
      if (typeof typeProp.const === "string") types.add(typeProp.const);
      if (Array.isArray(typeProp.enum)) {
        for (const v of typeProp.enum) {
          if (typeof v === "string") types.add(v);
        }
      }
    }
    for (const key of ["anyOf", "oneOf"]) {
      if (Array.isArray(obj[key])) {
        for (const branch of obj[key] as unknown[]) inspect(branch);
      }
    }
  };

  inspect(schema);
  return Array.from(types);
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

// ============================================================================
// Host-Side Collaborative Board Agent (drives Demo 2 over the Host-Owned WS!)
// ============================================================================

type BoardNodeKind = "service" | "db" | "cache" | "queue" | "note";

interface BoardPoint {
  x: number;
  y: number;
}

interface BoardShape extends BoardPoint {
  id: string;
  kind: BoardNodeKind;
  label: string;
  width: number;
  height: number;
  color: string;
  author: "human" | "agent";
}

interface BoardEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
}

const BOARD_WIDTH = 1120;
const BOARD_HEIGHT = 620;
const NODE_WIDTH = 192;
const NODE_HEIGHT = 84;
const NODE_COLORS: Record<BoardNodeKind, string> = {
  service: "#2568af",
  db: "#197659",
  cache: "#b34368",
  queue: "#7956aa",
  note: "#8c671a",
};
const GRID_SLOTS: readonly BoardPoint[] = Array.from({ length: 24 }, (_, index) => ({
  x: 44 + (index % 4) * 266,
  y: 16 + Math.floor(index / 4) * 100,
}));

const ARCH_COMPONENTS: Array<{
  id: string;
  kind: BoardNodeKind;
  label: string;
  intent: RegExp;
  link: string;
}> = [
  { id: "redis", kind: "cache", label: "Redis Cache", intent: /\b(cache|caching|redis)\b/i, link: "reads" },
  { id: "postgres", kind: "db", label: "Postgres DB", intent: /\b(db|database|postgres(?:ql)?)\b/i, link: "stores" },
  { id: "queue", kind: "queue", label: "Message Queue", intent: /\b(queue|kafka|rabbitmq|sqs)\b/i, link: "publishes" },
  { id: "auth", kind: "service", label: "Auth Service", intent: /\b(auth|authentication|authorization|identity|login)\b/i, link: "verifies" },
];
const LAYOUT_INTENT = /\b(layout|arrange|align|organize|reflow)\b/i;
const REVIEW_INTENT = /\b(review|audit|assess|feedback)\b/i;

function makeShape(
  id: string,
  kind: BoardNodeKind,
  label: string,
  point: BoardPoint,
): BoardShape {
  return {
    id,
    kind,
    label,
    x: point.x,
    y: point.y,
    width: kind === "note" ? 224 : NODE_WIDTH,
    height: NODE_HEIGHT,
    color: NODE_COLORS[kind],
    author: "agent",
  };
}

function findOpenSlot(
  nodes: readonly BoardShape[],
  width: number,
  height: number,
  near: BoardPoint,
): BoardPoint | undefined {
  const slots = [...GRID_SLOTS].sort(
    (a, b) => Math.hypot(a.x - near.x, a.y - near.y) - Math.hypot(b.x - near.x, b.y - near.y),
  );
  return slots.find((slot) =>
    nodes.every(
      (node) =>
        slot.x + width + 12 <= node.x ||
        node.x + node.width + 12 <= slot.x ||
        slot.y + height + 12 <= node.y ||
        node.y + node.height + 12 <= slot.y,
    ),
  );
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// ============================================================================
// LiveModelBridge
// ============================================================================

/**
 * Host-side Live Multimodal Model Bridge.
 *
 * Consumes the exact same Host-Owned `HostChannelSession` concurrently with the sandboxed MCP App iframe:
 * - Zero-Key Mock Astra / Host Agent: instant local multimodal/collab/ops agent driving real channel ops.
 * - GPT-6.3 Astra WebRTC: patches the remote camera's `MediaStreamTrack` directly into an OpenAI WebRTC PeerConnection.
 * - Gemini Vision (1-frame HTTP fallback): captures 1 JPEG frame from the remote WebRTC track via `/api/gemini/describe`.
 */
export class LiveModelBridge {
  private provider: ModelProviderKind = "mock-astra";
  private apiKey = "";
  private session: HostChannelSession | null = null;
  private descriptor: ChannelDescriptor | null = null;
  private clientMessageTypes = new Set<string>();
  private serverMessageTypes = new Set<string>();
  private unsubs: Array<() => void> = [];
  private astraPc: RTCPeerConnection | null = null;
  private astraDc: RTCDataChannel | null = null;
  private astraAudioEl: HTMLAudioElement | null = null;
  private geminiTimer: ReturnType<typeof setInterval> | null = null;
  private lastSceneState: Record<string, unknown> | null = null;
  private lastOpsAlertAt = 0;
  private autoReact = true;

  // Host-side mirrored state for Collaborative Whiteboard channels
  private boardNodes = new Map<string, BoardShape>();
  private boardEdges = new Map<string, BoardEdge>();
  private boardAgentEnabled = true;
  private boardReactionTimer: ReturnType<typeof setTimeout> | null = null;
  private boardLastReaction = new Map<string, number>();
  private boardPromptQueue: string[] = [];
  private boardWork: { controller: AbortController; automatic: boolean } | null = null;

  constructor(private readonly callbacks: ModelBridgeCallbacks) {}

  configure(options: { provider?: ModelProviderKind; apiKey?: string; autoReact?: boolean }): void {
    if (options.provider) this.provider = options.provider;
    if (options.apiKey !== undefined) this.apiKey = options.apiKey;
    if (options.autoReact !== undefined) this.autoReact = options.autoReact;
  }

  attachSession(session: HostChannelSession, descriptor?: ChannelDescriptor): void {
    this.detachSession();
    this.session = session;
    this.descriptor = descriptor ?? null;
    this.lastSceneState = null;

    this.clientMessageTypes = new Set(extractSchemaMessageTypes(descriptor?.clientMessageSchema));
    this.serverMessageTypes = new Set(extractSchemaMessageTypes(descriptor?.serverMessageSchema));

    const schemaNote =
      this.clientMessageTypes.size > 0 || this.serverMessageTypes.size > 0
        ? ` Discovered schema — client ops: [${Array.from(this.clientMessageTypes).join(", ")}]; server events: [${Array.from(this.serverMessageTypes).join(", ")}].`
        : "";

    this.callbacks.onEntry({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      role: "system",
      provider: this.provider,
      text: `Model Bridge attached to host-owned ${session.transport.toUpperCase()} channel "${session.channelId}" (${session.sessionId}). Dual fan-out active.${schemaNote}`,
    });

    if (this.isCollabBoardChannel()) {
      this.callbacks.onStatusChange("Host Agent co-editing shared board (0 updateModelContext turns)");
    }

    this.unsubs.push(
      session.onData((payload, meta) => {
        if (meta.sender !== "server") return;
        if (meta.isBinary && payload instanceof Uint8Array) {
          this.callbacks.onEntry({
            id: crypto.randomUUID(),
            timestamp: meta.timestamp,
            role: "system",
            provider: this.provider,
            text: `Received binary WebSocket frame (${payload.byteLength} bytes) on "${session.channelId}".`,
          });
          return;
        }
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
        } else if (this.provider === "gemini-vision-http") {
          this.startGeminiFrameLoop(stream);
        } else {
          this.callbacks.onStatusChange("Mock Astra watching remote WebRTC stream");
        }
      }),
    );
  }

  private isCollabBoardChannel(): boolean {
    if (this.clientMessageTypes.has("shape:upsert") && this.clientMessageTypes.has("cursor:move")) {
      return true;
    }
    return Boolean(
      this.session &&
        (this.session.channelId.includes("canvas") || this.session.channelId.includes("collab")),
    );
  }

  /**
   * Called when the human sends a message from inside the sandboxed MCP App iframe.
   */
  notifyHumanChannelAction(payload: unknown): void {
    if (!this.session || typeof payload !== "object" || payload === null) return;
    const msg = payload as Record<string, any>;

    // Sync local toggle state when human flips the co-edit switch in the iframe
    if (msg.type === "agent:toggle" && typeof msg.enabled === "boolean") {
      this.boardAgentEnabled = msg.enabled;
      if (!msg.enabled) {
        this.cancelBoardReaction();
        if (this.boardWork?.automatic) this.stopBoardWork();
      }
    }
  }

  private handleChannelPayload(payload: unknown): void {
    if (!this.session || typeof payload !== "object" || payload === null) return;
    const msg = payload as Record<string, any>;

    // ---- Demo 2: Collaborative Whiteboard (Host-owned Agent co-editor) ----
    if (this.isCollabBoardChannel()) {
      this.handleBoardServerEvent(msg);
      return;
    }

    // ---- Demo 1: Security Cam WebRTC DataChannel telemetry ----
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

    // ---- Demo 3: Live Ops high-frequency telemetry & process watcher ----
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

  // ==========================================================================
  // Host-Side Collaborative Board Agent Logic (NO AI in MCP server!)
  // ==========================================================================

  private handleBoardServerEvent(msg: Record<string, any>): void {
    switch (msg.type) {
      case "board:snapshot": {
        this.cancelBoardReaction();
        this.stopBoardWork();
        this.boardNodes.clear();
        this.boardEdges.clear();
        for (const node of (msg.nodes ?? []) as BoardShape[]) {
          this.boardNodes.set(node.id, node);
        }
        for (const edge of (msg.edges ?? []) as BoardEdge[]) {
          this.boardEdges.set(edge.id, edge);
        }
        return;
      }
      case "collab:metrics": {
        if (typeof msg.agentEnabled === "boolean") {
          this.boardAgentEnabled = msg.agentEnabled;
        }
        return;
      }
      case "shape:upsert": {
        const shape = msg.shape as BoardShape | undefined;
        if (!shape) return;
        const existed = this.boardNodes.has(shape.id);
        this.boardNodes.set(shape.id, shape);
        const actor = msg.actor ?? shape.author;
        if (actor === "human" && !existed) {
          this.scheduleBoardReaction(shape.id, `Human added "${shape.label}"`);
        }
        return;
      }
      case "shape:move": {
        const node = this.boardNodes.get(msg.id);
        if (node && typeof msg.x === "number" && typeof msg.y === "number") {
          this.boardNodes.set(node.id, { ...node, x: msg.x, y: msg.y });
          // React only on committed drag completion (`changeId`) from human
          if (msg.actor === "human" && msg.changeId) {
            this.scheduleBoardReaction(node.id, `Human moved "${node.label}"`);
          }
        }
        return;
      }
      case "shape:delete": {
        this.boardNodes.delete(msg.id);
        this.boardLastReaction.delete(msg.id);
        for (const [edgeId, edge] of this.boardEdges) {
          if (edge.from === msg.id || edge.to === msg.id) this.boardEdges.delete(edgeId);
        }
        return;
      }
      case "edge:upsert": {
        const edge = msg.edge as BoardEdge | undefined;
        if (edge) this.boardEdges.set(edge.id, edge);
        return;
      }
      case "agent:request": {
        if (typeof msg.prompt === "string" && msg.prompt.trim()) {
          this.enqueueBoardPrompt(msg.prompt.trim());
        }
        return;
      }
      default:
        return;
    }
  }

  private cancelBoardReaction(): void {
    if (this.boardReactionTimer) {
      clearTimeout(this.boardReactionTimer);
      this.boardReactionTimer = null;
    }
  }

  private stopBoardWork(): void {
    this.boardWork?.controller.abort();
    this.boardWork = null;
  }

  private sendBoardOp(payload: Record<string, unknown>, logToFeed = true): void {
    if (!this.session) return;
    this.session.send(payload, "model");
    if (logToFeed) {
      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "action",
        provider: this.provider,
        text: `Host Agent → Channel: ${JSON.stringify(payload)}`,
        meta: payload,
      });
    }
  }

  private setBoardStatus(status: string): void {
    this.callbacks.onStatusChange(status);
    this.sendBoardOp({ type: "agent:status", status }, false);
  }

  private async moveAgentCursorTo(point: BoardPoint, signal: AbortSignal): Promise<void> {
    this.sendBoardOp(
      { type: "cursor:move", actor: "agent", x: Math.round(point.x + 10), y: Math.round(point.y - 13) },
      false,
    );
    await sleepAbortable(120, signal);
  }

  private startBoardWork(automatic: boolean, fn: (signal: AbortSignal) => Promise<void>): void {
    const work = { controller: new AbortController(), automatic };
    this.boardWork = work;
    void fn(work.controller.signal)
      .catch((err: unknown) => {
        if (!work.controller.signal.aborted) {
          this.setBoardStatus(`Host Agent error: ${err instanceof Error ? err.message : String(err)}`);
        }
      })
      .finally(() => {
        if (this.boardWork !== work) return;
        this.boardWork = null;
        this.runNextBoardPrompt();
      });
  }

  private scheduleBoardReaction(nodeId: string, triggerSummary: string): void {
    if (!this.autoReact || !this.boardAgentEnabled || this.boardWork || this.boardReactionTimer) return;
    if (Date.now() - (this.boardLastReaction.get(nodeId) ?? 0) < 1400) return;

    this.boardReactionTimer = setTimeout(() => {
      this.boardReactionTimer = null;
      const node = this.boardNodes.get(nodeId);
      if (!node || this.boardWork || !this.boardAgentEnabled) return;
      this.boardLastReaction.set(nodeId, Date.now());

      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "model",
        provider: this.provider,
        text: `Live WS delta observed (0 updateModelContext turns): ${triggerSummary}. Host Agent moving cursor & co-editing board directly over channel.`,
      });

      this.startBoardWork(true, async (signal) => {
        this.setBoardStatus(`Host Agent inspecting ${node.label}…`);
        await this.moveAgentCursorTo(node, signal);
        const current = this.boardNodes.get(nodeId);
        if (!current) return;

        const connected = [...this.boardEdges.values()].some(
          (edge) => edge.from === current.id || edge.to === current.id,
        );
        const nearestService = [...this.boardNodes.values()]
          .filter((other) => other.id !== current.id && other.kind === "service")
          .sort(
            (a, b) =>
              Math.hypot(a.x - current.x, a.y - current.y) -
              Math.hypot(b.x - current.x, b.y - current.y),
          )[0];

        if (!connected && nearestService) {
          const edge: BoardEdge = {
            id: crypto.randomUUID(),
            from: nearestService.id,
            to: current.id,
            label: current.kind === "note" ? "note" : undefined,
          };
          this.boardEdges.set(edge.id, edge);
          this.sendBoardOp({ type: "edge:upsert", actor: "agent", edge });
          this.setBoardStatus(`Host Agent connected ${nearestService.label} → ${current.label}`);
          return;
        }

        const noteId = `agent:review:${current.id}`.slice(0, 100);
        const slot = findOpenSlot([...this.boardNodes.values()], 224, NODE_HEIGHT, {
          x: current.x,
          y: current.y + 100,
        });
        if (current.kind !== "note" && !this.boardNodes.has(noteId) && slot) {
          const label =
            current.kind === "db"
              ? "Review: plan backup & failover"
              : current.kind === "cache"
                ? "Review: configure TTL eviction"
                : current.kind === "queue"
                  ? "Review: add dead-letter queue"
                  : "Review: add health check";
          const note = makeShape(noteId, "note", label, slot);
          this.boardNodes.set(note.id, note);
          this.sendBoardOp({ type: "shape:upsert", actor: "agent", shape: note });
          const edge: BoardEdge = { id: crypto.randomUUID(), from: current.id, to: note.id };
          this.boardEdges.set(edge.id, edge);
          this.sendBoardOp({ type: "edge:upsert", actor: "agent", edge });
          this.setBoardStatus(`Host Agent added review note for ${current.label}`);
          return;
        }

        this.setBoardStatus(`Host Agent reviewed ${current.label}`);
      });
    }, 160);
  }

  private enqueueBoardPrompt(prompt: string): void {
    if (this.boardPromptQueue.length < 8) {
      this.boardPromptQueue.push(prompt);
    }
    this.runNextBoardPrompt();
  }

  private runNextBoardPrompt(): void {
    if (this.boardWork) return;
    const prompt = this.boardPromptQueue.shift();
    if (!prompt) return;
    this.cancelBoardReaction();
    this.startBoardWork(false, (signal) => this.applyHostBoardPrompt(prompt, signal));
  }

  private findApiNode(): BoardShape | undefined {
    const services = [...this.boardNodes.values()].filter((n) => n.kind === "service");
    return services.find((n) => /\b(api|gateway)\b/i.test(n.label)) ?? services[0];
  }

  private async applyHostBoardPrompt(prompt: string, signal: AbortSignal): Promise<void> {
    const requested = ARCH_COMPONENTS.filter((c) => c.intent.test(prompt));
    const wantsLayout = LAYOUT_INTENT.test(prompt);
    const wantsReview = REVIEW_INTENT.test(prompt);

    if (!requested.length && !wantsLayout && !wantsReview) {
      this.setBoardStatus("Try cache, database, queue, auth, layout, or review");
      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "model",
        provider: this.provider,
        text: `Host Agent received "${prompt}". Mention cache/Redis, database/Postgres, queue, auth, layout, or review to stream live board edits.`,
      });
      return;
    }

    this.setBoardStatus("Host Agent streaming live edits…");
    this.callbacks.onEntry({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      role: "model",
      provider: this.provider,
      text: `Host Agent executing "${prompt}" directly over the Host-owned WebSocket channel (zero updateModelContext round-trips).`,
    });

    for (const comp of requested) {
      const id = `agent:${comp.id}`;
      let node = this.boardNodes.get(id);
      if (!node) {
        const api = this.findApiNode();
        const near = api ? { x: api.x + 266, y: api.y } : { x: BOARD_WIDTH / 2, y: BOARD_HEIGHT / 2 };
        const point = findOpenSlot([...this.boardNodes.values()], NODE_WIDTH, NODE_HEIGHT, near);
        if (point) {
          await this.moveAgentCursorTo(point, signal);
          node = makeShape(id, comp.kind, comp.label, point);
          this.boardNodes.set(node.id, node);
          this.sendBoardOp({ type: "shape:upsert", actor: "agent", shape: node });
        }
      }
      const api = this.findApiNode();
      if (
        node &&
        api &&
        api.id !== node.id &&
        ![...this.boardEdges.values()].some((e) => e.from === api.id && e.to === node!.id)
      ) {
        const edge: BoardEdge = {
          id: crypto.randomUUID(),
          from: api.id,
          to: node.id,
          label: comp.link,
        };
        this.boardEdges.set(edge.id, edge);
        this.sendBoardOp({ type: "edge:upsert", actor: "agent", edge });
      }
    }

    if (wantsLayout) {
      const remaining = new Set(this.boardNodes.keys());
      const occupied = new Set<BoardPoint>();
      const columns = new Map<string, number>();
      const edges = [...this.boardEdges.values()];
      const moves: Array<{ id: string; point: BoardPoint }> = [];

      while (remaining.size) {
        const id =
          [...remaining].find((k) => !edges.some((e) => e.to === k && remaining.has(e.from))) ??
          remaining.values().next().value!;
        remaining.delete(id);
        const parents = edges
          .filter((e) => e.to === id)
          .map((e) => (columns.get(e.from) ?? -1) + 1);
        const column = Math.min(3, Math.max(0, ...parents));
        const slot =
          GRID_SLOTS.find((s, i) => i % 4 === column && !occupied.has(s)) ??
          GRID_SLOTS.find((s) => !occupied.has(s));
        if (!slot) break;
        occupied.add(slot);
        columns.set(id, GRID_SLOTS.indexOf(slot) % 4);
        moves.push({ id, point: slot });
      }

      for (const { id, point } of moves) {
        const node = this.boardNodes.get(id);
        if (!node || (node.x === point.x && node.y === point.y)) continue;
        await this.moveAgentCursorTo(point, signal);
        this.boardNodes.set(id, { ...node, x: point.x, y: point.y });
        this.sendBoardOp({ type: "shape:move", actor: "agent", id, x: point.x, y: point.y });
      }
    }

    if (wantsReview) {
      const anchor = this.findApiNode();
      const reviewId = "agent:architecture-review";
      if (!this.boardNodes.has(reviewId)) {
        const near = anchor ? { x: anchor.x, y: anchor.y + 100 } : { x: BOARD_WIDTH / 2, y: BOARD_HEIGHT / 2 };
        const point = findOpenSlot([...this.boardNodes.values()], 224, NODE_HEIGHT, near);
        if (point) {
          await this.moveAgentCursorTo(point, signal);
          const label = this.boardNodes.has("agent:auth")
            ? "Review: add distributed tracing"
            : "Review: enforce API auth & rate limits";
          const note = makeShape(reviewId, "note", label, point);
          this.boardNodes.set(note.id, note);
          this.sendBoardOp({ type: "shape:upsert", actor: "agent", shape: note });
          if (anchor) {
            const edge: BoardEdge = { id: crypto.randomUUID(), from: anchor.id, to: note.id };
            this.boardEdges.set(edge.id, edge);
            this.sendBoardOp({ type: "edge:upsert", actor: "agent", edge });
          }
        }
      }
    }

    this.setBoardStatus("Host Agent co-edit complete");
  }

  // ==========================================================================
  // General Actions & User Prompts
  // ==========================================================================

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

    // Provider 2: Gemini Vision (1-frame HTTP fallback via Host backend proxy)
    if (this.provider === "gemini-vision-http" && this.session.mediaStream) {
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
          text: data.text || data.error || "No response from Gemini Vision",
        });
        return;
      }
    }

    // Provider 3: Zero-Key Local Mock Astra / Host Agent
    await this.runMockAstraResponse(prompt);
  }

  private async runMockAstraResponse(prompt: string): Promise<void> {
    if (!this.session) return;
    const lower = prompt.toLowerCase();

    if (this.isCollabBoardChannel()) {
      this.enqueueBoardPrompt(prompt);
      return;
    }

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

    // Live Ops WebSocket commands
    if (lower.includes("stop") || lower.includes("interrupt") || lower.includes("ctrl-c")) {
      const isProc = this.session.channelId.includes("process") || lower.includes("ctrl-c");
      this.sendModelAction({
        type: isProc ? "process:interrupt" : "ops:estop",
        actor: "model",
        reason: prompt,
        timestamp: Date.now(),
      });
      this.callbacks.onEntry({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "model",
        provider: this.provider,
        text: `Sent immediate ${isProc ? "Ctrl-C process interrupt" : "E-STOP"} over host-owned WebSocket channel "${this.session.channelId}".`,
      });
      return;
    }

    this.callbacks.onEntry({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      role: "model",
      provider: this.provider,
      text: `[Mock Agent] Connected to host-owned WS channel "${this.session.channelId}" (declared client ops: ${Array.from(this.clientMessageTypes).join(", ") || "untyped"}). Stats: ${JSON.stringify(this.session.getStats())}.`,
    });
  }

  /**
   * Connects directly to GPT-6.3 Astra / OpenAI Realtime WebRTC by patching the
   * remote MCP camera's incoming `MediaStreamTrack` onto the model's PeerConnection.
   * Waits for ICE gathering completion before sending the SDP offer.
   */
  private async connectOpenAIAstraWebRTC(remoteCameraStream: MediaStream): Promise<void> {
    this.cleanupExternalModel();
    this.callbacks.onStatusChange("Negotiating GPT-6.3 Astra WebRTC (gathering ICE & patching camera track)...");

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    this.astraPc = pc;

    // Directly patch remote MCP camera video track into GPT-6.3 Astra's PeerConnection
    for (const track of remoteCameraStream.getVideoTracks()) {
      pc.addTrack(track, remoteCameraStream);
    }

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
    await waitForIceGathering(pc, 1500);

    const localSdp = pc.localDescription?.sdp;
    if (!localSdp) {
      throw new Error("Failed to gather local SDP offer for GPT-6.3 Astra");
    }

    const response = await fetch("/api/v1/live/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sdp: localSdp,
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
    this.callbacks.onStatusChange("Gemini Vision (1-frame HTTP fallback — every 8s or on prompt)");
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
            provider: "gemini-vision-http",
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
    this.cancelBoardReaction();
    this.stopBoardWork();
    this.boardPromptQueue.length = 0;
    this.boardNodes.clear();
    this.boardEdges.clear();
    this.boardLastReaction.clear();
    this.cleanupExternalModel();
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.session = null;
    this.descriptor = null;
    this.clientMessageTypes.clear();
    this.serverMessageTypes.clear();
  }
}
