import {
  AGENT_INSTRUCTIONS, agentProviders, ASTRA_MODEL, GEMINI_LIVE_MODEL,
  type AgentContent, type AgentMessage, type AgentProvider, type AgentTool, type AgentToolCall, type AgentTurnResult,
} from "./agent-protocol";
import {
  AstraWebRTC, FrameSampler, GeminiLiveSocket, waitForRemoteVideo, type LiveCallState,
} from "./live-model-transports";
import type { HostTool } from "./followed";
import type { ConnectedServer } from "./mcp-client";
import { mockTurn } from "./mock-model";
import {
  contextText, liveContext, modelTools, nextObservation, toolResultForModel, type LiveSource, type ModelTool,
} from "./model-context";
import { STATE_WAY_LABELS } from "./sources";
import type { Observation, ObservationContent } from "@mcp-realtime/ext-realtime/protocol";
import type { CallToolResult } from "@modelcontextprotocol/client";
export type { LiveCallState };

export const modelModes = {
  "mock-astra": { model: "", provider: null },
  "openai-agent": { model: agentProviders.openai.model, provider: "openai" },
  "anthropic-agent": { model: agentProviders.anthropic.model, provider: "anthropic" },
  "gemini-agent": { model: agentProviders.gemini.model, provider: "gemini" },
  "openai-astra-webrtc": { model: ASTRA_MODEL, provider: "openai" },
  "gemini-live-ws": { model: GEMINI_LIVE_MODEL, provider: "gemini" },
} as const;

export type ModelProviderKind = keyof typeof modelModes;

export interface ModelFeedEntry {
  id: string;
  timestamp: number;
  role: "user" | "model" | "system" | "action" | "received";
  provider: ModelProviderKind;
  text: string;
  /** For "received": exactly what the model got. */
  content?: AgentContent[];
}

export interface ModelBridgeCallbacks {
  onEntry: (entry: ModelFeedEntry) => void;
  onStatusChange: (status: string) => void;
  onCallStateChange?: (state: LiveCallState) => void;
  onCallVideoChange?: (attached: boolean) => void;
  /** The model gets the live state as it is now. */
  onStateUsed?: () => void;
  getServers: () => ConnectedServer[];
  /** What the host itself offers the model, next to the servers' tools. */
  hostTools?: () => HostTool[];
  callTool: (target: ModelTool, args: Record<string, unknown>) => Promise<CallToolResult>;
  /** Opens what a tool result refers to. Returns what the model should know about it. */
  onToolResult: (target: ModelTool, args: Record<string, unknown>, result: CallToolResult, signal: AbortSignal) => Promise<string | undefined>;
}

type AgentWork = { controller: AbortController; automatic: boolean };
type ToolOutcome = ReturnType<typeof toolResultForModel> & { isError?: boolean };

const MAX_STEPS = 20;
const AUTOMATIC_PROMPT = "The host started this turn because the live state changed. The user did not say anything new. "
  + "If the state calls for something the user asked for earlier, do it. Otherwise answer in one short sentence.";
const AUTOMATIC_DELAY_MS = 500;
const AUTOMATIC_INTERVAL_MS = 10_000;
/** A server announces at most two states a second, so the effect of a tool can take this long to show. */
const OBSERVATION_WAIT_MS = 1_000;
const FIRST_OBSERVATION_WAIT_MS = 1_500;

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Connects the selected model with the MCP servers' tools and with the open realtime source. */
export class LiveModelBridge {
  private provider: ModelProviderKind = "mock-astra";
  private apiKey = "";
  private model = "";
  private enableMic = false;
  private serverKeyReady = false;
  private scripted = false;
  private autoReact = false;
  private sharing = true;
  private live: LiveSource | null = null;
  private lastEnded = "";
  private unsubs: Array<() => void> = [];
  /** The latest state the model got, as JSON. */
  private received = "";
  private readonly frames = new FrameSampler();
  private astra: AstraWebRTC | null = null;
  private geminiLive: GeminiLiveSocket | null = null;
  private lastUtterance = "";
  private history: AgentMessage[][] = [];
  private agentWork: AgentWork | null = null;
  private userQueue: string[] = [];
  private autoTimer: ReturnType<typeof setTimeout> | null = null;
  private lastAutomaticAt = -Infinity;

  constructor(private readonly callbacks: ModelBridgeCallbacks) {}

  configure(options: {
    provider: ModelProviderKind;
    apiKey: string;
    model: string;
    autoReact: boolean;
    enableMic: boolean;
    serverKeyReady: boolean;
    /** The host has a script that answers in place of the mock model. */
    scripted?: boolean;
  }): void {
    const apiKey = options.apiKey.trim();
    const model = options.model.trim();
    const providerChanged = this.provider !== options.provider;
    const connectionChanged = providerChanged || this.apiKey !== apiKey || this.model !== model || this.enableMic !== options.enableMic;
    const readinessChanged = this.serverKeyReady !== options.serverKeyReady;
    Object.assign(this, { provider: options.provider, apiKey, model, enableMic: options.enableMic,
      serverKeyReady: options.serverKeyReady, autoReact: options.autoReact, scripted: options.scripted ?? false });
    if (!this.autoReact) this.cancelAutomaticTurn();
    if (connectionChanged && (providerChanged || !this.liveCall())) this.clearChat();
    else if (readinessChanged && !this.agentWork && !this.liveCall()) this.callbacks.onStatusChange(this.idleStatus());
  }

  private liveCall(): AstraWebRTC | undefined {
    return this.astra && !this.astra.closed ? this.astra : undefined;
  }

  activateLive(): void {
    if (this.provider === "gemini-live-ws" && this.apiKey && this.live) this.getGeminiLive();
  }

  startLiveCall(): void {
    if (this.provider !== "openai-astra-webrtc" || this.liveCall()) return;
    if (!this.apiKey && !this.serverKeyReady) {
      this.callbacks.onCallStateChange?.("idle");
      this.callbacks.onStatusChange("Enter your OpenAI API key (or set OPENAI_API_KEY) to start the call");
      this.append("system", "Enter your OpenAI API key first, then click Start Live Call.");
      return;
    }
    try {
      this.astra = new AstraWebRTC(this.liveOptions(), this.sharedStream());
      this.received = "";
      this.shareQuietly();
    } catch (error) {
      this.callbacks.onStatusChange(errorText(error));
      this.append("system", errorText(error));
    }
  }

  endLiveCall(): void {
    const call = this.liveCall();
    if (!call) return;
    call.hangUp();
    this.callbacks.onStatusChange("Live call ended");
  }

  setMicMuted(muted: boolean): void {
    this.astra?.setMicMuted(muted);
  }

  private idleStatus(): string {
    if (this.provider === "gemini-live-ws" && !this.apiKey) {
      return this.serverKeyReady
        ? "Browser key required for Live · using Gemini Agent for chat"
        : "Enter a browser API key for Gemini Live";
    }
    const provider = modelModes[this.provider].provider;
    if (provider && !this.apiKey && !this.serverKeyReady) return `Enter an API key or configure ${agentProviders[provider].key}`;
    return "Ready";
  }

  // ==========================================================================
  // The open source
  // ==========================================================================

  /** Also for a change to the open source, such as another way to get its state. */
  attach(live: LiveSource): void {
    const { connection, model, source, server } = live;
    if (this.live?.connection !== connection || this.live?.source.id !== source.id || this.live?.server.url !== server.url) this.detach();
    this.stopListening();
    this.live = live;
    this.unsubs = [model?.state.onObservation(() => this.scheduleAutomaticTurn()), connection?.onMediaStream(() => this.updateMedia())]
      .filter((unsubscribe) => unsubscribe !== undefined);
    this.activateLive();
  }

  private stopListening() {
    for (const unsubscribe of this.unsubs) unsubscribe();
    this.unsubs = [];
  }

  /** `ended` tells the model why there is no live source any more. */
  detach(ended = ""): void {
    this.stopListening();
    this.lastEnded = ended;
    if (!this.live) return;
    this.live = null;
    this.received = "";
    this.cancelAutomaticTurn();
    this.updateMedia();
    if (ended) this.liveCall()?.addContext(this.endedText());
  }

  /**
   * The user can pause everything the model gets from the open source, and still see it all.
   * This includes the tools of its server, because a tool result can show the same content.
   */
  setSharing(sharing: boolean): void {
    if (this.sharing === sharing) return;
    this.sharing = sharing;
    if (!sharing) this.cancelAutomaticTurn();
    this.updateMedia();
    if (!this.live) return;
    // After a pause the model gets the state again, also if it is the one it had before.
    this.received = "";
    this.append("system", sharing ? "You resumed what the model gets from this source." : "You paused what the model gets from this source. You still see everything.");
    if (!sharing) this.liveCall()?.addContext(this.pausedText());
  }

  private pausedText() {
    return "The user paused what you get from the open live source. What you know about it can be out of date, and its server's tools do not work until the user resumes.";
  }

  private isPaused(server: ConnectedServer): boolean {
    return !this.sharing && this.live?.server.url === server.url;
  }

  /** The servers or their tools changed. */
  updateTools(): void {
    this.astra?.updateTools();
    this.geminiLive?.updateTools();
  }

  private sharedStream(): MediaStream | null {
    const connection = this.sharing ? this.live?.connection : undefined;
    return connection && connection.state !== "closed" ? connection.mediaStream : null;
  }

  private updateMedia() {
    const stream = this.sharedStream();
    this.frames.setStream(stream);
    this.geminiLive?.setStream(stream);
    void this.astra?.setStream(stream);
  }

  private endedText() {
    return `No live source is connected. The last one ended: ${this.lastEnded}. Its earlier state is out of date.`;
  }

  /** What the model should know about the open source now. Records it so that the user can see it. */
  private context({ frame, textOnly }: { frame?: string; textOnly?: boolean } = {}): AgentContent[] {
    if (!this.live) return this.lastEnded ? [{ type: "text", text: this.endedText() }] : [];
    if (!this.sharing) return [{ type: "text", text: this.pausedText() }];
    let content = liveContext(this.live, frame);
    if (textOnly) content = [{ type: "text", text: contextText(content) }];
    const { model, source } = this.live;
    const key = this.stateKey();
    if (frame || (key && key !== this.received)) {
      const parts = [key && `live state (${STATE_WAY_LABELS[model!.way]})`, frame && "a video frame"].filter(Boolean).join(" and ");
      this.append("received", `The model received ${parts} from ${source.title}`, content);
    }
    this.received = key;
    this.callbacks.onStateUsed?.();
    return content;
  }

  private stateKey(): string {
    const observation = this.sharing ? this.live?.model?.state.observation : undefined;
    return observation ? JSON.stringify(observation.content) : "";
  }

  private hasNewState(): boolean {
    const key = this.stateKey();
    return Boolean(key) && key !== this.received;
  }

  /** Asks the selected model one question with only this state: no tools, no video frame and no earlier messages. */
  async ask(question: string, state: ObservationContent[], signal: AbortSignal): Promise<string> {
    if (!this.live) throw new Error("No source is open.");
    if (!this.sharing) throw new Error("The model is paused.");
    const { text } = await this.requestTurn([{ role: "user", content: question }], liveContext(this.live, undefined, state), signal, []);
    return text || "No reply was returned.";
  }

  /** Tells a voice model the newest state when the user starts to speak, without asking it to answer. */
  private shareQuietly() {
    if (this.liveCall() && this.hasNewState()) this.liveCall()!.addContext(contextText(this.context({ textOnly: true })));
  }

  private append(role: ModelFeedEntry["role"], text: string, content?: AgentContent[]): void {
    this.callbacks.onEntry({ id: crypto.randomUUID(), timestamp: Date.now(), role, provider: this.provider, text, content });
  }

  // ==========================================================================
  // Turns
  // ==========================================================================

  async sendUserPrompt(prompt: string): Promise<void> {
    this.append("user", prompt);
    try {
      if (this.provider === "openai-astra-webrtc") {
        if (this.liveCall()) await this.promptLive(this.liveCall()!, prompt);
        else this.append("system", "Start a live call to send a prompt to Astra.");
      } else if (this.provider === "gemini-live-ws" && this.apiKey) {
        await this.promptLive(this.getGeminiLive(), prompt);
      } else {
        this.userQueue.push(prompt);
        this.runNextAgentTurn();
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) this.append("system", errorText(error));
    }
  }

  private promptLive(model: AstraWebRTC | GeminiLiveSocket, prompt: string): Promise<void> {
    return model.prompt(() => [prompt, contextText(this.context({ textOnly: true }))].filter(Boolean).join("\n\n"));
  }

  /** Only when the user turned this on. By default an observation waits for the next turn. */
  private scheduleAutomaticTurn(): void {
    if (!this.autoReact || !this.sharing || this.autoTimer) return;
    const wait = Math.max(AUTOMATIC_DELAY_MS, this.lastAutomaticAt + AUTOMATIC_INTERVAL_MS - Date.now());
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      // The model may have received the change in a turn that ran meanwhile.
      if (!this.agentWork) this.startAutomaticTurn();
    }, wait);
  }

  private startAutomaticTurn(): void {
    if (!this.hasNewState()) return;
    const live = this.provider === "openai-astra-webrtc" ? this.liveCall()
      : this.provider === "gemini-live-ws" && this.apiKey ? this.getGeminiLive() : undefined;
    if (!live && (this.provider === "openai-astra-webrtc" || (modelModes[this.provider].provider && !this.apiKey && !this.serverKeyReady))) return;
    this.lastAutomaticAt = Date.now();
    if (live) void this.promptLive(live, AUTOMATIC_PROMPT).catch((error) => { if (!live.closed) this.append("system", errorText(error)); });
    else this.startAgentTurn(AUTOMATIC_PROMPT, true);
  }

  private cancelAutomaticTurn(): void {
    if (this.autoTimer) clearTimeout(this.autoTimer);
    this.autoTimer = null;
    if (this.agentWork?.automatic) this.agentWork.controller.abort();
  }

  cancelAgentTurns(): void {
    this.cancelAutomaticTurn();
    this.agentWork?.controller.abort();
    this.agentWork = null;
    this.userQueue = [];
  }

  clearChat(keepLiveCall = false): void {
    this.cancelAgentTurns();
    this.history = [];
    this.received = "";
    if (!keepLiveCall) {
      this.astra?.close();
      this.astra = null;
    }
    this.geminiLive?.close();
    this.geminiLive = null;
    if (!this.liveCall()) this.callbacks.onStatusChange(this.idleStatus());
  }

  private runNextAgentTurn(): void {
    if (this.agentWork) return;
    const prompt = this.userQueue.shift();
    if (prompt !== undefined) this.startAgentTurn(prompt, false);
    else if (this.hasNewState()) this.scheduleAutomaticTurn();
  }

  private startAgentTurn(prompt: string, automatic: boolean): void {
    const work = this.agentWork = { controller: new AbortController(), automatic };
    this.callbacks.onStatusChange("The model is working…");
    void this.runAgentTurn(prompt, work.controller.signal)
      .catch((error) => { if (!work.controller.signal.aborted) this.append("system", errorText(error)); })
      .finally(() => {
        if (this.agentWork !== work) return;
        this.agentWork = null;
        this.callbacks.onStatusChange(this.idleStatus());
        this.runNextAgentTurn();
      });
  }

  private async runAgentTurn(prompt: string, signal: AbortSignal): Promise<void> {
    const messages: AgentMessage[] = [{ role: "user", content: prompt }];
    const finish = (text: string) => {
      messages.push({ role: "assistant", content: text });
      // Earlier images cost a lot and are out of date.
      const kept = messages.map((message) => message.role === "tool" ? { ...message, images: undefined } : message);
      this.history = [...this.history, kept].slice(-6);
    };
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const frame = await this.sampleFrame(signal);
      signal.throwIfAborted();
      const { text, toolCalls } = await this.requestTurn([...this.history.flat(), ...messages], this.context({ frame }), signal);
      signal.throwIfAborted();
      if (!toolCalls.length) {
        this.append("model", text || "No reply was returned.");
        finish(text || "No reply was returned.");
        return;
      }
      messages.push({ role: "assistant", content: text, toolCalls });
      for (const call of toolCalls) {
        const result = await this.executeTool(call, signal);
        messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: result.text, images: result.images, isError: result.isError });
      }
    }
    this.append("system", `The model reached the limit of ${MAX_STEPS} steps.`);
    finish("Reached the step limit before completing the request.");
  }

  private async sampleFrame(signal: AbortSignal): Promise<string | undefined> {
    const live = this.sharing && this.provider !== "mock-astra" ? this.live : null;
    if (!live?.source.media?.some(({ kind, direction }) => kind === "video" && direction === "server-to-host")) return undefined;
    if (!live.connection) return undefined;
    await waitForRemoteVideo(live.connection, signal);
    return this.live === live && this.sharing ? this.frames.readWhenReady(signal) : undefined;
  }

  private async requestTurn(
    messages: AgentMessage[], context: AgentContent[], signal: AbortSignal,
    tools = this.toolDefinitions(),
  ): Promise<AgentTurnResult> {
    const { provider } = modelModes[this.provider];
    if (!provider && !this.scripted) return mockTurn({ messages, tools, context });
    const response = await fetch(provider ? "/api/agent/turn" : "/api/scripted/turn", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: provider ?? undefined,
        apiKey: this.apiKey || undefined,
        // A live model's name does not work for an agent turn.
        model: this.agentModel() || undefined,
        systemPrompt: AGENT_INSTRUCTIONS, messages, tools, context,
      }),
      signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error ?? `Agent request failed (HTTP ${response.status})`);
    return data;
  }

  private toolDefinitions(): AgentTool[] {
    const own = this.callbacks.hostTools?.() ?? [];
    return [...own.map(({ name, description, parameters }) => ({ name, description, parameters })), ...[...this.serverTools(own).values()].map(({ definition }) => definition)];
  }

  private serverTools(own = this.callbacks.hostTools?.() ?? []) {
    return modelTools(this.callbacks.getServers(), own.map(({ name }) => name));
  }

  /** Shows the user exactly what the model gets from the host's history. */
  private async executeHostTool(tool: HostTool, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    this.append("action", `The model called ${[tool.name, args.source].filter(Boolean).join(" ")} on the host`);
    try {
      const { text, images, isError } = await tool.call(args, signal);
      signal.throwIfAborted();
      const pictures = images.map((data) => ({ type: "image" as const, mimeType: "image/jpeg", data }));
      this.append("received", `The model received ${pictures.length ? `${pictures.length} pictures and ` : ""}${text.length} characters from ${tool.name}`, [{ type: "text", text }, ...pictures]);
      return { text, images: pictures, isError };
    } catch (error) {
      signal.throwIfAborted();
      return { text: errorText(error), images: [], isError: true };
    }
  }

  private agentModel(): string {
    return this.provider === "gemini-live-ws" || this.provider === "openai-astra-webrtc" ? "" : this.model;
  }

  /** Calls the server's tool, then lets the host open the source it may refer to. */
  private async executeTool(call: AgentToolCall, signal: AbortSignal): Promise<ToolOutcome> {
    signal.throwIfAborted();
    const own = this.callbacks.hostTools?.().find(({ name }) => name === call.name);
    if (own) return this.executeHostTool(own, call.arguments, signal);
    const target = this.serverTools().get(call.name);
    if (!target) return { text: `Unknown tool: ${call.name}`, images: [], isError: true };
    if (this.isPaused(target.server)) return { text: `Not called. ${this.pausedText()}`, images: [], isError: true };
    const before = this.live;
    const seen = before?.model?.state.observation;
    try {
      this.append("action", `The model called ${target.tool.name} on ${target.server.name}`);
      const result = await this.callbacks.callTool(target, call.arguments);
      signal.throwIfAborted();
      const note = await this.callbacks.onToolResult(target, call.arguments, result, signal);
      signal.throwIfAborted();
      const { text, images } = toolResultForModel(result);
      await this.awaitEffect(target, before, seen, signal);
      signal.throwIfAborted();
      if (this.isPaused(target.server)) return { text: `The tool ran, but its result is left out. ${this.pausedText()}`, images: [], isError: true };
      return { text: note ? `${text}\n\n[Note from the host] ${note}` : text, images, isError: result.isError };
    } catch (error) {
      signal.throwIfAborted();
      if (this.isPaused(target.server)) return { text: `The tool failed. ${this.pausedText()}`, images: [], isError: true };
      return { text: errorText(error), images: [], isError: true };
    }
  }

  private async awaitEffect({ server, tool }: ModelTool, before: LiveSource | null, seen: Observation | undefined, signal: AbortSignal) {
    const live = this.live;
    if (!live?.model || live.server.url !== server.url) return;
    if (live.model.state !== before?.model?.state) await nextObservation(live.model.state, undefined, FIRST_OBSERVATION_WAIT_MS, signal);
    else if (!tool.annotations?.readOnlyHint) await nextObservation(live.model.state, seen, OBSERVATION_WAIT_MS, signal);
  }

  // ==========================================================================
  // Live models
  // ==========================================================================

  private liveOptions() {
    return {
      apiKey: this.apiKey,
      model: this.model,
      enableMic: this.enableMic,
      instructions: AGENT_INSTRUCTIONS,
      tools: () => this.toolDefinitions(),
      execute: async (call: AgentToolCall, signal: AbortSignal) => {
        const { text: said, images, isError } = await this.executeTool(call, signal);
        const text = images.length ? `${said}\n[${images.length} pictures, which this kind of model cannot get from a tool]` : said;
        const liveState = contextText(this.context({ textOnly: true }));
        return { [isError ? "error" : "result"]: text, ...(liveState && { live_state: liveState }) };
      },
      status: this.callbacks.onStatusChange,
      callState: (state: LiveCallState) => this.callbacks.onCallStateChange?.(state),
      videoAttached: (attached: boolean) => this.callbacks.onCallVideoChange?.(attached),
      transcript: (role: "user" | "model", id: string, text: string) => {
        if (role === "user" && id !== this.lastUtterance) {
          this.lastUtterance = id;
          this.shareQuietly();
        }
        this.callbacks.onEntry({ id, role, timestamp: Date.now(), provider: this.provider, text });
      },
      reply: (text: string) => this.append("model", text),
      error: (text: string) => {
        if (this.provider === "gemini-live-ws") this.callbacks.onStatusChange("Live connection error");
        this.append("system", text);
      },
    };
  }

  private getGeminiLive(): GeminiLiveSocket {
    if (!this.geminiLive || this.geminiLive.closed) {
      this.geminiLive = new GeminiLiveSocket(this.liveOptions(), this.frames);
      this.geminiLive.setStream(this.sharedStream());
    }
    return this.geminiLive;
  }
}
