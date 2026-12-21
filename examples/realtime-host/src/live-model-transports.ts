import type { LiveServerMessage } from "@google/genai";
import {
  ASTRA_MODEL,
  GEMINI_LIVE_MODEL,
  functionArguments,
  type AgentTool,
  type AgentToolCall,
} from "./agent-protocol";

type JsonObject = Record<string, unknown>;
type LiveResult = Record<string, unknown>;

interface TransportOptions {
  apiKey: string;
  model: string;
  enableMic: boolean;
  instructions: string;
  tools: () => AgentTool[];
  execute: (call: AgentToolCall, signal: AbortSignal) => Promise<LiveResult>;
  status: (status: string) => void;
  reply: (text: string) => void;
  error: (text: string) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function waitForRemoteVideo(session: {
  mediaStream: MediaStream | null;
  onMediaStream: (listener: (stream: MediaStream) => void) => () => void;
}, signal: AbortSignal): Promise<void> {
  if (session.mediaStream?.getVideoTracks().length || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(done, 3_000);
    const unsubscribe = session.onMediaStream((stream) => {
      if (stream.getVideoTracks().length) queueMicrotask(done);
    });
    signal.addEventListener("abort", done, { once: true });
  });
}

export class CameraFrameSampler {
  private readonly video = document.createElement("video");
  private readonly canvas = document.createElement("canvas");

  constructor() {
    this.video.muted = true;
    this.video.playsInline = true;
  }

  setStream(stream: MediaStream | null): void {
    if (this.video.srcObject === stream) return;
    this.video.srcObject = stream;
    if (stream) void this.video.play().catch(() => {});
  }

  read(): string | undefined {
    const video = this.video;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return;
    const scale = Math.min(1, 640 / video.videoWidth);
    this.canvas.width = Math.round(video.videoWidth * scale);
    this.canvas.height = Math.round(video.videoHeight * scale);
    const context = this.canvas.getContext("2d");
    if (!context) return;
    context.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
    return this.canvas.toDataURL("image/jpeg", 0.78).split(",")[1];
  }

  async readWhenReady(signal: AbortSignal): Promise<string | undefined> {
    const deadline = Date.now() + 1_500;
    do {
      if (signal.aborted || !this.video.srcObject) return;
      const frame = this.read();
      if (frame) return frame;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
  }
}

function waitForIce(pc: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  if (pc.iceGatheringState === "complete" || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", changed);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const changed = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, 1_500);
    pc.addEventListener("icegatheringstatechange", changed);
    signal.addEventListener("abort", finish, { once: true });
  });
}

interface AstraEvent {
  type: string;
  event?: AstraEvent;
  item?: { type?: string; call_id?: string; name?: string; arguments?: unknown };
  response_id?: string;
  response?: { id?: string; status?: string };
  call_id?: string;
  name?: string;
  arguments?: unknown;
  delta?: string;
  text?: string;
  transcript?: string;
  error?: { message?: string };
}

export class AstraWebRTC {
  private readonly controller = new AbortController();
  private readonly pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  private readonly data = this.pc.createDataChannel("oai-events");
  private readonly audio = document.createElement("audio");
  private readonly videoSender = this.pc.addTransceiver("video", { direction: "sendonly" }).sender;
  private readonly audioSender = this.pc.addTransceiver("audio", { direction: "sendrecv" }).sender;
  private readonly ready: Promise<void>;
  private readonly pending = new Map<string, Map<string, AgentToolCall>>();
  private directRealtime = false;
  private sessionReady = false;
  private microphone: MediaStream | null = null;
  private videoTrack: MediaStreamTrack | null = null;
  private responseId = "";
  private transcript = "";
  private transcriptTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: TransportOptions, stream: MediaStream | null) {
    this.audio.autoplay = true;
    this.pc.ontrack = ({ streams, track }) => {
      if (track.kind === "audio") {
        this.audio.srcObject = streams[0] ?? new MediaStream([track]);
        void this.audio.play().catch(() => {});
      }
    };

    const started = new Promise<void>((resolve, reject) => {
      const signal = this.controller.signal;
      const timeout = setTimeout(() => reject(new Error("Timed out starting OpenAI Live")), 35_000);
      const cleanup = () => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", aborted);
      };
      const aborted = () => {
        cleanup();
        reject(signal.reason);
      };
      signal.addEventListener("abort", aborted, { once: true });
      this.data.onmessage = ({ data }) => {
        try {
          const event = JSON.parse(data) as AstraEvent;
          if (event.type === "session.started" || event.type === "session.created") {
            this.directRealtime = event.type === "session.created";
            this.sessionReady = true;
            this.updateTools();
            this.options.status("GPT-6.3 Astra WebRTC connected");
            cleanup();
            resolve();
          } else {
            this.handleEvent(event.event ?? event);
          }
        } catch (error) {
          this.options.error(`OpenAI Live event failed: ${errorText(error)}`);
        }
      };
      this.data.onclose = () => this.closeWithError("OpenAI Live data channel closed.");
      this.data.onerror = () => this.closeWithError("OpenAI Live data channel failed.");
    });

    this.setStream(stream);
    options.status("Connecting to GPT-6.3 Astra over WebRTC…");
    this.ready = Promise.all([this.negotiate(), started]).then(() => {});
    void this.ready.catch((error) => {
      if (!this.controller.signal.aborted) this.closeWithError(errorText(error));
    });
  }

  private async negotiate(): Promise<void> {
    const signal = this.controller.signal;
    if (this.options.enableMic) {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (signal.aborted) {
        microphone.getTracks().forEach((track) => track.stop());
        signal.throwIfAborted();
      }
      this.microphone = microphone;
      await this.audioSender.replaceTrack(microphone.getAudioTracks()[0] ?? null);
    }
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await waitForIce(this.pc, signal);
    const sdp = this.pc.localDescription?.sdp;
    if (!sdp) throw new Error("Missing WebRTC SDP offer");
    const response = await fetch("/api/v1/live/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sdp,
        apiKey: this.options.apiKey || undefined,
        model: this.options.model || ASTRA_MODEL,
        enableMic: this.options.enableMic,
      }),
      signal,
    });
    const data = await response.json();
    if (!response.ok || !data.sdp) throw new Error(data.error || "Missing WebRTC SDP answer");
    await this.pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
  }

  get closed(): boolean {
    return this.controller.signal.aborted;
  }

  setStream(stream: MediaStream | null): void {
    const track = stream?.getVideoTracks()[0] ?? null;
    if (this.videoTrack === track || this.closed) return;
    this.videoTrack = track;
    void this.videoSender.replaceTrack(track).catch((error) => {
      if (!this.closed) this.options.error(`Could not attach camera track: ${errorText(error)}`);
    });
  }

  updateTools(): void {
    if (!this.sessionReady || this.data.readyState !== "open") return;
    const tools = this.options.tools().map((tool) => ({ type: "function", ...tool, strict: false }));
    this.send({
      type: "session.update",
      session: this.directRealtime
        ? { type: "realtime", instructions: this.options.instructions, tools }
        : { delegation: { type: "responses", responses: { instructions: this.options.instructions, tools } } },
    });
  }

  async prompt(text: string): Promise<void> {
    await this.ready;
    this.controller.signal.throwIfAborted();
    this.sendItem({ type: "message", role: "user", content: [{ type: "input_text", text }] });
    this.send({ type: "response.create" });
  }

  private handleEvent(event: AstraEvent): void {
    if (event.type === "error") {
      this.options.error(event.error?.message ?? "OpenAI Live reported an error.");
      return;
    }
    if (event.type === "session.output_transcript.delta" && event.delta) {
      this.transcript += event.delta;
      clearTimeout(this.transcriptTimer);
      this.transcriptTimer = setTimeout(() => {
        if (this.transcript.trim()) this.options.reply(this.transcript.trim());
        this.transcript = "";
      }, 700);
    }
    if (event.type === "response.created") this.responseId = event.response?.id ?? "";
    const completedItem = event.type === "response.output_item.done" && event.item?.type === "function_call";
    const call = completedItem ? event.item : event.type === "response.function_call_arguments.done" ? event : undefined;
    const id = call?.call_id;
    const responseId = event.response_id ?? this.responseId;
    if (id && call.name) {
      const calls = this.pending.get(responseId) ?? new Map<string, AgentToolCall>();
      try {
        calls.set(id, { id, name: call.name, arguments: functionArguments(call.arguments ?? {}) });
      } catch {
        calls.set(id, { id, name: call.name, arguments: {} });
      }
      this.pending.set(responseId, calls);
    }
    if (event.type === "response.completed" || event.type === "response.done") {
      const key = event.response?.id ?? responseId;
      const calls = this.pending.get(key) ?? this.pending.get("");
      this.pending.delete(key);
      this.pending.delete("");
      if (calls && (!event.response?.status || event.response.status === "completed")) {
        void this.finishTools([...calls.values()]).catch((error) => {
          if (!this.closed) this.options.error(errorText(error));
        });
      }
    }
    if (event.type === "response.failed" || event.type === "response.incomplete") {
      this.pending.delete(event.response?.id ?? responseId);
      this.options.error(`OpenAI Live response ${event.type.slice("response.".length)}.`);
    }
    if (/^response\.(?:output_)?(?:text|audio_transcript)\.done$/.test(event.type) ||
        event.type === "output_audio_transcript.done") {
      const text = event.text || event.transcript;
      if (text) this.options.reply(text);
    }
  }

  private async finishTools(calls: AgentToolCall[]): Promise<void> {
    for (const call of calls) {
      const result = await this.options.execute(call, this.controller.signal);
      if (this.closed) return;
      this.sendItem({ type: "function_call_output", call_id: call.id, output: JSON.stringify(result) });
    }
    this.send({ type: "response.create" });
  }

  private sendItem(item: JsonObject): void {
    this.send({ type: this.directRealtime ? "conversation.item.create" : "response.item.create", item });
  }

  private send(event: JsonObject): void {
    if (this.data.readyState === "open") this.data.send(JSON.stringify(event));
  }

  private closeWithError(message: string): void {
    if (this.closed) return;
    this.options.error(message);
    this.close();
  }

  close(): void {
    this.controller.abort();
    clearTimeout(this.transcriptTimer);
    this.data.close();
    this.pc.close();
    this.audio.srcObject = null;
    this.microphone?.getTracks().forEach((track) => track.stop());
    this.pending.clear();
  }
}

export class GeminiLiveSocket {
  private readonly controller = new AbortController();
  private readonly socket: WebSocket;
  private readonly ready: Promise<void>;
  private readonly legacy: boolean;
  private readonly supportsToolUpdates: boolean;
  private timer: ReturnType<typeof setInterval> | undefined;
  private text = "";
  private transcript = "";
  private frameSentAt = 0;
  private cancelledCalls = new Set<string>();
  private setupComplete = false;
  private lastTools = "";

  constructor(private readonly options: TransportOptions, private readonly sampler: CameraFrameSampler) {
    const modelId = (options.model || GEMINI_LIVE_MODEL).replace(/^models\//, "");
    this.legacy = modelId === "gemini-2.0-flash-exp";
    this.supportsToolUpdates = modelId === "gemini-4-live" || modelId === "gemini-live-1";
    const url = new URL("wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent");
    url.searchParams.set("key", options.apiKey);
    this.socket = new WebSocket(url);
    this.socket.binaryType = "arraybuffer";
    options.status("Connecting to Gemini Live…");
    this.ready = new Promise<void>((resolve, reject) => {
      const signal = this.controller.signal;
      const timeout = setTimeout(() => reject(new Error("Timed out starting Gemini Live")), 15_000);
      const cleanup = () => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", aborted);
      };
      const aborted = () => {
        cleanup();
        reject(signal.reason);
      };
      signal.addEventListener("abort", aborted, { once: true });
      this.socket.onopen = () => {
        const tools = this.declarations();
        this.lastTools = JSON.stringify(tools);
        this.send({
          setup: {
            model: `models/${modelId}`,
            generationConfig: { responseModalities: [this.legacy ? "TEXT" : "AUDIO"] },
            ...(this.legacy ? {} : { outputAudioTranscription: {} }),
            systemInstruction: { parts: [{ text: options.instructions }] },
            tools,
          },
        });
      };
      this.socket.onmessage = ({ data }) => {
        try {
          const message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data)) as LiveServerMessage;
          if (message.setupComplete) {
            cleanup();
            this.setupComplete = true;
            this.updateTools();
            options.status("Gemini Live connected · 1 fps video");
            this.sendFrame();
            this.timer = setInterval(() => this.sendFrame(), 1_000);
            resolve();
          }
          this.handleMessage(message);
        } catch (error) {
          options.error(`Gemini Live event failed: ${errorText(error)}`);
        }
      };
      this.socket.onerror = () => this.closeWithError("Gemini Live connection failed. Check the browser key and model access.");
      this.socket.onclose = ({ code }) => this.closeWithError(`Gemini Live disconnected (${code}). Check the browser key and model access.`);
    });
    void this.ready.catch((error) => {
      if (!this.closed) this.closeWithError(errorText(error));
    });
  }

  get closed(): boolean {
    return this.controller.signal.aborted;
  }

  private declarations() {
    return [{
      functionDeclarations: this.options.tools().map(({ name, description, parameters }) => ({
        name, description, parametersJsonSchema: parameters,
      })),
    }];
  }

  updateTools(): void {
    if (!this.setupComplete || !this.supportsToolUpdates || this.closed) return;
    const tools = this.declarations();
    const serialized = JSON.stringify(tools);
    if (serialized === this.lastTools) return;
    this.send({ contextUpdate: { tools: { tools } } });
    this.lastTools = serialized;
  }

  async prompt(text: string): Promise<void> {
    await this.ready;
    this.controller.signal.throwIfAborted();
    if (!this.frameSentAt) this.sendFrame(await this.sampler.readWhenReady(this.controller.signal));
    this.send(this.legacy
      ? { clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } }
      : { realtimeInput: { text } });
  }

  private sendFrame(frame?: string): void {
    if (this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 256_000 ||
        Date.now() - this.frameSentAt < 1_000) return;
    const data = frame ?? this.sampler.read();
    if (!data) return;
    const image = { mimeType: "image/jpeg", data };
    this.send({ realtimeInput: this.legacy ? { mediaChunks: [image] } : { video: image } });
    this.frameSentAt = Date.now();
  }

  private handleMessage(message: LiveServerMessage): void {
    const content = message.serverContent;
    for (const part of content?.modelTurn?.parts ?? []) {
      if (!part.thought && part.text) this.text += part.text;
    }
    this.transcript += content?.outputTranscription?.text ?? "";
    if (content?.turnComplete || content?.interrupted) {
      const reply = (this.text || this.transcript).trim();
      if (reply) this.options.reply(reply);
      this.text = "";
      this.transcript = "";
    }
    for (const id of message.toolCallCancellation?.ids ?? []) this.cancelledCalls.add(id);
    const calls = message.toolCall?.functionCalls;
    if (calls?.length) {
      void this.finishTools(calls).catch((error) => {
        if (!this.closed) this.options.error(errorText(error));
      });
    }
    if (message.goAway) this.options.status("Gemini Live session is ending");
  }

  private async finishTools(calls: NonNullable<NonNullable<LiveServerMessage["toolCall"]>["functionCalls"]>): Promise<void> {
    const functionResponses = [];
    for (const { id, name, args } of calls) {
      if (!name || (id && this.cancelledCalls.delete(id))) continue;
      const response = await this.options.execute({ id: id ?? crypto.randomUUID(), name, arguments: args ?? {} }, this.controller.signal);
      if (this.closed) return;
      if (name === "channels_open" && !response.error) this.sendFrame();
      if (!id || !this.cancelledCalls.delete(id)) functionResponses.push({ id, name, response });
    }
    if (functionResponses.length) this.send({ toolResponse: { functionResponses } });
  }

  private send(message: JsonObject): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private closeWithError(message: string): void {
    if (this.closed) return;
    this.options.error(message);
    this.close();
  }

  close(): void {
    this.controller.abort();
    clearInterval(this.timer);
    this.socket.close();
    this.cancelledCalls.clear();
  }
}
