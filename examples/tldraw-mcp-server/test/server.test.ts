import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { canStreamPages } from "@mcp-realtime/browser-kvm-server/page-video";
import { sameState, serve, textOf, until } from "@mcp-realtime/demo-state/testing";
import { assertVideo, serve as serveMedia } from "@mcp-realtime/testing";
import { createCanvasServer } from "../server.js";
import { RESOURCE_URI, type CanvasEvent, type ClientMessage } from "../src/canvas-protocol.js";
import { createFocusedShape } from "../src/focused-shapes.js";

const start = (t: TestContext) => {
  const { registry, createServer } = createCanvasServer();
  return serve(t, { registry, createMcpServer: createServer });
};
const box = { op: "create", shapeId: "box", _type: "rectangle", x: 100, y: 200, w: 60, h: 40, text: "Launch" };
const arrow = { op: "create", shapeId: "arrow", _type: "arrow", x: 10, y: 20, end: { x: 80, y: 40 } };

test("the editor's changes and a model's tools share one canvas, described the same both ways", async (t) => {
  const { host } = await start(t);
  const [ada, ben] = [await host("ada"), await host("ben")];
  const opened = await ada.call("connect_tldraw_canvas");
  const live = await ada.follow(opened);
  assert.ok(textOf(opened).startsWith(await sameState(live, /revision 0.*\nShapes: none/)));

  const applied = await ada.call("tldraw_apply_actions", { revision: 0, actions: [box, arrow] });
  assert.ok(!applied.isError, textOf(applied));
  await sameState(live, /- box: rectangle "Launch" at \(100, 200\), 60 x 40, black\n- arrow: arrow at \(10, 20\), black, pointing to \(90, 60\)[^]*ada added .*\(tool\)/);
  const events = live.app as CanvasEvent[];
  await until(() => events.some((event) => event.type === "tldraw:presence" && event.actor === "agent" && event.cursor?.x === 10), "the agent's pointer");

  const bens = await ben.connect("tldraw-live-canvas");
  const send = (message: ClientMessage) => bens.send({ ...message, actor: "agent" });
  send({ type: "tldraw:presence", cursor: { x: 1, y: 1 }, selectedIds: ["shape:box"] });
  await sameState(live, /Selected in a live view:\n- ben: rectangle "Launch" \(box\)/);
  for (const x of [110, 120, 130]) {
    send({ type: "tldraw:diff", changeId: `x${x}`, edits: [{ op: "update", id: "shape:box", fields: { x }, props: {} }] });
  }
  const moved = await sameState(live, /at \(130, 200\)/);
  assert.match(moved, /ben changed rectangle "Launch" \(box\) \(live view\)/, "The payload cannot say who acted");
  assert.equal(moved.match(/ben changed/g)?.length, 1, "A drag is one change");
  await until(() => (bens.app as CanvasEvent[]).some((event) => event.type === "tldraw:patch" && event.changeId === "x130"), "the sender's confirmation");

  const stale = await ada.call("tldraw_apply_actions", { revision: 1, actions: [{ op: "delete", shapeId: "arrow" }, { op: "update", shapeId: "box", x: 0 }] });
  assert.ok(stale.isError);
  assert.match(textOf(stale), /nothing changed.*revision 1, but in revision 4 ben changed/);
  assert.equal(live.resource.latest, moved, "The valid action in a refused batch has no effect");
  assert.ok(!(await ada.call("tldraw_apply_actions", { revision: 4, actions: [{ op: "update", shapeId: "box", color: "red" }] })).isError);
  await sameState(live, /60 x 40, red/);
});

test("a stroke is one change, and the model cannot act through the connection", async (t) => {
  const { host } = await start(t);
  const ada = await host("ada");
  const live = await ada.follow(await ada.call("connect_tldraw_canvas"));
  const record = { ...createFocusedShape({ ...box, op: "create", _type: "note", w: undefined, h: undefined }, "a1" as never) };
  live.send({ type: "tldraw:diff", changeId: "add", edits: [{ op: "put", record }] });
  live.send({ type: "tldraw:diff", changeId: "grow", edits: [{ op: "update", id: record.id, fields: { y: 1 }, props: {} }] });
  const state = await sameState(live, /revision 2/);
  assert.match(state, /ada added note "Launch"/);
  assert.doesNotMatch(state, /ada changed/);

  live.send({ type: "tldraw:apply_ops", actions: [arrow], changeId: "old" });
  await until(() => (live.app as CanvasEvent[]).some((event) => event.type === "tldraw:error" && event.changeId === "old"), "the error");
  assert.equal(live.resource.latest, state);
});

test("invalid actions say why and change nothing", async (t) => {
  const { host } = await start(t);
  const ada = await host("ada");
  await ada.call("tldraw_apply_actions", { revision: 0, actions: [box] });
  for (const [name, args, reason] of [
    ["tldraw_apply_actions", { revision: 1, actions: [arrow, box] }, /"box" already exists/],
    ["tldraw_apply_actions", { revision: 1, actions: [{ op: "delete", shapeId: "gone" }] }, /no shape "gone"/],
    ["tldraw_apply_actions", { revision: 1, actions: [{ op: "update", shapeId: "box", x: 100 }] }, /already like that/],
    ["tldraw_apply_actions", { revision: 1, actions: [{ op: "update", shapeId: "box", end: { x: 1, y: 1 } }] }, /does not support end/],
    ["tldraw_clear_canvas", { revision: 0 }, /at revision 1, not 0/],
  ] as const) {
    const result = await ada.call(name, args);
    assert.ok(result.isError, JSON.stringify(args));
    assert.match(textOf(result), reason);
  }
  assert.equal(((await ada.call("tldraw_get_shapes")).structuredContent as { revision: number }).revision, 1);
});

test("the whole flow works with no realtime connection", async (t) => {
  const { plainHost } = await start(t);
  const [ada, ben] = [await plainHost("ada"), await plainHost("ben")];
  const state = await ada.subscribeLinked(await ada.call("connect_tldraw_canvas"));
  await ben.call("tldraw_apply_actions", { revision: 0, actions: [box] });
  await state.until(/ben added rectangle "Launch"/);
  await ada.call("tldraw_point_at", { cursor: { x: 5, y: 6 } });
  assert.match(textOf(await ada.call("tldraw_get_shapes", { shapeIds: ["box"] })), /"x":5,"y":6/);
  assert.ok(!(await ada.call("tldraw_clear_canvas", { revision: 1 })).isError);
  await state.until(/Shapes: none[^]*ada deleted rectangle "Launch"/);
});

test("with a hosted canvas, the App shows that page and declares its domain", async (t) => {
  const { registry, createServer } = createCanvasServer({ canvasUrl: "https://canvas.example.com/" });
  const { host } = await serve(t, { registry, createMcpServer: createServer });
  const { contents: [app] } = await (await host("ada")).client.readResource({ uri: RESOURCE_URI });
  assert.deepEqual(app?._meta, { ui: { csp: { frameDomains: ["https://canvas.example.com"] } } });
  assert.match((app as { text: string }).text, /const origin = "https:\/\/canvas\.example\.com";/);
  assert.throws(() => createCanvasServer({ canvasUrl: "http://canvas.example.com" }), /https/);
});

test("the canvas is also live video, over WebRTC", { skip: await canStreamPages() ? false : "needs Chrome and FFmpeg" }, async (t) => {
  const { registry, createServer, close } = createCanvasServer({ video: true });
  const { host } = await serveMedia(t, { registry, createMcpServer: createServer, onShutdown: close });
  const ada = await host();
  const opened = await ada.call("connect_tldraw_canvas");
  const live = await ada.follow(opened, [], "webrtc");
  assert.deepEqual(live.source.media, [{ kind: "video", direction: "server-to-host" }]);
  await ada.call("tldraw_apply_actions", { revision: 0, actions: [box] });
  await live.bothSay(/rectangle "Launch"/);
  await assertVideo(live);
  assert.ok((live.app as CanvasEvent[]).some(({ type }) => type === "tldraw:patch"), "The editor's changes use the same connection");
  assert.equal((await ada.follow(opened)).connection.profile, "websocket", "A host that needs no video gets none");
});
