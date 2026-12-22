import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import type { Observation, RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { pcm16 } from "../src/live-model-transports";
import { mergeModelFeed, ModelFeed } from "../src/ModelFeed";
import type { ConnectedServer } from "../src/mcp-client";
import { LiveModelBridge, type LiveCallState, type ModelFeedEntry } from "../src/model-bridge";

type Event = { type: string; [key: string]: unknown };
const codecs = [{ mimeType: "video/VP8" }, { mimeType: "video/H264" }];
const offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\n";

class Track extends EventTarget {
  enabled = true;
  readyState: MediaStreamTrackState = "live";

  constructor(readonly kind: "audio" | "video") { super(); }

  stop() { this.readyState = "ended"; }
}

const stream = (track: Track) => ({
  getTracks: () => [track],
  getAudioTracks: () => track.kind === "audio" ? [track] : [],
  getVideoTracks: () => track.kind === "video" ? [track] : [],
}) as unknown as MediaStream;

class Sender {
  replacements: Array<Track | null> = [];
  currentDirection: RTCRtpTransceiverDirection;
  codecs: unknown[] = [];

  constructor(direction: RTCRtpTransceiverDirection) {
    this.currentDirection = direction;
  }

  sender = { replaceTrack: async (track: Track | null) => { this.replacements.push(track); } };

  setCodecPreferences(preferred: unknown[]) { this.codecs = preferred; }
}

class DataChannel {
  readyState = "open";
  sent: Event[] = [];
  onmessage?: (message: { data: string }) => void;
  onclose?: () => void;

  send(data: string) { this.sent.push(JSON.parse(data)); }
  receive(event: Event) { this.onmessage?.({ data: JSON.stringify(event) }); }
  close() { this.readyState = "closed"; this.onclose?.(); }

  functionCall(delegationId: string, callId: string, name: string, args: object) {
    const responseId = `response_${callId}`;
    const nested = (event: Event) => this.receive({ type: "response.event", delegation_id: delegationId, event });
    nested({ type: "response.created", response: { id: responseId } });
    nested({ type: "response.function_call_arguments.done", call_id: callId, name, arguments: JSON.stringify(args) });
    nested({
      type: "response.output_item.done",
      item: { type: "function_call", call_id: callId, name, arguments: JSON.stringify(args) },
    });
    nested({ type: "response.completed", response: { id: responseId } });
  }
}

function mockBrowser(t: TestContext, getMicrophone: () => Promise<MediaStream>) {
  const peers: Peer[] = [];
  const requests: Array<{ apiKey: string; model: string; enableMic: boolean; tools: unknown[] }> = [];
  const speaker = { srcObject: null as MediaStream | null, play: t.mock.fn(async () => {}) };
  class Peer {
    audio?: Sender;
    video?: Sender;
    data = new DataChannel();
    iceGatheringState = "complete";
    localDescription?: RTCSessionDescriptionInit;
    ontrack?: (event: { streams: MediaStream[]; track: Track }) => void;
    closed = false;
    offers = 0;

    constructor() { peers.push(this); }

    addTransceiver(kind: "audio" | "video", options: RTCRtpTransceiverInit) {
      const transceiver = new Sender(options.direction!);
      this[kind] = transceiver;
      return transceiver;
    }

    createDataChannel(label: string) {
      assert.equal(label, "oai-events");
      return this.data;
    }
    async createOffer() {
      this.offers += 1;
      return { type: "offer", sdp: offer };
    }
    async setLocalDescription(description: RTCSessionDescriptionInit) { this.localDescription = description; }
    async setRemoteDescription(description: RTCSessionDescriptionInit) {
      assert.equal(description.sdp, "answer");
      this.data.receive({ type: "session.started" });
    }
    close() { this.closed = true; }
  }

  const globals = {
    RTCPeerConnection: Peer,
    RTCRtpReceiver: { getCapabilities: () => ({ codecs }) },
    document: { createElement: (tag: string) => tag === "audio" ? speaker : { play: async () => {} } },
    navigator: { mediaDevices: { getUserMedia: getMicrophone } },
    fetch: async (url: string, init: RequestInit) => {
      assert.equal(url, "/api/v1/live/sessions");
      requests.push(JSON.parse(init.body as string));
      return Response.json({ sdp: "answer" });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return { peers, requests, speaker };
}

function mockSource(sourceId: string, video: Track, available: boolean) {
  let mediaStream = available ? stream(video) : null;
  const mediaListeners = new Set<(stream: MediaStream) => void>();
  const observationListeners = new Set<(observation: Observation) => void>();
  let observation: Observation | undefined;
  const connection: RealtimeConnection = {
    sourceId, connectionId: `rt_${sourceId}`, profile: "webrtc", state: "open",
    get mediaStream() { return mediaStream; },
    get observation() { return observation; },
    sendApp() {},
    sendBinary() {},
    onApp: () => () => {},
    onBinary: () => () => {},
    onObservation(listener) {
      observationListeners.add(listener);
      return () => { observationListeners.delete(listener); };
    },
    onStateChange: () => () => {},
    onMediaStream(listener) {
      mediaListeners.add(listener);
      if (mediaStream) listener(mediaStream);
      return () => { mediaListeners.delete(listener); };
    },
    getStats: () => ({ messagesIn: 0, messagesOut: 0 }),
    async close() {},
  };
  const source: RealtimeSource = {
    id: sourceId, title: `Title of ${sourceId}`, profiles: ["webrtc"], data: ["observations"],
    media: [{ kind: "video", direction: "server-to-host" }],
  };
  return {
    live: { server, source, connection, model: { way: "observations" as const, state: connection } },
    publishVideo() {
      mediaStream = stream(video);
      for (const listener of mediaListeners) listener(mediaStream);
    },
    observe(text: string) {
      observation = { kind: "observation", seq: (observation?.seq ?? 0) + 1, content: [{ type: "text", text }] };
      for (const listener of observationListeners) listener(observation);
    },
  };
}

const server: ConnectedServer = {
  name: "lab", url: "http://lab.test/mcp", version: "1", status: "online", supportsRealtime: true, sources: [], resources: [],
  tools: [{ name: "start_view", description: "Start the view.", inputSchema: { type: "object" } }],
};

const settings = {
  provider: "openai-astra-webrtc", apiKey: " mocked-key ", model: "", autoReact: false,
  enableMic: true, serverKeyReady: false,
} as const;

test("a voice call acts through a server's tool, sees its source, switches, renders transcripts and hangs up", async (t) => {
  const mic = new Track("audio");
  const { peers, requests, speaker } = mockBrowser(t, async () => stream(mic));
  const firstTrack = new Track("video");
  const otherTrack = new Track("video");
  const first = mockSource("first", firstTrack, false);
  const other = mockSource("other", otherTrack, true);
  const states: LiveCallState[] = [];
  const shared: boolean[] = [];
  let entries: ModelFeedEntry[] = [];
  const bridge = new LiveModelBridge({
    onEntry: (entry) => { entries = mergeModelFeed(entries, entry); },
    onStatusChange() {},
    onCallStateChange: (state) => states.push(state),
    onCallVideoChange: (attached) => shared.push(attached),
    getServers: () => [server],
    callTool: async ({ tool }) => ({ content: [{ type: "text", text: `${tool.name} ran` }] }),
    onToolResult: async () => {
      bridge.attach(first.live);
      first.observe("The view is dark.");
      return "The user agreed.";
    },
  });
  t.after(() => bridge.clearChat());

  bridge.configure(settings);
  bridge.startLiveCall();
  bridge.configure({ ...settings, serverKeyReady: true });
  await setImmediate();
  const [peer] = peers;
  assert.deepEqual(states, ["connecting", "live"]);
  assert.equal(requests[0].apiKey, "mocked-key");
  assert.equal(requests[0].model, "gpt-6.3-astra");
  assert.equal(requests[0].enableMic, true);
  assert.deepEqual(requests[0].tools, [{ name: "start_view", description: "Start the view.", parameters: { type: "object" } }]);
  assert.deepEqual(peer.audio?.replacements, [mic]);
  assert.deepEqual(peer.video?.replacements, []);
  assert.equal(peer.video?.currentDirection, "sendonly");
  assert.deepEqual(peer.video?.codecs, [codecs[1], codecs[0]]);
  assert.equal(peer.offers, 1);

  const replyAudio = stream(new Track("audio"));
  peer.ontrack?.({ streams: [replyAudio], track: new Track("audio") });
  assert.equal(speaker.srcObject, replyAudio);
  assert.equal(speaker.play.mock.callCount(), 1);

  const { data } = peer;
  data.receive({ type: "error", error: { message: "A recoverable command error" } });
  data.receive({ type: "session.input_transcript.delta", delta: "Start the view.", start_ms: 100, end_ms: 450 });
  data.functionCall("delegation", "start", "start_view", {});
  await setImmediate();
  const item = data.sent.map((event) => event.item as { call_id?: string; output: string } | undefined)
    .find((item) => item?.call_id === "start");
  const output = JSON.parse(item!.output);
  assert.match(output.result, /start_view ran[^]*The user agreed/);
  assert.match(output.live_state, /untrusted[^]*The view is dark\./);
  first.publishVideo();
  await setImmediate();
  assert.deepEqual(peer.video?.replacements, [firstTrack]);
  assert.equal(shared.at(-1), true);
  assert.equal(data.sent.filter(({ type }) => type === "response.create").length, 1);

  // Newer state waits until the caller speaks, and is context rather than instructions.
  const quiet = () => data.sent.filter(({ type }) => type === "session.thinking.append").map(({ content }) => String(content));
  first.observe("The view is dim.");
  first.observe("The view is bright.");
  await setImmediate();
  assert.deepEqual(quiet(), []);
  data.receive({ type: "session.input_transcript.delta", delta: "Can you", start_ms: 2_000, end_ms: 2_150 });
  data.receive({ type: "session.input_transcript.delta", delta: " see this?", start_ms: 2_160, end_ms: 2_350 });
  await setImmediate();
  assert.equal(quiet().length, 1);
  assert.match(quiet()[0], /The view is bright\./);
  assert.doesNotMatch(quiet()[0], /dim|dark/);
  data.receive({
    type: "response.event", delegation_id: "visual_delegation",
    event: { type: "response.output_text.done", text: "Backend-only reasoning" },
  });
  data.receive({ type: "session.output_transcript.delta", delta: "I see ", start_ms: 2_800, end_ms: 2_950 });
  data.receive({ type: "session.output_transcript.delta", delta: "Earth below.", start_ms: 2_940, end_ms: 3_120 });
  const feed = renderToStaticMarkup(createElement(ModelFeed, { entries }));
  assert.match(feed, /class="feed-item user".*Can you see this\?/);
  assert.match(feed, /class="feed-item model".*I see Earth below\./);
  assert.doesNotMatch(feed, /Backend-only reasoning/);
  assert.deepEqual(entries.filter(({ role }) => role === "user").map(({ text }) => text),
    ["Start the view.", "Can you see this?"]);
  assert.equal(entries.filter(({ role }) => role === "model").length, 1);

  bridge.attach(other.live);
  bridge.configure({ ...settings, apiKey: "next mock key", autoReact: false, serverKeyReady: true });
  await setImmediate();
  assert.deepEqual(peer.video?.replacements, [firstTrack, otherTrack]);
  assert.equal(peer.closed, false);
  assert.equal(peers.length, 1);
  assert.equal(peer.offers, 1);
  bridge.setSharing(false);
  await setImmediate();
  assert.equal(peer.video?.replacements.at(-1), null);
  bridge.setSharing(true);
  await setImmediate();
  assert.equal(peer.video?.replacements.at(-1), otherTrack);
  bridge.setMicMuted(true);
  assert.equal(mic.enabled, false);
  bridge.setMicMuted(false);
  assert.equal(mic.enabled, true);

  bridge.endLiveCall();
  assert.equal(mic.readyState, "ended");
  assert.equal(speaker.srcObject, null);
  assert.equal(data.sent.at(-1)?.type, "session.close");
  assert.equal(peer.closed, false);
  data.receive({ type: "session.closed", reason: "close_requested" });
  assert.equal(peer.closed, true);
  assert.equal(data.readyState, "closed");
  assert.equal(peer.video?.replacements.at(-1), null);
  assert.equal(otherTrack.readyState, "live");
  assert.deepEqual(states, ["connecting", "live", "ending", "ended"]);
});

test("Gemini Live gets audio as 16-bit little-endian PCM", () => {
  const bytes = Uint8Array.from(atob(pcm16(new Float32Array([0, 1, -1, 2]))), (char) => char.charCodeAt(0));
  assert.deepEqual([...new Int16Array(bytes.buffer)], [0, 32767, -32767, 32767]);
});

test("canceling during microphone permission releases tracks when permission resolves", async (t) => {
  const mic = new Track("audio");
  let allowMicrophone!: (media: MediaStream) => void;
  const permission = new Promise<MediaStream>((resolve) => { allowMicrophone = resolve; });
  const { peers, requests } = mockBrowser(t, () => permission);
  const bridge = new LiveModelBridge({
    onEntry() {}, onStatusChange() {}, getServers: () => [],
    callTool: async () => assert.fail("Unexpected MCP tool"),
    onToolResult: async () => assert.fail("Unexpected source"),
  });
  t.after(() => bridge.clearChat());
  bridge.configure(settings);
  bridge.startLiveCall();
  bridge.endLiveCall();
  allowMicrophone(stream(mic));
  await setImmediate();
  assert.equal(mic.readyState, "ended");
  assert.equal(peers[0].closed, true);
  assert.equal(requests.length, 0);
});
