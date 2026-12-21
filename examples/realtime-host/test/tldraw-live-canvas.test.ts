import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRealtimeClientExtension, listSources, openWebSocketConnection, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createServer, registry, SERVER_NAME } from "../../tldraw-mcp-server/server";
import { SOURCE_ID, serverMessage, type CanvasEvent } from "../../tldraw-mcp-server/src/canvas-protocol";
import { LiveModelBridge } from "../src/model-bridge";

function nextEvent<T extends CanvasEvent["type"]>(session: RealtimeConnection, type: T) {
  return new Promise<Extract<CanvasEvent, { type: T }>>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${type}`));
    }, 3_000);
    const unsubscribe = session.onData((payload, meta) => {
      if (meta.sender !== "server") return;
      const event = serverMessage.safeParse(payload);
      if (!event.success || event.data.type !== type) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(event.data as Extract<CanvasEvent, { type: T }>);
    });
  });
}

test("live and stateless tldraw edits broadcast cursors and human presence reaches the model", async (t) => {
  const document = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  t.after(() => {
    if (document) Object.defineProperty(globalThis, "document", document);
    else Reflect.deleteProperty(globalThis, "document");
  });
  const bridge = new LiveModelBridge({
    onEntry() {},
    onStatusChange() {},
    getServers: () => [],
    callTool: async () => assert.fail("Unexpected model tool call"),
    openSource: async () => assert.fail("Unexpected model source open"),
  });
  const server = await startRealtimeMcpServer({
    name: SERVER_NAME, host: "127.0.0.1", port: 0, legacy: "reject", registry, createMcpServer: createServer,
  });
  const client = new Client(
    { name: "tldraw-live-test", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] },
  );
  t.after(async () => {
    bridge.detachSession();
    await client.close();
    await server.close();
  });

  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`));
  await client.connect(transport);
  assert.equal(transport.protocolVersion, "2026-07-28");
  const descriptor = (await listSources(client)).find(({ id }) => id === SOURCE_ID);
  assert.ok(descriptor);
  const session = await openWebSocketConnection(client, SOURCE_ID);
  bridge.attachSession(session, descriptor);

  const liveCursor = nextEvent(session, "tldraw:presence");
  session.send({
    type: "tldraw:apply_ops",
    actions: [
      { op: "create", shapeId: "arrow", _type: "arrow", x: 10, y: 20, end: { x: 80, y: 40 } },
      { op: "create", shapeId: "box", _type: "rectangle", x: 100, y: 200, w: 60, h: 40 },
    ],
  }, "model");
  assert.deepEqual(await liveCursor, {
    type: "tldraw:presence", actor: "agent", connectionId: session.connectionId,
    cursor: { x: 130, y: 220 }, selectedIds: [],
  });

  const [toolResult, toolCursor] = await Promise.all([
    client.callTool({ name: "tldraw_apply_actions", arguments: { actions: [{ op: "delete", shapeId: "box" }] } }),
    nextEvent(session, "tldraw:presence"),
  ]);
  assert.ok(!toolResult.isError);
  assert.deepEqual(toolCursor, {
    type: "tldraw:presence", actor: "agent", connectionId: "agent",
    cursor: { x: 130, y: 220 }, selectedIds: [],
  });

  const pointed = nextEvent(session, "tldraw:presence");
  session.send({ type: "tldraw:presence", cursor: { x: 42.64, y: -17.86 }, selectedIds: ["shape:arrow"] }, "human");
  await pointed;
  const context = async () => {
    const data = (await bridge["sourceContext"]()).split("\n")[1];
    return JSON.parse(data).tldraw;
  };
  const modelState = await context();
  assert.deepEqual(modelState.cursors, [{ connectionId: session.connectionId, x: 42.6, y: -17.9 }]);
  assert.deepEqual(modelState.selectedIds, ["shape:arrow"]);
  assert.equal(modelState.shapes[0].id, "shape:arrow");
  assert.deepEqual(modelState.shapes[0].end, { x: 80, y: 40 });

  const left = nextEvent(session, "tldraw:presence");
  session.send({ type: "tldraw:presence", cursor: null, selectedIds: ["shape:arrow"] }, "human");
  await left;
  const afterLeave = await context();
  assert.deepEqual(afterLeave.cursors, []);
  assert.equal(afterLeave.lastCursor?.x, 42.6);
  assert.equal(afterLeave.lastCursor?.y, -17.9);
  assert.equal(afterLeave.lastCursor?.stale, true);
  assert.equal(afterLeave.pointingAt?.shapeId, "shape:arrow");
  assert.deepEqual(afterLeave.selectedIds, ["shape:arrow"]);

  // Socket-backed realtime_inspect reads shapes/pointer without HTTP MCP calls and glides the Agent cursor
  assert.ok(bridge["tools"]().some((tool) => tool.name === "realtime_inspect"));
  const inspectCursor = nextEvent(session, "tldraw:presence");
  const inspected = await bridge["executeTool"]({ id: "inspect-1", name: "realtime_inspect", arguments: {} }, new AbortController().signal);
  assert.equal((inspected as { pointingAt?: { shapeId?: string } }).pointingAt?.shapeId, "shape:arrow");
  assert.deepEqual(await inspectCursor, {
    type: "tldraw:presence", actor: "agent", connectionId: session.connectionId,
    cursor: { x: 60.6, y: 0.1 }, selectedIds: [],
  });

  const hidden = nextEvent(session, "tldraw:presence");
  session.send({ type: "tldraw:cursor", cursor: null }, "model");
  assert.deepEqual(await hidden, {
    type: "tldraw:presence", actor: "agent", connectionId: session.connectionId, cursor: null, selectedIds: [],
  });

  const execCursor = nextEvent(session, "tldraw:presence");
  session.send({ type: "tldraw:exec", actions: [{ op: "update", shapeId: "arrow", x: 55 }] }, "model");
  assert.deepEqual(await execCursor, {
    type: "tldraw:presence", actor: "agent", connectionId: session.connectionId,
    cursor: { x: 55, y: 20 }, selectedIds: [],
  });

  await session.close();
  const observer = await openWebSocketConnection(client, SOURCE_ID);
  const snapshot = nextEvent(observer, "tldraw:snapshot");
  observer.send({ type: "tldraw:sync" });
  assert.deepEqual((await snapshot).presence, [{
    actor: "agent", connectionId: "agent", cursor: { x: 130, y: 220 }, selectedIds: [],
  }]);
  await observer.close();
});
