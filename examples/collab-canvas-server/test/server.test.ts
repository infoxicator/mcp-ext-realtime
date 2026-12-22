import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sameState, serve, textOf, until } from "@mcp-realtime/demo-state/testing";
import { createBoardServer } from "../server.js";
import type { BoardEvent, BoardInput } from "../src/board-protocol.js";

const start = (t: TestContext) => {
  const { registry, createServer } = createBoardServer();
  return serve(t, { registry, createMcpServer: createServer });
};

test("a person's edits and a model's tools share one board, described the same both ways", async (t) => {
  const { host } = await start(t);
  const ada = await host("ada");
  const ben = await host("ben");
  const opened = await ada.call("open_collab_board");
  const live = await ada.follow(opened);
  const first = await sameState(live, /revision 0/);
  assert.ok(textOf(opened).startsWith(first));

  const added = await ada.call("add_node", { kind: "cache", label: "Sessions" });
  assert.ok(!added.isError);
  const { node } = added.structuredContent as { node: { id: string; x: number; y: number } };
  await sameState(live, /#1 .* ada added cache "Sessions" .*\(tool\)/);
  await until(() => (live.app as BoardEvent[]).some((event) => event.type === "shape:upsert" && event.shape.id === node.id), "the live view's copy");

  const bens = await ben.connect("collab-canvas");
  const send = (input: BoardInput) => bens.send({ ...input, actor: "agent" });
  send({ type: "selection:set", id: node.id });
  await sameState(live, new RegExp(`Selected in a live view:\n- ben: ${node.id} "Sessions"`));
  for (const x of [10, 20, 30]) send({ type: "shape:move", id: node.id, x, y: 400 });
  const moved = await sameState(live, /at \(30, 400\)/);
  assert.match(moved, /ben moved "Sessions" to \(30, 400\) .*\(live view\)/, "The payload cannot say who acted");
  assert.equal(moved.match(/ben moved/g)?.length, 1, "A drag is one change");

  const stale = await ada.call("update_node", { id: node.id, revision: 1, label: "Tokens", position: { x: 0, y: 0 } });
  assert.ok(stale.isError);
  assert.match(textOf(stale), /nothing changed.*revision 1, but in revision 4 ben moved "Sessions"/);
  assert.equal(live.resource.latest, moved);
  const renamed = await ada.call("update_node", { id: node.id, revision: 4, label: "Tokens" });
  assert.match(textOf(renamed), /"Tokens" at \(30, 400\).*revision 5/);
  await sameState(live, /ada renamed "Sessions" to "Tokens"/);

  await bens.connection.close();
  await sameState(live, /Selected in a live view: nothing/);
});

test("invalid actions say why, and a person can pause edits with tools", async (t) => {
  const { host } = await start(t);
  const ada = await host("ada");
  const live = await ada.follow(await ada.call("open_collab_board"));
  for (const [name, args, reason] of [
    ["connect_nodes", { from: "client", to: "gone" }, /no node with the ID "gone"/],
    ["connect_nodes", { from: "client", to: "gateway" }, /already connects/],
    ["connect_nodes", { from: "client", to: "client" }, /itself/],
    ["update_node", { id: "client", revision: 0 }, /label or a position/],
    ["delete_node", { id: "client", revision: 7 }, /only at revision 0/],
  ] as const) {
    const result = await ada.call(name, args);
    assert.ok(result.isError, name);
    assert.match(textOf(result), reason);
  }
  live.send({ type: "shape:move", id: "gone", x: 1, y: 1 } satisfies BoardInput);
  await until(() => (live.app as BoardEvent[]).some((event) => event.type === "board:error" && /gone/.test(event.message)), "the live view's error");
  live.send({ type: "agent:toggle", enabled: false } satisfies BoardInput);
  await sameState(live, /Edits with tools are paused by ada/);
  assert.match(textOf(await ada.call("reset_board", { revision: 0 })), /ada paused edits with tools/);
  live.send({ type: "agent:toggle", enabled: true } satisfies BoardInput);
  await sameState(live, /are allowed/);
  assert.ok(!(await ada.call("reset_board", { revision: 0 })).isError);
  assert.match(textOf(await ada.call("update_node", { id: "client", revision: 0, label: "Web" })), /ada reset the board/);
});

test("the whole flow works with no realtime connection", async (t) => {
  const { plainHost } = await start(t);
  const [ada, ben] = [await plainHost("ada"), await plainHost("ben")];
  const state = await ada.subscribeLinked(await ada.call("open_collab_board"));
  const added = await ben.call("add_node", { kind: "db", label: "Orders" });
  const text = await state.until(/ben added db "Orders"/);
  assert.equal(textOf(await ada.call("get_board")), text);
  const { node, revision } = added.structuredContent as { node: { id: string }; revision: number };
  await ada.call("connect_nodes", { from: "app", to: node.id, label: "SQL" });
  await state.until(new RegExp(`- app -> ${node.id} "SQL"`));
  await ada.call("delete_node", { id: node.id, revision });
  assert.doesNotMatch(await state.until(/ada deleted "Orders"/), /- app ->/);
});
