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

export type LiveCallState = "idle" | "connecting" | "live" | "ending" | "ended";

interface TransportOptions {
  apiKey: string;
  model: string;
  enableMic: boolean;
  instructions: string;
  tools: () => AgentTool[];
  execute: (call: AgentToolCall, signal: AbortSignal) => Promise<LiveResult>;
  status: (status: string) => void;
  callState?: (state: LiveCallState) => void;
  transcript?: (speaker: "user" | "model", id: string, text: string) => void;
  videoAttached?: (attached: boolean) => void;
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

export class FrameSampler {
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

const AUDIO_RATE = 16_000;

/** Turns a stream's sound into the 16-bit PCM that Gemini Live takes. */
class AudioSampler {
  private context?: AudioContext;
  private track?: MediaStreamTrack;

  constructor(private readonly send: (base64: string) => void) {}

  setStream(stream: MediaStream | null): void {
    const track = stream?.getAudioTracks().find(({ readyState }) => readyState === "live");
    if (track === this.track) return;
    void this.context?.close();
    this.context = undefined;
    this.track = track;
    if (!track) return;
    const context = this.context = new AudioContext({ sampleRate: AUDIO_RATE });
    const processor = context.createScriptProcessor(2_048, 1, 1);
    processor.onaudioprocess = ({ inputBuffer }) => this.send(pcm16(inputBuffer.getChannelData(0)));
    context.createMediaStreamSource(new MediaStream([track])).connect(processor);
    // It only runs when connected. Its output stays silent.
    processor.connect(context.destination);
  }
}

export function pcm16(samples: Float32Array): string {
  const view = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, index) => view.setInt16(index * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true));
  return btoa(String.fromCharCode(...new Uint8Array(view.buffer)));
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
  delegation_id?: string | null;
  item?: { type?: string; call_id?: string; name?: string; arguments?: unknown };
  response_id?: string;
  response?: { id?: string };
  delta?: string;
  start_ms?: number;
  end_ms?: number;
  reason?: string;
  error?: { message?: string };
}

type TranscriptSpeaker = "user" | "model";
type TranscriptCaption = { id: string; text: string; endMs: number };
type PendingToolCall = Omit<AgentToolCall, "arguments"> & { arguments: unknown };
type DelegatedResponse = { id: string; calls: Map<string, PendingToolCall> };

/** One append holds at most 500 tokens. */
export const MAX_APPEND = 1_200;
const clipAppend = (text: string) => text.length > MAX_APPEND ? `${text.slice(0, MAX_APPEND)}… [shortened by the host]` : text;

/** Takes the user's voice and the source's video. It has no input for other sound, so a source's audio is not sent. */
export class AstraWebRTC {
  private readonly controller = new AbortController();
  private readonly pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  private readonly audio = document.createElement("audio");
  private readonly audioSender = this.pc.addTransceiver("audio", { direction: "sendrecv" }).sender;
  // Negotiate the outgoing slot while the call is still audio-only.
  private readonly video = this.pc.addTransceiver("video", { direction: "sendonly" });
  private readonly videoSender = this.video.sender;
  private readonly data = this.pc.createDataChannel("oai-events");
  private readonly ready: Promise<void>;
  private readonly pending = new Map<string, DelegatedResponse>();
  private readonly captions = new Map<TranscriptSpeaker, TranscriptCaption>();
  private resolveStarted!: () => void;
  private sessionReady = false;
  private microphone: MediaStream | null = null;
  private videoTrack: MediaStreamTrack | null = null;
  private replacingVideo: Promise<boolean> = Promise.resolve(false);
  private lastTools = "";
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  private ending = false;
  private disposed = false;

  constructor(private readonly options: TransportOptions, stream: MediaStream | null) {
    this.audio.autoplay = true;
    this.pc.ontrack = ({ streams, track }) => {
      if (track.kind === "audio" && !this.closed) {
        this.audio.srcObject = streams[0] ?? new MediaStream([track]);
        void this.audio.play().catch((error) => {
          if (!this.closed) this.options.error(`Could not play call audio: ${errorText(error)}`);
        });
      }
    };
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === "failed") this.closeWithError("OpenAI Live WebRTC connection failed.");
    };
    this.data.onmessage = ({ data }) => {
      try {
        this.handleEvent(JSON.parse(data) as AstraEvent);
      } catch (error) {
        this.options.error(`OpenAI Live event failed: ${errorText(error)}`);
      }
    };
    this.data.onclose = () => this.closeWithError("OpenAI Live data channel closed.");
    this.data.onerror = () => this.closeWithError("OpenAI Live data channel failed.");

    const signal = this.controller.signal;
    const started = new Promise<void>((resolve, reject) => {
      this.resolveStarted = resolve;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    options.callState?.("connecting");
    options.status("Connecting to GPT-Live…");
    const timeout = setTimeout(() => this.closeWithError("Timed out starting OpenAI Live."), 35_000);
    this.ready = Promise.all([this.negotiate(), started]).then(() => {
      signal.throwIfAborted();
      this.sessionReady = true;
      this.updateTools();
      this.options.callState?.("live");
      this.options.status(this.options.enableMic ? "Live call · Speak to Astra" : "Live call · Microphone off");
    }).finally(() => clearTimeout(timeout));
    void this.ready.catch((error) => {
      if (!this.closed) this.closeWithError(errorText(error));
    });
    void this.setStream(stream);
  }

  private async negotiate(): Promise<void> {
    const signal = this.controller.signal;
    if (this.options.enableMic) {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone access requires HTTPS or localhost.");
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (signal.aborted) {
        microphone.getTracks().forEach((track) => track.stop());
        signal.throwIfAborted();
      }
      this.microphone = microphone;
      const track = microphone.getAudioTracks()[0];
      if (!track) throw new Error("No microphone audio track was available.");
      await this.audioSender.replaceTrack(track);
    }
    const codecs = RTCRtpReceiver.getCapabilities?.("video")?.codecs ?? [];
    const h264 = (codec: RTCRtpCodec) => codec.mimeType.toLowerCase() === "video/h264";
    if (codecs.some(h264)) {
      this.video.setCodecPreferences?.([...codecs.filter(h264), ...codecs.filter((codec) => !h264(codec))]);
    }
    signal.throwIfAborted();
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await waitForIce(this.pc, signal);
    signal.throwIfAborted();
    const sdp = this.pc.localDescription?.sdp;
    if (!sdp) throw new Error("Missing WebRTC SDP offer");
    if (!/^a=rtpmap:\d+ H264\//im.test(sdp)) {
      throw new Error("This browser did not offer H.264 video, which GPT-Live requires for sharing feeds.");
    }

    const tools = this.options.tools();
    this.lastTools = JSON.stringify(tools);
    const response = await fetch("/api/v1/live/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sdp,
        apiKey: this.options.apiKey || undefined,
        model: this.options.model || ASTRA_MODEL,
        enableMic: this.options.enableMic,
        tools,
      }),
      signal,
    });
    const data = await response.json();
    if (!response.ok || typeof data.sdp !== "string") throw new Error(data.error || "Missing WebRTC SDP answer");
    await this.pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
  }

  get closed(): boolean {
    return this.controller.signal.aborted;
  }

  setMicMuted(muted: boolean): void {
    for (const track of this.microphone?.getAudioTracks() ?? []) track.enabled = !muted;
  }

  setStream(stream: MediaStream | null): Promise<boolean> {
    const track = stream?.getVideoTracks().find((item) => item.readyState === "live") ?? null;
    if (this.closed) return Promise.resolve(false);
    if (this.videoTrack === track) return this.replacingVideo;
    this.videoTrack?.removeEventListener("ended", this.onVideoEnded);
    this.videoTrack = track;
    track?.addEventListener("ended", this.onVideoEnded, { once: true });
    this.options.videoAttached?.(false);

    const replacement = this.replacingVideo.then(async () => {
      await this.ready;
      if (this.closed || this.replacingVideo !== replacement) return false;
      if (track && this.video.currentDirection !== "sendonly" && this.video.currentDirection !== "sendrecv") {
        throw new Error("The OpenAI WebRTC answer did not accept incoming video.");
      }
      await this.videoSender.replaceTrack(track);
      if (this.closed || this.replacingVideo !== replacement) return false;
      this.send({
        type: "session.instructions.append",
        delegation_id: null,
        content: track
          ? "A live source is sharing video. Use the newest frames for questions about the current view. Do not announce this change."
          : "The live source stopped sharing video. Treat earlier frames as history. Do not announce this change.",
      });
      this.options.videoAttached?.(Boolean(track));
      return Boolean(track);
    }).catch((error) => {
      if (!this.closed && this.sessionReady && this.replacingVideo === replacement) {
        this.options.error(`Could not share the video: ${errorText(error)}`);
        this.videoTrack?.removeEventListener("ended", this.onVideoEnded);
        this.videoTrack = null;
      }
      return false;
    });
    this.replacingVideo = replacement;
    return replacement;
  }

  private readonly onVideoEnded = () => { void this.setStream(null); };

  updateTools(): void {
    if (!this.sessionReady || this.closed) return;
    const tools = this.options.tools();
    const signature = JSON.stringify(tools);
    if (signature === this.lastTools) return;
    this.lastTools = signature;
    this.send({
      type: "session.update",
      session: { delegation: { type: "responses", responses: {
        tools: tools.map((tool) => ({ type: "function", ...tool, strict: false })),
      } } },
    });
  }

  /** `getText` runs when the message is sent, so that a pause until then counts. */
  async prompt(getText: () => string): Promise<void> {
    await this.ready;
    this.controller.signal.throwIfAborted();
    this.send({ type: "response.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: getText() }] } });
    this.send({ type: "response.create" });
  }

  /** Background information. The model does not answer it, and does not treat it as instructions. */
  addContext(text: string): void {
    void this.ready.then(() => this.send({ type: "session.thinking.append", delegation_id: null, content: clipAppend(text) }), () => {});
  }

  /** The model says this to the user, in about these words. */
  say(text: string): void {
    void this.ready.then(() => this.send({ type: "session.commentary.append", delegation_id: null, content: clipAppend(text) }), () => {});
  }

  private handleEvent(event: AstraEvent): void {
    if (event.type === "session.closed") {
      if (!this.ending) this.options.status(`Live call ended${event.reason === "expired" ? " · Time limit reached" : ""}`);
      this.close();
      return;
    }
    if (this.closed) return;
    switch (event.type) {
      case "session.started":
        this.resolveStarted();
        break;
      case "session.input_transcript.delta":
        this.caption("user", event);
        break;
      case "session.output_transcript.delta":
        this.caption("model", event);
        break;
      case "response.event":
        if (event.event) this.handleResponse(event.delegation_id ?? "", event.event);
        break;
      case "error":
        this.options.error(event.error?.message ?? "OpenAI Live reported an error.");
        break;
    }
  }

  private caption(speaker: TranscriptSpeaker, event: AstraEvent): void {
    if (!event.delta) return;
    const startMs = event.start_ms ?? (this.captions.get(speaker)?.endMs ?? 0);
    let caption = this.captions.get(speaker);
    if (!caption || startMs - caption.endMs > 900) {
      caption = { id: crypto.randomUUID(), text: "", endMs: startMs };
      this.captions.set(speaker, caption);
    }
    caption.text += event.delta;
    caption.endMs = event.end_ms ?? startMs;
    this.options.transcript?.(speaker, caption.id, caption.text);
  }

  private handleResponse(delegationId: string, event: AstraEvent): void {
    if (event.type === "response.created" && event.response?.id) {
      this.pending.set(delegationId, { id: event.response.id, calls: new Map() });
    }
    const response = this.pending.get(delegationId);
    const responseId = event.response?.id ?? event.response_id;
    if (responseId && response?.id !== responseId && event.type !== "error") return;
    if (event.type === "response.output_item.done" && event.item?.type === "function_call" && response) {
      const { call_id: id, name, arguments: args } = event.item;
      if (id && name) response.calls.set(id, { id, name, arguments: args });
    }
    if (event.type === "response.completed" && response) {
      this.pending.delete(delegationId);
      if (response.calls.size) {
        void this.finishTools([...response.calls.values()]).catch((error) => {
          if (!this.closed) this.options.error(errorText(error));
        });
      }
    }
    if (event.type === "response.failed" || event.type === "response.incomplete" || event.type === "error") {
      this.pending.delete(delegationId);
      this.options.error(event.error?.message ?? `OpenAI Live backend event: ${event.type}.`);
    }
  }

  private async finishTools(calls: PendingToolCall[]): Promise<void> {
    for (const call of calls) {
      let result: LiveResult;
      try {
        const args = functionArguments(call.arguments ?? {});
        result = await this.options.execute({ ...call, arguments: args }, this.controller.signal);
      } catch (error) {
        result = { error: errorText(error) };
      }
      if (this.closed) return;
      this.send({ type: "response.item.create", item: { type: "function_call_output", call_id: call.id, output: JSON.stringify(result) } });
    }
    this.send({ type: "response.create" });
  }

  private send(event: JsonObject): void {
    if (this.data.readyState === "open") this.data.send(JSON.stringify({ ...event, event_id: crypto.randomUUID() }));
  }

  hangUp(): void {
    if (this.closed) return;
    if (!this.sessionReady || this.data.readyState !== "open") {
      this.close();
      return;
    }
    this.ending = true;
    this.controller.abort();
    this.releaseMedia();
    void this.videoSender.replaceTrack(null).catch(() => {});
    this.options.callState?.("ending");
    this.closeTimer = setTimeout(() => this.close(), 2_000);
    this.send({ type: "session.close" });
  }

  private closeWithError(message: string): void {
    if (this.disposed) return;
    if (!this.ending) {
      this.options.status(message);
      this.options.error(message);
    }
    this.close();
  }

  private releaseMedia(): void {
    this.audio.srcObject = null;
    this.microphone?.getTracks().forEach((track) => track.stop());
    this.microphone = null;
    this.videoTrack?.removeEventListener("ended", this.onVideoEnded);
    this.videoTrack = null;
    this.options.videoAttached?.(false);
  }

  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.abort();
    clearTimeout(this.closeTimer);
    this.releaseMedia();
    this.data.close();
    this.pc.close();
    this.pending.clear();
    this.options.callState?.("ended");
  }
}

const LIVE_MEDIA_NOTE = "The user writes to you. All sound and video you receive comes from the live source, never from the user.";

/** Takes the source's video at 1 fps and its audio. */
export class GeminiLiveSocket {
  private readonly controller = new AbortController();
  private readonly socket: WebSocket;
  private readonly ready: Promise<void>;
  private readonly legacy: boolean;
  private readonly supportsToolUpdates: boolean;
  private readonly audio = new AudioSampler((data) => {
    if (this.setupComplete && this.socket.bufferedAmount < 256_000) {
      this.send({ realtimeInput: { audio: { mimeType: `audio/pcm;rate=${AUDIO_RATE}`, data } } });
    }
  });
  private timer: ReturnType<typeof setInterval> | undefined;
  private text = "";
  private transcript = "";
  private frameSentAt = 0;
  private cancelledCalls = new Set<string>();
  private setupComplete = false;
  private lastTools = "";

  constructor(private readonly options: TransportOptions, private readonly sampler: FrameSampler) {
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
            systemInstruction: { parts: [{ text: `${options.instructions} ${LIVE_MEDIA_NOTE}` }] },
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
            options.status("Gemini Live connected");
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

  setStream(stream: MediaStream | null): void {
    if (!this.legacy) this.audio.setStream(stream);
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

  /** `getText` runs when the message is sent, so that a pause until then counts. */
  async prompt(getText: () => string): Promise<void> {
    await this.ready;
    this.controller.signal.throwIfAborted();
    if (!this.frameSentAt) this.sendFrame(await this.sampler.readWhenReady(this.controller.signal));
    const text = getText();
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
      this.sendFrame();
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
    this.audio.setStream(null);
    clearInterval(this.timer);
    this.socket.close();
    this.cancelledCalls.clear();
  }
}
