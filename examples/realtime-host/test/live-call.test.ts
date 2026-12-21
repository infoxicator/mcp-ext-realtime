import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HostChannelSession, ChannelMediaStreamListener } from "@mcp-realtime/ext-channels/client";
import type { ChannelDescriptor } from "@mcp-realtime/ext-channels/protocol";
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
  const requests: Array<{ apiKey: string; model: string; enableMic: boolean; tools: Array<{ name: string }> }> = [];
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

function mockChannel(channelId: string, video: Track, available: boolean) {
  let mediaStream = available ? stream(video) : null;
  const listeners = new Set<ChannelMediaStreamListener>();
  const session: HostChannelSession = {
    channelId, sessionId: channelId, transport: "webrtc", state: "open",
    get mediaStream() { return mediaStream; },
    send() {},
    emitLocal() {},
    onData: () => () => {},
    onStateChange: () => () => {},
    onMediaStream(listener) {
      listeners.add(listener);
      if (mediaStream) listener(mediaStream);
      return () => { listeners.delete(listener); };
    },
    getStats: () => ({ messagesIn: 0, messagesOut: 0, videoFramesTransferred: 0 }),
    async close() {},
  };
  return {
    session,
    publishVideo() {
      mediaStream = stream(video);
      for (const listener of listeners) listener(mediaStream);
    },
  };
}

const settings = {
  provider: "openai-astra-webrtc", apiKey: " mocked-key ", model: "", autoReact: true,
  enableMic: true, serverKeyReady: false,
} as const;

test("a voice call discovers and attaches NASA, switches feeds, renders transcripts and hangs up", async (t) => {
  const mic = new Track("audio");
  const { peers, requests, speaker } = mockBrowser(t, async () => stream(mic));
  const nasaTrack = new Track("video");
  const otherTrack = new Track("video");
  const nasa = mockChannel("nasa-live-video", nasaTrack, false);
  const other = mockChannel("security-cam", otherTrack, true);
  const descriptor: ChannelDescriptor = {
    id: nasa.session.channelId, title: "NASA Live", direction: "bidirectional",
    transports: ["webrtc"], media: ["video"], appUri: "ui://nasa/mission-control",
    defaultParams: { feedId: "nasa-live" },
  };
  const server: ConnectedServer = {
    name: "nasa-video-server", url: "http://localhost:3104/mcp", version: "1", status: "online",
    supportsChannels: true, channels: [descriptor], tools: [], resources: [],
  };
  const states: LiveCallState[] = [];
  const shared: boolean[] = [];
  let entries: ModelFeedEntry[] = [];
  const bridge = new LiveModelBridge({
    onEntry: (entry) => { entries = mergeModelFeed(entries, entry); },
    onStatusChange() {},
    onCallStateChange: (state) => states.push(state),
    onCallVideoChange: (attached) => shared.push(attached),
    getServers: () => [server],
    callTool: async () => assert.fail("Unexpected MCP tool"),
    openChannel: async (requestedServer, requestedChannel, transport, params) => {
      assert.equal(requestedServer, server);
      assert.equal(requestedChannel.appUri, descriptor.appUri);
      assert.equal(transport, "webrtc");
      assert.deepEqual(params, descriptor.defaultParams);
      bridge.attachSession(nasa.session, requestedChannel);
      return nasa.session;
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
  assert.ok(requests[0].tools.some(({ name }) => name === "mcp_list_servers"));
  assert.ok(requests[0].tools.some(({ name }) => name === "channels_open"));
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
  data.receive({ type: "session.input_transcript.delta", delta: "Use the NASA live feed.", start_ms: 100, end_ms: 450 });
  data.functionCall("nasa_delegation", "list", "mcp_list_servers", {});
  await setImmediate();
  const output = (callId: string) => {
    const item = data.sent.map((event) => event.item as { call_id?: string; output: string } | undefined)
      .find((item) => item?.call_id === callId);
    return item ? JSON.parse(item.output) : undefined;
  };
  assert.equal(output("list").servers[0].channels[0].id, "nasa-live-video");
  data.functionCall("nasa_delegation", "open", "channels_open", {
    serverUrl: server.url, channelId: nasa.session.channelId, transport: "webrtc",
  });
  assert.equal(output("open"), undefined);
  nasa.publishVideo();
  await setImmediate();
  assert.equal(output("open").videoAttached, true);
  assert.deepEqual(peer.video?.replacements, [nasaTrack]);
  assert.equal(shared.at(-1), true);
  assert.equal(data.sent.filter(({ type }) => type === "response.create").length, 2);

  data.receive({ type: "session.input_transcript.delta", delta: "Can you", start_ms: 2_000, end_ms: 2_150 });
  data.receive({ type: "session.input_transcript.delta", delta: " see this?", start_ms: 2_160, end_ms: 2_350 });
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
    ["Use the NASA live feed.", "Can you see this?"]);
  assert.equal(entries.filter(({ role }) => role === "model").length, 1);

  bridge.attachSession(other.session, { ...descriptor, id: other.session.channelId, appUri: undefined });
  bridge.configure({ ...settings, apiKey: "next mock key", autoReact: false, serverKeyReady: true });
  await setImmediate();
  assert.deepEqual(peer.video?.replacements, [nasaTrack, otherTrack]);
  assert.equal(peer.closed, false);
  assert.equal(peers.length, 1);
  assert.equal(peer.offers, 1);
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

test("a voice call can use the session of a feed that a person opened first", async (t) => {
  const { peers, requests } = mockBrowser(t, async () => stream(new Track("audio")));
  const channel = mockChannel("browser-kvm", new Track("video"), true);
  const session = Object.defineProperty(channel.session, "sessionId", { value: "ch_opened_by_person" });
  const bridge = new LiveModelBridge({
    onEntry() {}, onStatusChange() {}, getServers: () => [],
    callTool: async () => assert.fail("Unexpected MCP tool"),
    openChannel: async () => assert.fail("Unexpected channel"),
  });
  t.after(() => bridge.clearChat());
  bridge.attachSession(session, {
    id: "browser-kvm", title: "Live remote browser", direction: "bidirectional",
    transports: ["webrtc"], media: ["video", "data"], clientMessageSchema: { type: "object" },
  });
  bridge.configure({ ...settings, serverKeyReady: true });
  bridge.startLiveCall();
  await setImmediate();
  const send = requests[0].tools.find(({ name }) => name === "channel_send") as { description?: string } | undefined;
  assert.match(send?.description ?? "", /ch_opened_by_person/);
  peers[0].data.functionCall("delegation", "list", "mcp_list_servers", {});
  await setImmediate();
  const item = peers[0].data.sent.map((event) => event.item as { call_id?: string; output: string } | undefined)
    .find((item) => item?.call_id === "list");
  assert.deepEqual(JSON.parse(item!.output).activeChannel,
    { channelId: "browser-kvm", sessionId: "ch_opened_by_person", state: "open" });
});

test("a model can inspect the live browser without knowing its server or session", async (t) => {
  mockBrowser(t, async () => stream(new Track("audio")));
  const { session } = mockChannel("browser-kvm", new Track("video"), true);
  const descriptor: ChannelDescriptor = {
    id: "browser-kvm", title: "Live remote browser", direction: "bidirectional",
    transports: ["webrtc"], media: ["video", "data"], clientMessageSchema: { type: "object" },
  };
  const server: ConnectedServer = {
    name: "browser-kvm-server", url: "http://localhost:3108/mcp", version: "1", status: "online",
    supportsChannels: true, channels: [descriptor], tools: [], resources: [],
  };
  const bridge = new LiveModelBridge({
    onEntry() {}, onStatusChange() {}, getServers: () => [server],
    callTool: async (requested, name, args) => {
      assert.equal(requested, server);
      return { name, args } as never;
    },
    openChannel: async () => assert.fail("Unexpected channel"),
  });
  t.after(() => bridge.clearChat());
  bridge.attachSession(session, descriptor);
  assert.ok(bridge["tools"]().some(({ name }) => name === "channel_inspect"));
  const result = await bridge["executeTool"]({ id: "inspect", name: "channel_inspect", arguments: {} }, new AbortController().signal);
  assert.deepEqual(result, { result: { name: "browser_get_state", args: { sessionId: session.sessionId } } });
});

test("canceling during microphone permission releases tracks when permission resolves", async (t) => {
  const mic = new Track("audio");
  let allowMicrophone!: (media: MediaStream) => void;
  const permission = new Promise<MediaStream>((resolve) => { allowMicrophone = resolve; });
  const { peers, requests } = mockBrowser(t, () => permission);
  const bridge = new LiveModelBridge({
    onEntry() {}, onStatusChange() {}, getServers: () => [],
    callTool: async () => assert.fail("Unexpected MCP tool"),
    openChannel: async () => assert.fail("Unexpected channel"),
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
