import {
  AGENT_INSTRUCTIONS, agentProviders, ASTRA_MODEL, GEMINI_LIVE_MODEL,
  type AgentContent, type AgentMessage, type AgentProvider, type AgentTool, type AgentToolCall, type AgentTurnResult,
} from "./agent-protocol";
import {
  AstraWebRTC, FrameSampler, GeminiLiveSocket, MAX_APPEND, waitForRemoteVideo, type LiveCallState,
} from "./live-model-transports";
import type { HostTool } from "./followed";
import type { ConnectedServer } from "./mcp-client";
import { mockTurn } from "./mock-model";
import {
  briefContext, contextText, liveContext, modelTools, nextObservation, toolResultForModel, type LiveSource, type ModelTool,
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

/** The models that the user can call. */
export const isCallProvider = (provider: ModelProviderKind) => provider === "openai-astra-webrtc" || provider === "gemini-live-ws";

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

type AgentWork = { controller: AbortController; automatic: boolean; interrupted?: boolean };
type ToolOutcome = ReturnType<typeof toolResultForModel> & { isError?: boolean };

const MAX_STEPS = 20;
const AUTOMATIC_PROMPT = "The host started this turn because the live state changed. The user did not say anything new. "
  + "If the state calls for something the user asked for earlier, do it. Otherwise answer in one short sentence.";
const NOTHING_TO_SAY = "[nothing to say]";
/** When turns follow each other closely, most of them need no answer. */
const AUTOMATIC_PROMPT_OFTEN = `${AUTOMATIC_PROMPT} If there is nothing to do and nothing the user needs to hear now, answer only ${NOTHING_TO_SAY}. `
  + "Do not repeat what you said before.";
/** In a call the host's own turns follow the live state, so that the voice speaks only when there is something to say. */
const CALL_PROMPT = `${AUTOMATIC_PROMPT_OFTEN} The user is on a voice call. A voice model talks with them and answers what they say, so do not answer it too. `
  + "What you write is spoken to them at once: one sentence, short enough to act on. If it goes with a tool call, write it in the same step as the call. "
  + "The user hears it if the tool works.";
const CALL_LOG_LINES = 16;
/** After the user's last word, before the host's own turns go on. */
const SPEECH_PAUSE_MS = 1_200;
/** While the user goes on speaking, the voice model gets the newest state this often. */
const SPEECH_STATE_MS = 2_000;
const AUTOMATIC_DELAY_MS = 500;
export const AUTOMATIC_INTERVAL_MS = 10_000;
/** The user's requests and the automatic turns are kept apart, so that many automatic turns do not push out what the user asked for. */
const KEPT_TURNS = 6;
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
  private autoIntervalMs = AUTOMATIC_INTERVAL_MS;
  private sharing = true;
  private live: LiveSource | null = null;
  private lastEnded = "";
  private unsubs: Array<() => void> = [];
  /** The latest state that the model got, and that the host's own turns in a call got, as JSON. */
  private received = { model: "", follower: "" };
  private readonly frames = new FrameSampler();
  private astra: AstraWebRTC | null = null;
  private geminiLive: GeminiLiveSocket | null = null;
  private callLive = false;
  private lastUtterance = "";
  private lastLine = "";
  /** What was said and done in the call. The host's own turns have no other way to know it. */
  private callLog: Array<{ id: string; at: number; text: string }> = [];
  private followEntry: { id: string; count: number } | null = null;
  private lastSpokeAt = -Infinity;
  private quietlySharedAt = -Infinity;
  private history: Array<{ automatic: boolean; messages: AgentMessage[] }> = [];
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
    /** The shortest time between the starts of two automatic turns. Default: ten seconds. Gemini Live never gets them more often. */
    autoIntervalMs?: number;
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
      serverKeyReady: options.serverKeyReady, autoReact: options.autoReact, scripted: options.scripted ?? false,
      autoIntervalMs: options.autoIntervalMs ?? AUTOMATIC_INTERVAL_MS });
    if (!this.autoReact) this.cancelAutomaticTurn();
    if (connectionChanged && (providerChanged || !this.liveCall())) this.clearChat();
    else if (readinessChanged && !this.agentWork && !this.liveCall()) this.callbacks.onStatusChange(this.idleStatus());
  }

  private liveCall(): AstraWebRTC | GeminiLiveSocket | undefined {
    if (this.astra && !this.astra.closed) return this.astra;
    return this.geminiCall();
  }

  private geminiCall(): GeminiLiveSocket | undefined {
    return this.geminiLive?.call && !this.geminiLive.closed ? this.geminiLive : undefined;
  }

  activateLive(): void {
    if (this.provider === "gemini-live-ws" && this.apiKey && this.live) this.getGeminiLive();
  }

  startLiveCall(): void {
    if (!isCallProvider(this.provider) || this.liveCall()) return;
    const gemini = this.provider === "gemini-live-ws";
    if (!this.apiKey && (gemini || !this.serverKeyReady)) {
      const need = gemini ? "Enter your Gemini API key" : "Enter your OpenAI API key (or set OPENAI_API_KEY)";
      this.callbacks.onCallStateChange?.("idle");
      this.callbacks.onStatusChange(`${need} to start the call`);
      this.append("system", `${need} first, then click Start Call.`);
      return;
    }
    try {
      this.cancelAgentTurns();
      this.history = [];
      this.callLog = [];
      this.lastSpokeAt = this.quietlySharedAt = -Infinity;
      this.received = { model: "", follower: "" };
      if (gemini) {
        this.geminiLive?.close();
        this.geminiLive = new GeminiLiveSocket(this.liveOptions(), this.frames, true);
        this.geminiLive.setStream(this.sharedStream());
      } else this.astra = new AstraWebRTC(this.liveOptions(), this.sharedStream());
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
    this.liveCall()?.setMicMuted(muted);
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
    this.received = { model: "", follower: "" };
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
    this.received = { model: "", follower: "" };
    this.append("system", sharing ? "You resumed what the model gets from this source." : "You paused what the model gets from this source. You still see everything.");
    if (!sharing) this.liveCall()?.addContext(this.pausedText());
  }

  private pausedText() {
    return "The user paused what you get from the open live source. What you know about it can be out of date, and its server's tools do not work until the user resumes.";
  }

  private isPaused(server: ConnectedServer): boolean {
    return !this.sharing && this.live?.server.url === server.url;
  }

  /** Why the model gets nothing from this server now, or undefined if it does. */
  withheld(server: ConnectedServer): string | undefined {
    return this.isPaused(server) ? this.pausedText() : undefined;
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
  private context({ frame, textOnly, brief, follower, automatic }: { frame?: string; textOnly?: boolean; brief?: boolean; follower?: boolean; automatic?: boolean } = {}): AgentContent[] {
    if (!this.live) return this.lastEnded ? [{ type: "text", text: this.endedText() }] : [];
    if (!this.sharing) return [{ type: "text", text: this.pausedText() }];
    let content = brief ? briefContext(this.live, MAX_APPEND) : liveContext(this.live, frame);
    if (textOnly) content = [{ type: "text", text: contextText(content) }];
    const { model, source } = this.live;
    const key = this.stateKey();
    const reader = follower ? "follower" : "model";
    if (frame || (key && key !== this.received[reader])) {
      const parts = [key && `live state (${STATE_WAY_LABELS[model!.way]})`, frame && "a video frame"].filter(Boolean).join(" and ");
      const text = `The model received ${parts} from ${source.title}`;
      if (automatic) {
        // One line for all the turns in which nothing happened, so that it does not bury what was said.
        const { id, count } = this.followEntry = { id: this.followEntry?.id ?? crypto.randomUUID(), count: (this.followEntry?.count ?? 0) + 1 };
        this.callbacks.onEntry({ id, timestamp: Date.now(), role: "received", provider: this.provider, content,
          text: count > 1 ? `${text}, ${count} times. This is the last` : text });
      } else this.append("received", text, content);
    }
    this.received[reader] = key;
    this.callbacks.onStateUsed?.();
    return content;
  }

  private stateKey(): string {
    const observation = this.sharing ? this.live?.model?.state.observation : undefined;
    return observation ? JSON.stringify(observation.content) : "";
  }

  private hasNewState(reader: "model" | "follower" = "model"): boolean {
    const key = this.stateKey();
    return Boolean(key) && key !== this.received[reader];
  }

  /** Asks the selected model one question with only this state: no tools, no video frame and no earlier messages. */
  async ask(question: string, state: ObservationContent[], signal: AbortSignal): Promise<string> {
    if (!this.live) throw new Error("No source is open.");
    if (!this.sharing) throw new Error("The model is paused.");
    const { text } = await this.requestTurn([{ role: "user", content: question }], liveContext(this.live, undefined, state), signal, []);
    return text || "No reply was returned.";
  }

  /** Tells a voice model the newest state while the user speaks, without asking it to answer. */
  private shareQuietly() {
    if (!this.liveCall() || !this.hasNewState()) return;
    this.quietlySharedAt = Date.now();
    // Only GPT-Live limits the length.
    this.liveCall()!.addContext(contextText(this.context({ textOnly: true, brief: !this.geminiCall() })));
  }

  /** The host runs its own turns in a call when they are to follow the live state closely. */
  private followedCall(): AstraWebRTC | undefined {
    return this.autoReact && this.callLive && this.automaticInterval < AUTOMATIC_INTERVAL_MS && this.astra && !this.astra.closed ? this.astra : undefined;
  }

  /** A line with a known id is replaced, because a transcript grows. It keeps the time it started. */
  private logCall(text: string, id: string = crypto.randomUUID()): void {
    const line = this.callLog.find((entry) => entry.id === id);
    if (line) line.text = text;
    else this.callLog = [...this.callLog.slice(1 - CALL_LOG_LINES), { id, at: Date.now(), text }];
  }

  private callPrompt(): string {
    const lines = this.callLog.map(({ at, text }) => `- ${Math.round((Date.now() - at) / 1_000)} s ago, ${text}`);
    return lines.length ? `${CALL_PROMPT}\n\nThe call so far, newest last:\n${lines.join("\n")}` : CALL_PROMPT;
  }

  /** The user goes first: what they say can change what the automatic turn is doing. */
  private userSpeaks(): void {
    this.lastSpokeAt = Date.now();
    this.interruptAutomaticTurn();
  }

  private interruptAutomaticTurn(): void {
    if (!this.agentWork?.automatic) return;
    this.agentWork.interrupted = true;
    this.agentWork.controller.abort();
  }

  private append(role: ModelFeedEntry["role"], text: string, content?: AgentContent[]): void {
    this.followEntry = null;
    this.callbacks.onEntry({ id: crypto.randomUUID(), timestamp: Date.now(), role, provider: this.provider, text, content });
  }

  // ==========================================================================
  // Turns
  // ==========================================================================

  async sendUserPrompt(prompt: string): Promise<void> {
    this.append("user", prompt);
    try {
      if (this.provider === "openai-astra-webrtc") {
        if (this.liveCall()) {
          this.userSpeaks();
          this.logCall(`the user wrote: ${JSON.stringify(prompt)}`);
          await this.promptLive(this.liveCall()!, prompt);
        } else this.append("system", "Start a live call to send a prompt to Astra.");
      } else if (this.provider === "gemini-live-ws" && this.apiKey) {
        if (this.geminiCall()) this.userSpeaks();
        await this.promptLive(this.getGeminiLive(), prompt);
      } else {
        this.userQueue.push(prompt);
        this.interruptAutomaticTurn();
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
    const untilAllowed = () => Math.max(this.lastAutomaticAt + this.automaticInterval, this.followedCall() || this.geminiCall() ? this.lastSpokeAt + SPEECH_PAUSE_MS : -Infinity) - Date.now();
    const wait = Math.max(AUTOMATIC_DELAY_MS, untilAllowed());
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      // The user spoke, or a turn failed, since this was planned. A timer can also fire a little early.
      if (untilAllowed() > 20 || this.geminiCall()?.busy) return this.scheduleAutomaticTurn();
      // The model may have received the change in a turn that ran meanwhile.
      if (!this.agentWork) this.startAutomaticTurn();
    }, wait);
  }

  private get automaticInterval(): number {
    // Each one makes this voice model speak.
    return this.provider === "gemini-live-ws" ? Math.max(AUTOMATIC_INTERVAL_MS, this.autoIntervalMs) : this.autoIntervalMs;
  }

  private startAutomaticTurn(): void {
    if (this.followedCall()) {
      if (!this.hasNewState("follower")) return;
      this.lastAutomaticAt = Date.now();
      this.startAgentTurn(this.callPrompt(), true);
      return;
    }
    if (!this.hasNewState() || (this.provider === "openai-astra-webrtc" && !this.callLive)) return;
    const live = this.provider === "openai-astra-webrtc" ? this.liveCall()
      : this.provider === "gemini-live-ws" && this.apiKey ? this.getGeminiLive() : undefined;
    if (!live && (this.provider === "openai-astra-webrtc" || (modelModes[this.provider].provider && !this.apiKey && !this.serverKeyReady))) return;
    this.lastAutomaticAt = Date.now();
    if (live) void this.promptLive(live, AUTOMATIC_PROMPT).catch((error) => { if (!live.closed) this.append("system", errorText(error)); });
    else this.startAgentTurn(this.automaticInterval < AUTOMATIC_INTERVAL_MS ? AUTOMATIC_PROMPT_OFTEN : AUTOMATIC_PROMPT, true);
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
    this.received = { model: "", follower: "" };
    if (!keepLiveCall) {
      this.astra?.close();
      this.astra = null;
    }
    if (!keepLiveCall || !this.geminiCall()) {
      this.geminiLive?.close();
      this.geminiLive = null;
    }
    if (!this.liveCall()) this.callbacks.onStatusChange(this.idleStatus());
  }

  private runNextAgentTurn(): void {
    if (this.agentWork) return;
    const prompt = this.userQueue.shift();
    if (prompt !== undefined) this.startAgentTurn(prompt, false);
    else if (this.hasNewState(this.followedCall() ? "follower" : "model")) this.scheduleAutomaticTurn();
  }

  private startAgentTurn(prompt: string, automatic: boolean): void {
    const work: AgentWork = this.agentWork = { controller: new AbortController(), automatic };
    if (!this.liveCall()) this.callbacks.onStatusChange("The model is working…");
    void this.runAgentTurn(prompt, work)
      .catch((error) => {
        if (work.controller.signal.aborted) return;
        this.append("system", errorText(error));
        // Turns that follow each other closely would repeat the error just as often.
        if (automatic) this.lastAutomaticAt = Date.now() + AUTOMATIC_INTERVAL_MS;
      })
      .finally(() => {
        if (this.agentWork !== work) return;
        this.agentWork = null;
        if (!this.liveCall()) this.callbacks.onStatusChange(this.idleStatus());
        this.runNextAgentTurn();
      });
  }

  private remember(automatic: boolean, messages: AgentMessage[]): void {
    // Earlier images cost a lot and are out of date.
    const kept = messages.map((message) => message.role === "tool" ? { ...message, images: undefined } : message);
    const turns = [...this.history, { automatic, messages: kept }];
    this.history = turns.filter((turn, index) =>
      turns.slice(index + 1).filter((later) => later.automatic === turn.automatic).length < KEPT_TURNS);
  }

  private async runAgentTurn(prompt: string, work: AgentWork): Promise<void> {
    const { automatic, controller: { signal } } = work;
    /** The call that this turn follows the live state for. Its voice speaks what the turn writes. */
    const call = automatic ? this.followedCall() : undefined;
    let spoken = false;
    const speak = (text: string) => {
      if (!text.trim() || text.includes(NOTHING_TO_SAY) || spoken) return;
      spoken = true;
      call!.say(text.trim());
      this.append("action", `Passed to the voice: ${text.trim()}`);
      this.logCall(`you had the voice say: ${JSON.stringify(text.trim())}`);
    };
    // The log in the prompt covers the call so far. It would be out of date in later turns.
    const messages: AgentMessage[] = [{ role: "user", content: prompt }];
    const earlier = call ? [] : this.history.flatMap((turn) => turn.messages);
    const finish = (text: string) => this.remember(automatic, [...messages, { role: "assistant", content: text }]);
    /** Messages up to the last step whose tool results are all in. */
    let complete = messages.length;
    try {
      for (let step = 0; step < MAX_STEPS; step += 1) {
        const frame = await this.sampleFrame(signal);
        signal.throwIfAborted();
        const { text, toolCalls } = await this.requestTurn([...earlier, ...messages], this.context({ frame, follower: Boolean(call), automatic }), signal);
        signal.throwIfAborted();
        if (call && !toolCalls.length) return speak(text);
        if (!toolCalls.length) {
          if (automatic && text.trim() === NOTHING_TO_SAY) {
            if (complete > 1) finish(text);
            return;
          }
          this.append("model", text || "No reply was returned.");
          finish(text || "No reply was returned.");
          return;
        }
        messages.push({ role: "assistant", content: text, toolCalls });
        for (const toolCall of toolCalls) {
          if (call) this.logToolCall(toolCall);
          // The state moved on while the model thought. A tool that refuses for that reason also keeps the voice from saying it.
          const result = await this.executeTool(toolCall, signal, call && (() => speak(text)));
          messages.push({ role: "tool", toolCallId: toolCall.id, name: toolCall.name, content: result.text, images: result.images, isError: result.isError });
          call?.addContext(`While the host followed the live source for the user, it called ${toolCall.name} with ${JSON.stringify(toolCall.arguments)}. ${result.isError ? "It failed." : "It worked."}`);
        }
        // The next turn sees what came of it, with newer state.
        if (spoken) return;
        complete = messages.length;
      }
    } catch (error) {
      // What it already did still happened.
      if (!call && work.interrupted && complete > 1) {
        this.remember(automatic, [...messages.slice(0, complete), { role: "assistant", content: "[The user spoke, so this turn ended here.]" }]);
      }
      throw error;
    }
    if (call) return;
    this.append("system", `The model reached the limit of ${MAX_STEPS} steps.`);
    finish("Reached the step limit before completing the request.");
  }

  /** Before the call runs, so that a turn that is interrupted meanwhile is not forgotten. */
  private logToolCall({ name, arguments: args }: AgentToolCall): void {
    this.logCall(`you called ${name} with ${JSON.stringify(args)}`);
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
    // A script answers with tools, so it has no answer for a question about one state.
    if (!provider && !(this.scripted && tools.length)) return mockTurn({ messages, tools, context });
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
    return this.provider === "gemini-live-ws" ? "" : this.model;
  }

  /** Calls the server's tool, then lets the host open the source it may refer to. `worked` runs as soon as the tool has returned. */
  private async executeTool(call: AgentToolCall, signal: AbortSignal, worked?: () => void): Promise<ToolOutcome> {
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
      if (!result.isError) worked?.();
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
        // The voice model acts on what the user said, so a turn from before that is out of date.
        this.userSpeaks();
        this.logToolCall(call);
        const { text: said, images, isError } = await this.executeTool(call, signal);
        const text = images.length ? `${said}\n[${images.length} pictures, which this kind of model cannot get from a tool]` : said;
        const liveState = contextText(this.context({ textOnly: true }));
        return { [isError ? "error" : "result"]: text, ...(liveState && { live_state: liveState }) };
      },
      status: this.callbacks.onStatusChange,
      callState: (state: LiveCallState) => {
        this.callLive = state === "live";
        if (state === "ending" || state === "ended") this.cancelAutomaticTurn();
        // Also for a state that came while the call was connecting.
        if (state === "live" && this.live) this.scheduleAutomaticTurn();
        this.callbacks.onCallStateChange?.(state);
      },
      videoAttached: (attached: boolean) => this.callbacks.onCallVideoChange?.(attached),
      transcript: (role: "user" | "model", id: string, text: string) => {
        this.logCall(`${role === "user" ? "the user" : "the voice"} said: ${JSON.stringify(text)}`, id);
        if (role === "user") {
          this.userSpeaks();
          // Gemini's transcript can come after its answer has begun. `speech` tells sooner.
          if (!this.geminiCall() && (id !== this.lastUtterance || Date.now() - this.quietlySharedAt >= SPEECH_STATE_MS)) this.shareQuietly();
          this.lastUtterance = id;
        }
        if (id !== this.lastLine) this.followEntry = null;
        this.lastLine = id;
        this.callbacks.onEntry({ id, role, timestamp: Date.now(), provider: this.provider, text });
      },
      speech: () => this.shareQuietly(),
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
