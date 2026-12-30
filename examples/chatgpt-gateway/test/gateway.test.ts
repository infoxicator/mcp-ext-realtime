import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { RealtimeRegistry, startRealtimeMcpServer, type RunningRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { connectSource, createRealtimeClientExtension, listSources } from "@mcp-realtime/ext-realtime/client";
import { Client, StreamableHTTPClientTransport, type CallToolResult } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { Gateway, withoutTopLevelUnion } from "../gateway.js";
import { withoutShell } from "../policy.js";

const KEY = "a-secret-key";
const servers: RunningRealtimeMcpServer[] = [];
const clients: Client[] = [];
let gateway: Gateway;
let local: string;
let open: string;

/** A server with a tool of its own, one that every server has, and a live source. */
async function start(name: string) {
  const registry = new RealtimeRegistry();
  registry.registerSource({
    id: `${name}-source`, title: name, profiles: ["websocket"], data: ["observations"], stateResource: `test://${name}/state`,
  }, { describeState: () => [{ type: "text", text: `state of ${name}` }] });
  const running = await startRealtimeMcpServer({
    name, port: 0, host: "localhost", registry,
    createMcpServer: () => {
      const server = new McpServer({ name, version: "1" }, { extensions: [registry.createServerExtension()] });
      const answer = async (): Promise<CallToolResult> => ({ content: [{ type: "text", text: name }], _meta: { "test/kept": name } });
      server.registerTool("shared", {}, answer);
      server.registerTool(`only_${name}`, {}, answer);
      return server;
    },
  });
  servers.push(running);
  return { name, url: `http://localhost:${(running.httpServer.address() as AddressInfo).port}/mcp` };
}

async function connect(url: string) {
  const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  clients.push(client);
  return client;
}

before(async () => {
  const upstreams = [...await Promise.all([start("one"), start("two")]), { name: "gone", url: "http://localhost:9/mcp" }];
  gateway = new Gateway({ upstreams, policy: async (tool) => tool === "only_two" ? "Not from outside." : undefined });
  local = `http://localhost:${(await gateway.listen(0)).port}`;
  open = `http://localhost:${(await gateway.listen(0, KEY)).port}`;
});
after(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await gateway.close();
  await Promise.all(servers.map((server) => server.close()));
});

const names = async (client: Client) => (await client.listTools()).tools.map(({ name }) => name).sort();
const post = (url: string, headers: Record<string, string> = {}) => fetch(url, {
  method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
}).then(({ status }) => status);

test("every server's tools and resources are there, also when one is not running", async () => {
  const client = await connect(`${local}/mcp`);
  assert.deepEqual(await names(client), ["one__shared", "only_one", "only_two", "two__shared"]);
  const result = await client.callTool({ name: "two__shared", arguments: {} });
  assert.deepEqual(result.content, [{ type: "text", text: "two" }]);
  assert.equal(result._meta?.["test/kept"], "two", "an App needs the result's _meta");
  const { contents } = await client.readResource({ uri: "test://one/state" });
  assert.equal((contents[0] as { text: string }).text, "state of one");
  await assert.rejects(client.callTool({ name: "nothing", arguments: {} }));
});

test("one server has its own address", async () => {
  assert.deepEqual(await names(await connect(`${local}/one/mcp`)), ["only_one", "shared"]);
});

test("a program on this computer can open a source and close it", async () => {
  const client = await connect(`${local}/mcp`);
  const sources = await listSources(client);
  assert.deepEqual(sources.map(({ id }) => id), ["one-source", "two-source"]);
  const connection = await connectSource(client, sources[1]!);
  const text = await new Promise((resolve) => connection.onObservation(({ content }) => resolve(content[0])));
  assert.deepEqual(text, { type: "text", text: "state of two" });
  await connection.close();
});

test("the public address needs the key, has no sources and follows the policy", async () => {
  assert.equal(await post(`${open}/mcp`), 404);
  assert.equal(await post(`${open}/wrong-secret/mcp`), 404);
  const client = await connect(`${open}/${KEY}/mcp`);
  await assert.rejects(listSources(client));
  const refused = await client.callTool({ name: "only_two", arguments: {} });
  assert.equal(refused.isError, true);
  assert.equal((await client.callTool({ name: "only_one", arguments: {} })).isError ?? false, false);
});

test("a web page cannot use the local address, and the extension can", async () => {
  assert.equal(await post(`${local}/mcp`, { origin: "https://chatgpt.com" }), 403);
  assert.equal(await post(`${local}/mcp`, { origin: "chrome-extension://abc" }), 200);
});

test("a local server is at the local address only, for one extension", async (t) => {
  const guarded = new Gateway({ upstreams: [await start("open"), { ...await start("private"), localOnly: true }], extensionId: "ours" });
  t.after(() => guarded.close());
  const [here, outside] = [await guarded.listen(0), await guarded.listen(0, KEY)].map(({ port }) => `http://localhost:${port}`);
  const user = await connect(`${here}/mcp`);
  assert.ok((await names(user)).includes("only_private"));
  assert.deepEqual((await listSources(user)).map(({ id }) => id), ["open-source", "private-source"]);
  assert.equal(await post(`${here}/mcp`, { origin: "chrome-extension://ours" }), 200);
  assert.equal(await post(`${here}/mcp`, { origin: "chrome-extension://other" }), 403);

  const stranger = await connect(`${outside}/${KEY}/mcp`);
  assert.deepEqual(await names(stranger), ["only_open", "shared"]);
  // The gateway knows this tool and resource by now, from the local address.
  await user.listResources();
  await assert.rejects(stranger.callTool({ name: "only_private", arguments: {} }));
  await assert.rejects(stranger.callTool({ name: "private__shared", arguments: {} }));
  await assert.rejects(stranger.readResource({ uri: "test://private/state" }));
  assert.equal(await post(`${outside}/${KEY}/private/mcp`), 404);
});

test("ChatGPT cannot start a shell, or type into one that the user started", async () => {
  const running = (preset: string) => async () => ({ content: [], structuredContent: { preset } });
  assert.ok(await withoutShell("pty_start", { preset: "shell" }, running("live-metrics")));
  assert.equal(await withoutShell("pty_start", { preset: "deploy-wizard" }, running("shell")), undefined);
  assert.ok(await withoutShell("pty_send_input", { data: "ls\r" }, running("shell")));
  assert.equal(await withoutShell("pty_send_input", { data: "y\r" }, running("deploy-wizard")), undefined);
});

test("a union at the top of a tool's input becomes one object", () => {
  const variant = (operation: string, name: string) => ({
    type: "object", properties: { operation: { type: "string", const: operation }, [name]: { type: "string" } }, required: ["operation", name],
  });
  assert.deepEqual(withoutTopLevelUnion({ type: "object", oneOf: [variant("a", "x"), variant("b", "y")] } as never), {
    type: "object", required: ["operation"],
    properties: { operation: { type: "string", enum: ["a", "b"] }, x: { type: "string" }, y: { type: "string" } },
  });
});
