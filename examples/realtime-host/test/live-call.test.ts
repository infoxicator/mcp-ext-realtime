import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import type { Observation, RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { pcm16 } from "../src/live-model-transports";
import { briefContext, contextText } from "../src/model-context";
import { mergeModelFeed, ModelFeed } from "../src/ModelFeed";
import type { ConnectedServer } from "../src/mcp-client";
import type { AgentTurnResult } from "../src/agent-protocol";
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
  const turns: Array<{ body: { messages: Array<{ role: string; content: string }>; context: Array<{ text: string }> }; signal: AbortSignal; answer: (result: AgentTurnResult) => void }> = [];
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
      if (url === "/api/agent/turn") {
        const signal = init.signal!;
        return Response.json(await new Promise((answer, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          turns.push({ body: JSON.parse(init.body as string), signal, answer });
        }));
      }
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
  return { peers, requests, speaker, turns };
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

/** Stands in for Google's end of a Gemini Live session, and for the browser's sound. */
function mockGemini(t: TestContext) {
  const sockets: Socket[] = [];
  const sounds: Array<{ stopped: boolean }> = [];
  let hear: ((samples: Float32Array) => void) | undefined;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    sent: Array<Record<string, any>> = [];
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number; reason: string }) => void;
    constructor() { sockets.push(this); queueMicrotask(() => this.onopen?.()); }
    send(data: string) {
      this.sent.push(JSON.parse(data));
      if (this.sent.at(-1)!.setup) queueMicrotask(() => this.receive({ setupComplete: {} }));
    }
    receive(message: object) { this.onmessage?.({ data: JSON.stringify(message) }); }
    close() { this.readyState = 3; }
    content(kind: string) { return this.sent.filter((message) => message[kind]).map((message) => message[kind]); }
  }
  class Context {
    currentTime = 0;
    destination = {};
    async resume() {}
    async close() {}
    createBuffer(_channels: number, length: number, rate: number) { return { duration: length / rate, getChannelData: () => new Float32Array(length) }; }
    createBufferSource() {
      const sound = { stopped: false, connect() {}, start() {}, stop() { sound.stopped = true; } };
      sounds.push(sound);
      return sound;
    }
    createScriptProcessor() {
      const processor = { connect() {}, onaudioprocess: undefined as ((event: object) => void) | undefined };
      hear = (samples) => processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
      return processor;
    }
    createMediaStreamSource() { return { connect() {} }; }
  }
  const previous = Object.fromEntries(["WebSocket", "AudioContext", "MediaStream", "HTMLMediaElement"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, { WebSocket: Socket, AudioContext: Context, MediaStream: class {}, HTMLMediaElement: { HAVE_CURRENT_DATA: 2 } });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return { sockets, sounds, say: (level: number) => hear?.(new Float32Array(256).fill(level)) };
}

test("a call with Gemini Live hears the user, speaks, stops when interrupted and hangs up", async (t) => {
  const mic = new Track("audio");
  mockBrowser(t, async () => stream(mic));
  const { sockets, sounds, say } = mockGemini(t);
  const source = mockSource("tank", new Track("video"), false);
  const states: LiveCallState[] = [];
  let entries: ModelFeedEntry[] = [];
  const bridge = new LiveModelBridge({
    onEntry: (entry) => { entries = mergeModelFeed(entries, entry); }, onStatusChange() {}, onCallStateChange: (state) => states.push(state),
    getServers: () => [server], callTool: async () => assert.fail("Unexpected tool"), onToolResult: async () => undefined,
  });
  t.after(() => bridge.clearChat());
  const gemini = { ...settings, provider: "gemini-live-ws" } as const;
  bridge.configure({ ...gemini, apiKey: "", serverKeyReady: true });
  bridge.startLiveCall();
  assert.equal(sockets.length, 0, "The server's key does not work from the browser");

  states.length = 0;
  entries = [];

  bridge.configure(gemini);
  bridge.attach(source.live);
  source.observe("Load 10%.");
  assert.equal(sockets.length, 1, "The text chat");
  bridge.startLiveCall();
  await setImmediate();
  assert.equal(sockets[0].readyState, 3);
  const [, call] = sockets;
  assert.deepEqual(states, ["connecting", "live"]);
  const [setup] = call.content("setup");
  assert.deepEqual(setup.inputAudioTranscription, {});
  assert.match(setup.systemInstruction.parts[0].text, /All sound you receive is the user's microphone/);
  const told = () => call.content("clientContent").map(({ turns, turnComplete }) => { assert.equal(turnComplete, false); return turns[0].parts[0].text; });
  assert.match(told()[0], /Load 10%/);

  // The newest state goes ahead of the user's first word. Silence brings none.
  source.observe("Load 20%.");
  say(0);
  assert.equal(told().length, 1);
  say(0.3);
  assert.match(told()[1], /Load 20%/);
  assert.ok(call.sent.at(-1)!.realtimeInput.audio.data);

  const speak = { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: pcm16(new Float32Array(2_400)) } }] } };
  call.receive({ serverContent: { inputTranscription: { text: "How is " } } });
  call.receive({ serverContent: { ...speak, outputTranscription: { text: "It is " } } });
  call.receive({ serverContent: { inputTranscription: { text: "the tank?" } } });
  call.receive({ serverContent: { outputTranscription: { text: "fine." } } });
  assert.deepEqual(entries.filter(({ role }) => role === "user" || role === "model").map(({ text }) => text), ["How is the tank?", "It is fine."]);

  // Adding to the conversation would cut off the answer, so it waits. A pause replaces what was waiting.
  bridge.setSharing(false);
  assert.equal(told().length, 2);
  call.receive({ serverContent: { interrupted: true } });
  assert.deepEqual(sounds, sounds.map((sound) => ({ ...sound, stopped: true })));
  assert.equal(sounds.length, 1);
  assert.match(told()[2], /The user paused/);

  bridge.setMicMuted(true);
  assert.equal(mic.enabled, false);
  bridge.clearChat(true);
  assert.equal(call.readyState, 1, "A new chat keeps the call");
  bridge.endLiveCall();
  assert.equal(mic.readyState, "ended");
  assert.equal(call.readyState, 3);
  assert.deepEqual(states, ["connecting", "live", "ended"]);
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

test("in a call the host follows the live state, has the voice speak only when it matters, and stops when the user speaks", async (t) => {
  const { peers, turns } = mockBrowser(t, async () => stream(new Track("audio")));
  const source = mockSource("tank", new Track("video"), false);
  source.live.source.media = undefined;
  const called: unknown[] = [];
  let refuse = false;
  let entries: ModelFeedEntry[] = [];
  const bridge = new LiveModelBridge({
    onEntry: (entry) => { entries = mergeModelFeed(entries, entry); }, onStatusChange() {}, getServers: () => [server],
    callTool: async (_target, args) => {
      if (refuse) return { isError: true, content: [{ type: "text", text: "The user is doing it now." }] };
      called.push(args);
      return { content: [{ type: "text", text: "Started." }] };
    },
    onToolResult: async () => undefined,
  });
  t.after(() => bridge.clearChat());
  bridge.configure({ ...settings, autoReact: true, autoIntervalMs: 0 });
  bridge.attach(source.live);
  source.observe("Load 10%.");
  bridge.startLiveCall();
  await setImmediate();
  const { data } = peers[0];
  const sent = (type: string) => data.sent.filter((event) => event.type === type).map(({ content }) => String(content));
  const turn = async (count: number) => {
    const deadline = Date.now() + 4_000;
    while (turns.length < count) { assert.ok(Date.now() < deadline, `no turn ${count}`); await delay(10); }
    return turns[count - 1];
  };
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 4_000;
    while (!check()) { assert.ok(Date.now() < deadline, String(check)); await delay(10); }
  };
  const quietAnswer = { text: "[nothing to say]", toolCalls: [] };

  source.observe("Load 40%.");
  const first = await turn(1);
  assert.equal(turns.length, 1, "No turn before the call was live");
  assert.match(first.body.context.map(({ text }) => text).join(), /Load 40%/);
  first.answer(quietAnswer);
  await delay(20);
  assert.deepEqual(sent("session.commentary.append"), [], "Nothing to say is not spoken");
  assert.deepEqual(data.sent.filter(({ type }) => type === "response.create"), [], "The voice model's own backend is left alone");

  // It speaks as soon as the tool has worked, and leaves the rest to the next turn.
  source.observe("Load 55%.");
  await turn(2);
  // The first line is what the voice model got when the call started.
  assert.deepEqual(entries.map(({ text }) => text.split("tank")[1]), ["", ", 2 times. This is the last"]);
  assert.match(JSON.stringify(entries[1].content), /Load 55%/);
  (await turn(2)).answer({ text: "All the way down.", toolCalls: [{ id: "a", name: "start_view", arguments: { load: 90 } }] });
  await until(() => sent("session.commentary.append").length === 1);
  assert.deepEqual(called, [{ load: 90 }]);
  assert.deepEqual(sent("session.commentary.append"), ["All the way down."]);
  await until(() => /called start_view with \{"load":90\}\. It worked/.test(sent("session.thinking.append").at(-1) ?? ""));

  // The user got it right while the model was thinking, so the tool refuses and nobody hears the late correction.
  refuse = true;
  source.observe("Load 85%.");
  (await turn(3)).answer({ text: "Further.", toolCalls: [{ id: "b", name: "start_view", arguments: {} }] });
  const refused = await turn(4);
  assert.match(refused.body.messages.at(-1)!.content, /doing it now/);
  refused.answer(quietAnswer);
  await delay(20);
  assert.equal(sent("session.commentary.append").length, 1);

  // The user talks over a turn. It ends unspoken, and the next one waits for them to finish and knows what they said.
  source.observe("Load 95%.");
  const talkedOver = await turn(5);
  data.receive({ type: "session.input_transcript.delta", delta: "That was", start_ms: 1_000, end_ms: 1_200 });
  assert.equal(talkedOver.signal.aborted, true);
  source.observe("Load 96%.");
  await delay(600);
  data.receive({ type: "session.input_transcript.delta", delta: " a gear change.", start_ms: 1_210, end_ms: 1_800 });
  const spokeAt = Date.now();
  const next = await turn(6);
  assert.ok(Date.now() - spokeAt >= 1_150, "It waited for a pause");
  const prompt = next.body.messages.at(-1)!.content;
  assert.match(prompt, /you had the voice say: "All the way down\."[^]*you called start_view[^]*the user said: "That was a gear change\."/);
  assert.match(sent("session.thinking.append").at(-1)!, /Load 9[56]%/);

  // A failed turn is not repeated at once, also if the state changed meanwhile.
  source.observe("Load 97%.");
  next.answer({ text: 1 } as never);
  source.observe("Load 98%.");
  await delay(1_300);
  assert.equal(turns.length, 6);

  // Nothing goes on after the call.
  bridge.endLiveCall();
  source.observe("Load 20%.");
  await delay(700);
  assert.equal(turns.length, 6);
});

test("a voice model gets the start of a long state in whole paragraphs, inside its tags", () => {
  const { live, observe } = mockSource("tank", new Track("video"), false);
  observe(`Now: 40 km/h.\nLight: off.\n\nThe last seconds:\n${"1 | 2 | 3\n".repeat(300)}`);
  const text = contextText(briefContext(live, 1_200));
  assert.ok(text.length <= 1_200);
  assert.match(text, /Now: 40 km\/h\.\nLight: off\.\n\[The rest is left out here\.\]\n<\/live-state-\w+>$/);
  observe("Short.");
  assert.doesNotMatch(contextText(briefContext(live, 1_200)), /left out/);
});
