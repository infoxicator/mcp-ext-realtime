import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { assertVideo, openHost, serve, textOf, until } from "@mcp-realtime/testing";
import { createServer, registry } from "../server.js";
import { Camera } from "../src/camera-device.js";

test("a model watches the camera, aims it with tools, and learns what the user changed", async (t) => {
  const server = await serve(t, { registry, createMcpServer: createServer });
  const host = await server.host();
  const connected = await host.call("connect_camera_feed", { cameraId: "front-driveway" });
  assert.match(textOf(connected), /points straight ahead.*spotlight is off/);
  const feed = await host.follow(connected);
  assert.deepEqual(feed.source.data, ["observations", "app"]);
  await assertVideo(feed);
  await feed.bothSay(/Front Driveway.*straight ahead/);

  // The result reports the effect, and the user sees the same movement.
  const moved = await host.call("move_camera", { cameraId: "front-driveway", direction: "right" });
  assert.ok(!moved.isError);
  assert.match(textOf(moved), /The camera moved. It points 15% right/);
  await feed.bothSay(/points 15% right/);
  await until(() => (feed.app.at(-1) as { ptz: { pan: number } }).ptz.pan === 15, "the view to follow the model");

  // A claimed actor does not matter: this came from the user's side.
  feed.connection.sendApp({ type: "camera:spotlight", enabled: true, actor: "model" });
  await feed.bothSay(/spotlight is on\.\nLast change from the user's side: Spotlight on/);

  // Nothing changed, so there is nothing to say. What appears in the picture is for the model to see.
  await delay(600);
  const said = feed.observations.length;
  const read = feed.resource.length;
  feed.connection.sendApp({ type: "scene:inject_event", event: "delivery_van" });
  await until(() => (feed.app.at(-1) as { anomaly: string }).anomaly === "Delivery Van", "the simulated van");
  await delay(1_200);
  assert.deepEqual([feed.observations.length, feed.resource.length], [said, read]);
  assert.ok(!/van/i.test(textOf(await host.call("get_camera_snapshot", {}))));
  feed.connection.sendApp({ type: "ptz:move", direction: "sideways" });
  assert.equal(feed.connection.state, "open");
});

test("a rejected action says so", async (t) => {
  const server = await serve(t, { registry, createMcpServer: createServer });
  const { call } = await server.host();
  let result = await call("move_camera", { cameraId: "back-patio", direction: "zoom_out" });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /did not move.*at its limit/);
  result = await call("move_camera", { cameraId: "roof", direction: "left" });
  assert.equal(result.isError, true);
  const webcam = new Camera("back-patio", "webcam");
  assert.match(webcam.move("left", "model").message, /no motor/);
  assert.equal(webcam.move("left", "model").ok, false);
});

test("a host without the extension gets a picture, and it follows the camera", async (t) => {
  const server = await serve(t, { registry, createMcpServer: createServer });
  const { call, subscribe } = await openHost(t, `${server.url}/mcp`, "ada", false);
  const [state, other] = [await subscribe("security-cam://back-patio/state"), await subscribe("security-cam://front-driveway/state")];
  const said = other.length;
  const picture = async () => {
    const { content } = await call("get_camera_snapshot", { cameraId: "back-patio" });
    const image = (content as Array<{ type: string; data?: string }>).find(({ type }) => type === "image");
    return Buffer.from(image!.data!, "base64");
  };
  const before = await picture();
  assert.equal(before.readUInt16BE(0), 0xffd8);
  await call("set_camera_spotlight", { cameraId: "back-patio", enabled: true });
  await call("flag_camera_event", { cameraId: "back-patio", note: "Gate left open" });
  assert.notDeepEqual(await picture(), before);
  assert.match(textOf(await call("connect_camera_feed", { cameraId: "back-patio" })), /spotlight is on.\nFlagged: Gate left open/);
  // It can follow the state too, and hears nothing about the other camera.
  await until(() => /spotlight is on\.\nFlagged: Gate left open/.test(state.at(-1) ?? ""), "the subscribed state");
  assert.equal(other.length, said);
});
