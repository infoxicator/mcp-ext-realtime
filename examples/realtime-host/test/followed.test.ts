import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { agentTurnRequestSchema, type AgentTurnRequest, type AgentTurnResult } from "../src/agent-protocol";
import { FollowedSources, type Followed } from "../src/followed";
import { invokeServerTool, probeAndConnectServer, type ConnectedServer } from "../src/mcp-client";
import { LiveModelBridge } from "../src/model-bridge";
import { modelTools } from "../src/model-context";
import { acceptsMicrophone, type ConsentRequest } from "../src/sources";
import { startUnseenServer, tank } from "./unseen-server";

const call = (...calls: Array<[string, Record<string, unknown>]>): AgentTurnResult => ({ text: "", toolCalls: calls.map(([name, args]) => ({ id: crypto.randomUUID(), name, arguments: args })) });
const lastResults = ({ messages }: AgentTurnRequest) => messages.slice(messages.findLastIndex(({ role }) => role === "assistant") + 1).map(({ content }) => content);

async function until(check: () => unknown, what: string) {
  for (const deadline = Date.now() + 5_000; !check(); await delay(10)) if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
}

async function setUp(t: TestContext, agree: (request: ConsentRequest) => boolean = () => true, withheld?: (server: ConnectedServer) => string | undefined) {
  const running = await Promise.all(["lab-a", "lab-b"].map((name) => startUnseenServer({ name })));
  const servers = await Promise.all(running.map(({ url }) => probeAndConnectServer(url, () => {})));
  const asked: ConsentRequest[] = [];
  let shown: Followed[] = [];
  const followed = new FollowedSources({
    servers: () => servers, consent: async (request) => { asked.push(request); return agree(request); }, onChange: (now) => { shown = now; }, withheld,
    connect: { WebSocket: WebSocket as never },
  });
  t.after(async () => {
    await followed.close();
    await Promise.all(servers.map(({ client }) => client?.close()));
    await Promise.all(running.map((server) => server.close()));
  });
  return { running, servers, followed, asked, shown: () => shown };
}

test("a model follows sources of two servers at once and looks back at both, without an App", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ play: async () => {} }) } });
  t.after(() => previous ? Object.defineProperty(globalThis, "document", previous) : Reflect.deleteProperty(globalThis, "document"));
  const { running, servers, followed, asked } = await setUp(t);
  const second = `lab-b/${tank.id}`;
  const steps: Array<(request: AgentTurnRequest) => AgentTurnResult> = [
    ({ tools }) => {
      assert.deepEqual(tools.slice(0, 4).map(({ name }) => name), ["live_sources", "follow_source", "stop_source", "look_back"]);
      return call(["follow_source", { source: tank.id }], ["follow_source", { source: second }]);
    },
    (request) => {
      assert.deepEqual(lastResults(request).map((text) => text.slice(0, 9)), ["Following", "Following"]);
      running[1].setBrine(77);
      return call(["live_sources", {}]);
    },
    () => call(["look_back", { source: tank.id }], ["look_back", { source: second }]),
    (request) => {
      const [a, b] = lastResults(request).map((text) => JSON.parse(text));
      assert.match(JSON.stringify(a.states), /Brine is 40%/);
      assert.doesNotMatch(JSON.stringify(a.states), /77/);
      assert.match(JSON.stringify(b.states), /Brine is 77%/);
      assert.equal(a.plusMinusMs, null, "Nothing is known about when the server saw this.");
      return { text: "Done.", toolCalls: [] };
    },
  ];
  const realFetch = globalThis.fetch;
  const failures: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (input !== "/api/agent/turn") return realFetch(input, init);
    const request = agentTurnRequestSchema.parse(JSON.parse(init!.body as string));
    const step = steps.shift()!;
    // Gives the server time to announce a change.
    if (steps.length === 1) await delay(800);
    try { return Response.json(step(request)); } catch (error) { failures.push(error); throw error; }
  });
  const said: string[] = [];
  const bridge = new LiveModelBridge({
    onEntry: ({ role, text }) => { if (role === "model") said.push(text); }, onStatusChange: () => {}, getServers: () => servers, hostTools: () => followed.tools(),
    callTool: ({ server, tool }, args) => invokeServerTool(server, tool.name, args, "model", () => {}), onToolResult: async () => undefined,
  });
  bridge.configure({ provider: "openai-agent", apiKey: "mock", model: "", autoReact: false, enableMic: false, serverKeyReady: false });
  t.after(() => bridge.clearChat());
  await bridge.sendUserPrompt("Compare the tanks.");
  await until(() => said.length || failures.length, "the answer");
  assert.deepEqual(failures, []);
  assert.deepEqual(asked.map(({ kind, server }) => [kind, server.name]), [["follow", "lab-a"], ["follow", "lab-b"]]);
});

test("the user can refuse one source, and stopping one deletes only what was kept of it", async (t) => {
  let agrees = false;
  const { running, followed, shown } = await setUp(t, () => agrees);
  const second = `lab-b/${tank.id}`;
  assert.match(await followed.follow(tank.id), /refused/);
  assert.equal(running[0].connections.size, 0);
  agrees = true;
  await followed.follow(tank.id);
  await followed.follow(second);
  await until(() => shown().every(({ status, history }) => status === "live" && history.kinds.length), "both");
  const [{ history }] = shown();
  await followed.stop(tank.id);
  assert.deepEqual(history.kinds, []);
  assert.deepEqual(shown().map(({ name }) => name), [second]);
  await until(() => !running[0].connections.size, "the server to see it");
  assert.equal(running[1].connections.size, 1);
});

test("a source that is lost is followed again", async (t) => {
  const { running, followed, shown } = await setUp(t);
  await followed.follow(tank.id);
  for (const connection of [...running[0].connections]) void connection.end("source_ended");
  await until(() => shown()[0]?.status === "connection lost", "the loss");
  await until(() => shown()[0]?.status === "live" && running[0].connections.size === 1, "the new connection");
});

test("a server's tool with the name of a host tool stays available under another name", async (t) => {
  const { servers } = await setUp(t);
  assert.ok(modelTools(servers.slice(0, 1), ["visit_tank"]).has("lab-a__visit_tank"));
  assert.ok(modelTools(servers.slice(0, 1)).has("visit_tank"));
});

test("what the user paused cannot be read through the history either", async (t) => {
  let paused = false;
  const { followed, shown } = await setUp(t, undefined, ({ name }) => paused && name === "lab-a" ? "The user paused it." : undefined);
  const second = `lab-b/${tank.id}`;
  const lookBack = (source: string) => followed.tools().find(({ name }) => name === "look_back")!.call({ source });
  await followed.follow(tank.id);
  await followed.follow(second);
  await until(() => shown().every(({ history }) => history.kinds.length), "both");
  assert.match((await lookBack(tank.id)).text, /Brine is 40%/);
  const running = lookBack(tank.id);
  paused = true;
  for (const result of [await running, await lookBack(tank.id)]) assert.deepEqual(result, { text: "The user paused it.", images: [], isError: true });
  assert.match((await lookBack(second)).text, /Brine is 40%/, "Another server is not paused");
  paused = false;
  assert.match((await lookBack(tank.id)).text, /Brine is 40%/);
});

test("the microphone is offered only where the connection carries sound", () => {
  const source = { id: "table", title: "Table", profiles: ["webrtc", "websocket"], media: [{ kind: "audio", direction: "host-to-server" }] } as const;
  const offered = { ...source, profiles: [...source.profiles], media: [...source.media] };
  assert.equal(acceptsMicrophone(offered), true);
  assert.equal(acceptsMicrophone(offered, "websocket"), false);
  assert.equal(acceptsMicrophone({ ...offered, profiles: ["websocket"] }), false);
});
