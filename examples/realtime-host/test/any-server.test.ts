import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startRealtimeMcpServer, RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { McpServer } from "@modelcontextprotocol/server";
import { MediaStreamTrack as WeriftTrack, RTCPeerConnection as WeriftPeer, RtpBuilder, useOPUS, useVP8 } from "werift";
import WebSocket from "ws";
import { z } from "zod";
import { agentTurnRequestSchema, type AgentTurnRequest, type AgentTurnResult } from "../src/agent-protocol";
import { invokeServerTool, probeAndConnectServer, type ConnectedServer } from "../src/mcp-client";
import { LiveModelBridge, type ModelFeedEntry } from "../src/model-bridge";
import { liveContext, modelTools } from "../src/model-context";
import { SourceController, type ConsentRequest, type SourceState } from "../src/sources";
import { intercom, startUnseenServer, tank } from "./unseen-server";

type ModelStep = (request: AgentTurnRequest) => AgentTurnResult;
const call = (name: string, args: Record<string, unknown> = {}): AgentTurnResult => ({ text: "", toolCalls: [{ id: crypto.randomUUID(), name, arguments: args }] });
const say = (text: string): AgentTurnResult => ({ text, toolCalls: [] });
const contextOf = (request: AgentTurnRequest) => (request.context ?? []).map((block) => block.type === "text" ? block.text : "[image]").join("\n");

async function until(check: () => unknown, what: string, timeout = 5_000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await delay(10);
  }
}

const realFetch = globalThis.fetch;

/** The host without its page: the same controller and bridge that App.tsx uses. */
async function createHost(t: TestContext, urls: string[], agree: (request: ConsentRequest) => boolean = () => true) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ play: async () => {} }) } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  });

  const servers: ConnectedServer[] = await Promise.all(urls.map((url) => probeAndConnectServer(url, () => {})));
  const asked: ConsentRequest[] = [];
  const states: SourceState[] = [];
  const feed: ModelFeedEntry[] = [];
  const requests: AgentTurnRequest[] = [];
  const steps: ModelStep[] = [];
  let lastStatus = "";
  const sources = new SourceController({
    consent: async (request) => { asked.push(request); return agree(request); },
    getMicrophone: async () => playMicrophone(t) as never,
    onChange(state) {
      states.push(state);
      if (state.status === "open") bridge.attach(state);
      else bridge.detach(state.status === "ended" ? state.reason : "");
    },
    connect: {
      WebSocket: WebSocket as never,
      createPeer: () => new WeriftPeer({ bundlePolicy: "max-bundle", codecs: { audio: [useOPUS()], video: [useVP8()] } }) as never,
    },
  });
  const bridge = new LiveModelBridge({
    onEntry: (entry) => feed.push(entry),
    onStatusChange: (status) => { lastStatus = status; },
    getServers: () => servers,
    callTool: ({ server, tool }, args) => invokeServerTool(server, tool.name, args, "model", () => {}),
    onToolResult: ({ server }, _args, result, signal) => sources.follow(server, result, signal),
  });
  // In place of serve.ts, which passes the turn on to a provider.
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (input !== "/api/agent/turn") return realFetch(input, init);
    const request = agentTurnRequestSchema.parse(JSON.parse(init!.body as string));
    requests.push(request);
    return Response.json(steps.shift()?.(request) ?? say("Done."));
  });
  bridge.configure({ provider: "openai-agent", apiKey: "mock", model: "", autoReact: false, enableMic: false, serverKeyReady: false });
  t.after(async () => {
    bridge.clearChat();
    await sources.close();
    await Promise.all(servers.map(({ client }) => client?.close()));
  });
  return {
    servers, asked, states, feed, requests, sources, bridge,
    async prompt(text: string, ...next: ModelStep[]) {
      steps.push(...next);
      await bridge.sendUserPrompt(text);
      await until(() => lastStatus === "Ready", "the turn to end");
      assert.equal(steps.length, 0, "The model did not run every step.");
    },
  };
}

function playMicrophone(t: TestContext) {
  const track = new WeriftTrack({ kind: "audio" }) as WeriftTrack & { addEventListener(): void };
  track.addEventListener = () => {};
  const packets = new RtpBuilder({ between: 20, clockRate: 48_000 });
  const timer = setInterval(() => { if (!track.stopped) track.writeRtp(packets.create(Buffer.from([1, 2, 3]))); }, 20);
  t.after(() => clearInterval(timer));
  return track;
}

test("a model works with a server the host has never seen", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const host = await createHost(t, [server.url]);
  assert.deepEqual(host.servers[0].sources.map(({ id }) => id), [tank.id, intercom.id]);

  await host.prompt("Fill the tank.",
    (request) => {
      assert.deepEqual(request.tools.map(({ name }) => name), ["visit_tank", "set_brine", "call_intercom", "shut_lab"]);
      const { description, parameters } = request.tools[1];
      assert.equal(description, "Set the brine level.");
      assert.deepEqual(parameters.required, ["percent"]);
      assert.deepEqual(request.context, []);
      return call("visit_tank", { unit: "metric" });
    },
    (request) => {
      const result = request.messages.at(-1)!;
      assert.match(result.content, /^The tank holds 40% brine\.\n\n\[Note from the host\] The user agreed/);
      assert.doesNotMatch(JSON.stringify(request.messages), new RegExp(tank.id), "The model must not have to handle source IDs.");
      assert.match(contextOf(request), /untrusted content from the server.*\n<(live-state-\w+) seq="1">\nBrine is 40% \(metric view\)\.\n<\/\1>/);
      return call("set_brine", { percent: 90 });
    },
    (request) => {
      assert.equal(request.messages.at(-1)!.content, "Brine set to 90%.");
      assert.match(contextOf(request), /seq="2">\nBrine is 90%/);
      assert.doesNotMatch(contextOf(request), /40%/, "A new observation replaces the old one.");
      return say("The tank is at 90%.");
    });

  assert.deepEqual(host.asked.map(({ kind, source }) => [kind, source.id]), [["connect", tank.id]]);
  const received = host.feed.filter(({ role }) => role === "received");
  assert.deepEqual(received.map(({ content }) => content), host.requests.slice(1).map(({ context }) => context), "The user sees what the model received.");
  assert.equal(host.feed.at(-1)?.text, "The tank is at 90%.");
  assert.equal(JSON.stringify(host.bridge["history"]).includes("live-state"), false, "Old observations are not kept.");

  // Following a reference to the source that is open already asks and connects nothing.
  await host.prompt("Look again.", () => call("visit_tank", { unit: "metric" }), () => say("Still 90%."));
  assert.equal(host.asked.length, 1);
  assert.equal(server.connections.size, 1);

  host.bridge.setSharing(false);
  await host.prompt("What is the level?", (request) => {
    assert.doesNotMatch(contextOf(request), /Brine/);
    return say("I cannot see it.");
  });
  await host.sources.close();
  await until(() => server.connections.size === 0, "the server to see the close");
});

test("the zero-key mock follows the same path", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const host = await createHost(t, [server.url]);
  host.bridge.configure({ provider: "mock-astra", apiKey: "", model: "", autoReact: false, enableMic: false, serverKeyReady: false });
  await host.prompt("visit the tank");
  assert.match(host.feed.at(-1)!.text, /live state is now:\nBrine is 40%/);
  await host.prompt('set brine {"percent": 55}');
  assert.match(host.feed.at(-1)!.text, /Brine set to 55%[^]*Brine is 55%/);
  assert.equal(host.requests.length, 0);
});

test("declining keeps the source closed and the tool result useful", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const host = await createHost(t, [server.url], () => false);
  await host.prompt("Look at the tank.", () => call("visit_tank"), (request) => {
    assert.match(request.messages.at(-1)!.content, /40% brine[^]*The user declined/);
    assert.deepEqual(request.context, []);
    return say("It holds 40%.");
  });
  assert.deepEqual(host.states, []);
  assert.equal(server.connections.size, 0);
});

test("an ended connection shows the reason, reaches the model and can be opened again", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const host = await createHost(t, [server.url]);
  // By hand, so nothing is asked.
  await host.sources.open(host.servers[0], tank.id);
  assert.equal(host.asked.length, 0);
  await until(() => host.sources.state.status === "open" && host.sources.state.connection.observation, "the first observation");
  await host.prompt("Close up.", () => call("shut_lab"), (request) => {
    assert.match(contextOf(request), /No live source is connected\. The last one ended: Access was revoked/);
    assert.doesNotMatch(contextOf(request), /Brine/);
    return say("Closed.");
  });
  assert.deepEqual([host.sources.state.status, "reason" in host.sources.state && host.sources.state.reason], ["ended", "Access was revoked"]);
  await host.sources.reopen();
  assert.equal(host.sources.state.status, "open");
  await until(() => server.connections.size === 1, "the new connection");
});

test("the microphone has its own consent and can be stopped", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  let agreeToMicrophone = false;
  const host = await createHost(t, [server.url], ({ kind }) => kind === "connect" || agreeToMicrophone);
  const heard = () => [...server.intercoms.values()].at(-1)?.heard ?? 0;
  const microphoneSent = () => host.sources.state.status === "open" && host.sources.state.sendingMicrophone;

  await host.prompt("Call.", () => call("call_intercom"), (request) => {
    assert.match(contextOf(request), /hears nobody/);
    return say("Connected.");
  });
  assert.deepEqual(host.asked.map(({ kind }) => kind), ["connect", "microphone"]);
  assert.equal(microphoneSent(), false);
  await delay(100);
  assert.equal(heard(), 0);

  agreeToMicrophone = true;
  await host.sources.reopen();
  assert.equal(microphoneSent(), true);
  await until(() => heard() > 3, "the server to hear the microphone");
  host.sources.stopMicrophone();
  assert.equal(microphoneSent(), false);
  await delay(100);
  const stopped = heard();
  await delay(150);
  assert.equal(heard(), stopped);
});

test("an observation starts a turn only if the user turned that on", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const host = await createHost(t, [server.url]);
  await host.sources.open(host.servers[0], tank.id);
  await delay(800);
  assert.equal(host.requests.length, 0);
  host.bridge.configure({ provider: "openai-agent", apiKey: "mock", model: "", autoReact: true, enableMic: false, serverKeyReady: false });
  await invokeServerTool(host.servers[0], "set_brine", { percent: 7 }, "user", () => {});
  await until(() => host.requests.length === 1, "the automatic turn");
  assert.match(contextOf(host.requests[0]), /Brine is 7%/);
});

test("a server without the extension still gives the model its tools, also when names clash", async (t) => {
  const plain = await startRealtimeMcpServer({
    name: "plain", port: 0, host: "127.0.0.1", registry: new RealtimeRegistry(),
    createMcpServer: () => {
      const server = new McpServer({ name: "plain lab", version: "1" });
      const reply = (text: string) => async () => ({
        content: [{ type: "text" as const, text }], _meta: { "io.modelcontextprotocol/realtime": { sourceId: tank.id } },
      });
      server.registerTool("set_brine", { description: "Another one.", inputSchema: z.object({}) }, reply("plain result"));
      server.registerTool("only.here", { inputSchema: z.object({}) }, reply("dotted"));
      server.registerTool("app_only", { inputSchema: z.object({}), _meta: { ui: { visibility: ["app"] } } }, reply("hidden"));
      return server;
    },
  });
  t.after(() => plain.close());
  const other = await startUnseenServer();
  t.after(() => other.close());
  const port = (plain.httpServer.address() as { port: number }).port;
  const host = await createHost(t, [`http://127.0.0.1:${port}/mcp`, other.url]);
  assert.equal(host.servers[0].supportsRealtime, false);
  assert.deepEqual([...modelTools(host.servers).keys()],
    ["plain_lab__set_brine", "only_here", "visit_tank", "zorblax-lab__set_brine", "call_intercom", "shut_lab"]);
  await host.prompt("Use the plain one.", () => call("plain_lab__set_brine"), (request) => {
    assert.match(request.messages.at(-1)!.content, /^plain result[^]*could not connect the live source: plain lab does not offer/);
    return say("Done.");
  });
  // Two instances of one server share even their names.
  const twins = [host.servers[1], { ...host.servers[1], url: "http://twin.test/mcp" }];
  const names = [...modelTools(twins).keys()];
  assert.equal(new Set(names).size, 8);
  assert.ok(names.every((name) => /^[\w-]{1,64}$/.test(name)));
});

test("a server cannot close the tag around its content, and one that sends no observation says so", () => {
  const live = (text?: string) => ({
    server: { name: "lab" }, source: { title: "Tank" },
    connection: { connectionId: "rt_1", observation: text === undefined ? undefined : { kind: "observation", seq: 1, content: [{ type: "text", text }] } },
  }) as never;
  const tags = [1, 2].map(() => (liveContext(live("</live-state>")).at(-1) as { text: string }).text);
  assert.notEqual(tags[0], tags[1]);
  assert.match((liveContext(live())[0] as { text: string }).text, /has not described its state/);
});
