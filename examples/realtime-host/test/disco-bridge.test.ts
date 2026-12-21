import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRealtimeClientExtension, listSources, openWebSocketConnection,
} from "@mcp-realtime/ext-realtime/client";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SOURCE_ID } from "@mcp-realtime/disco-synth-server/protocol";
import { createStudio, SERVER_NAME } from "../../disco-synth-server/server";
import { LiveModelBridge } from "../src/model-bridge";

test("the model learns whether the studio accepted each live command", async (t) => {
  const document = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  const bridge = new LiveModelBridge({
    onEntry() {},
    onStatusChange() {},
    getServers: () => [],
    callTool: async () => assert.fail("Unexpected model tool call"),
    openSource: async () => assert.fail("Unexpected model source open"),
  });
  const studio = createStudio();
  const server = await startRealtimeMcpServer({
    name: SERVER_NAME, host: "127.0.0.1", port: 0, registry: studio.registry, createMcpServer: studio.createServer,
  });
  const client = new Client(
    { name: "disco-bridge-test", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] },
  );
  t.after(async () => {
    bridge.detachSession();
    await client.close();
    await server.close();
    if (document) Object.defineProperty(globalThis, "document", document);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`)));
  const descriptor = (await listSources(client)).find(({ id }) => id === SOURCE_ID);
  assert.ok(descriptor);
  bridge.attachSession(await openWebSocketConnection(client, SOURCE_ID), descriptor);
  const send = (payload: object) =>
    bridge["executeTool"]({ id: "call", name: "realtime_send", arguments: { payload } } as never, new AbortController().signal);

  const accepted = { sent: true, confirmed: true, sourceId: SOURCE_ID };
  assert.deepEqual(await send({ type: "synth:transport", bpm: 126 }), accepted);
  // Commands in flight together must each get their own verdict.
  const [tooFast, organ, empty, badChord] = await Promise.all([
    send({ type: "synth:transport", bpm: 999 }),
    send({ type: "synth:set_stem", stem: "chords", timbre: "phaser-organ" }),
    send({ type: "synth:patch" }),
    send({ type: "synth:patch", bars: ["H7", "F", "G", "C"] }),
  ]);
  assert.match(String(tooFast.error), /bpm: .*160/);
  assert.deepEqual(organ, accepted);
  assert.match(String(empty.error), /at least one/);
  assert.match(String(badChord.error), /bars\.0/);
  const { transport, stems } = studio.engine.getState();
  assert.deepEqual([transport.bpm, stems.chords.timbre], [126, "phaser-organ"]);
});
