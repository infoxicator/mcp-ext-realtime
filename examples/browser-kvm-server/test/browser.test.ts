import assert from "node:assert/strict";
import { test } from "node:test";
import { matchControls } from "../src/browser-engine.js";
import { openFallback } from "../src/fallback.js";
import {
  clientMessageSchema, receiptSchema, serverMessageSchema, VIEWPORT, viewportPoint, type CommandInput,
} from "../src/protocol.js";
import { z } from "zod";

test("browser commands validate and expose their wire defaults in input JSON Schema", () => {
  const click = clientMessageSchema.parse({ type: "browser:click", x: 0.25, y: 0.5 });
  assert.deepEqual(click, { type: "browser:click", actor: "human", x: 0.25, y: 0.5, count: 1, button: "left" });
  assert.equal(clientMessageSchema.safeParse({ ...click, x: -1 }).success, false);
  assert.equal(clientMessageSchema.safeParse({ ...click, actor: "model" }).success, false);
  assert.equal(clientMessageSchema.safeParse({ type: "browser:navigate", url: "file:///tmp/test" }).success, false);
  const schema = z.toJSONSchema(clientMessageSchema, { io: "input" });
  assert.equal(schema.oneOf?.length, 10);
  assert.equal(z.toJSONSchema(serverMessageSchema).oneOf?.length, 2);
  assert.equal(receiptSchema.safeParse({ type: "browser:action_receipt", ok: true }).success, false);
});

test("coordinates map normalized values and explicit CSS pixels to the captured viewport", () => {
  assert.deepEqual(viewportPoint({ x: 0.25, y: 0.5 }), { x: VIEWPORT.width / 4, y: VIEWPORT.height / 2 });
  assert.deepEqual(viewportPoint({ x: 1, y: 1 }), { x: VIEWPORT.width - 1, y: VIEWPORT.height - 1 });
  assert.deepEqual(viewportPoint({ x: 1, y: 1, space: "viewport" }), { x: 1, y: 1 });
  assert.deepEqual(viewportPoint({ x: 40, y: 120 }), { x: 40, y: 120 });
  assert.throws(() => viewportPoint({ x: 40, y: 120, space: "normalized" }), /Normalized/);
});

test("control names match the way people say them", () => {
  const controls = [
    { role: "heading", name: "Name" }, { role: "button", name: "Rename" }, { role: "textbox", name: "Full name *" },
    { role: "textbox", name: "Name" }, { role: "button", name: "Reserve room" }, { role: "link", name: "Reserve room later" },
  ];
  const first = (name: string, textOnly = false) => matchControls(controls, name, textOnly)[0];
  assert.equal(first("name", true), controls[3]);
  assert.equal(first("the Name field", true), controls[3]);
  assert.equal(first("full name", true), controls[2]);
  assert.equal(first("Reserve room button"), controls[4]);
  assert.equal(first("Reserve room", true), undefined);
  assert.equal(first("field", true), undefined);
});

test("offline renderer redraws a deterministic canvas and accepts a booking", async () => {
  let frame = Buffer.alloc(0);
  const url = "http://127.0.0.1:3108/playground";
  const browser = openFallback(url, (next) => { frame = Buffer.from(next); });
  const input = (command: CommandInput) => {
    const parsed = clientMessageSchema.parse(command);
    assert.ok(parsed.type !== "browser:set_control");
    return browser.input(parsed, null);
  };
  const initial = frame;
  assert.ok(frame.subarray(0, 20).toString().startsWith(`P6\n${VIEWPORT.width} ${VIEWPORT.height}\n255\n`));
  await input({ type: "browser:click", x: 180, y: 275 });
  await input({ type: "browser:type", text: "Jamie", submit: true });
  assert.ok((await browser.landmarks()).some(({ role, name }) => role === "status" && name.includes("reserved for Jamie")));
  assert.ok(!frame.equals(initial));
  await input({ type: "browser:navigate", url: `${url}?test=1` });
  assert.equal((await browser.page()).canGoBack, true);
  await input({ type: "browser:back" });
  assert.equal((await browser.page()).url, url);
  assert.ok(frame.equals(initial));
  await assert.rejects(input({ type: "browser:navigate", url: "https://example.com" }), /only the local playground/);
  await browser.close();
});
