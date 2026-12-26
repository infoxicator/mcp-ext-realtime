import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openHost, sameState, serve, textOf, until } from "@mcp-realtime/demo-state/testing";
import { assertVideo, serve as serveMedia } from "@mcp-realtime/testing";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { createCarServer } from "../server.js";
import { ScriptedMechanic } from "../src/scripted-mechanic.js";
import { TEST_EVENT, WARNING_EVENT, type CarMessage, type DriverCommand, type SimulatedFault } from "../src/protocol.js";

async function start(t: TestContext, fault: SimulatedFault) {
  const { registry, createServer, close, drive } = createCarServer({ fault });
  t.after(close);
  return { ...await serve(t, { registry, createMcpServer: createServer }), drive };
}

/** Holds the pedals, as the view does while someone drives. */
function pedals(t: TestContext, send: (command: DriverCommand) => void) {
  let pressed = { throttle: 0, brake: 0 };
  const timer = setInterval(() => send({ type: "car:pedals", ...pressed }), 100);
  t.after(() => clearInterval(timer));
  return (throttle: number, brake = 0) => { pressed = { throttle, brake }; };
}
const failed = (result: { isError?: boolean; content?: unknown }, reason: RegExp) => {
  assert.ok(result.isError, textOf(result));
  assert.match(textOf(result), reason);
};
const last = <T extends CarMessage["type"]>(app: unknown[], type: T) =>
  (app as CarMessage[]).filter((message) => message.type === type).at(-1) as Extract<CarMessage, { type: T }> | undefined;

test("a car nobody drives has nothing to diagnose", async (t) => {
  const { host } = await start(t, "vacuum_leak");
  const agent = await host("ada");
  assert.match(textOf(await agent.call("car_open")), /parked, and nobody is driving/);
  failed(await agent.call("car_coach_driver", { text: "Drive." }), /Nobody is driving/);
  failed(await agent.call("car_give_diagnosis", { cause: "vacuum_leak", evidence: "A guess" }), /Nobody is driving/);
  const state = await agent.subscribe("car-telemetry://drive/state");
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  assert.equal(state.texts.length, 1, "A parked car is not news");
});

test("the agent and the driver work on one car while it moves", async (t) => {
  const { host, url } = await start(t, "vacuum_leak");
  const events = new EventsClientExtension();
  const watcher = await openHost(t, url, { account: "cleo", realtime: false, extensions: [events] });
  const heard: Array<{ name: string; data: Record<string, unknown> }> = [];
  for (const name of [WARNING_EVENT, TEST_EVENT]) {
    const subscription = await events.subscribe({ name, delivery: "push" });
    t.after(() => void subscription.cancel());
    void (async () => { for await (const { data } of subscription) heard.push({ name, data: data as Record<string, unknown> }); })().catch(() => {});
  }
  const agent = await host("ada");
  const live = await agent.follow(await agent.call("car_open"));
  const press = pedals(t, live.send);

  // The stream reaches the view 20 times a second, and the agent twice a second with every reading in it.
  await until(() => (live.app as CarMessage[]).filter(({ type }) => type === "car:tick").length > 40, "the readings");
  assert.ok(live.observations.texts.length < 9, `${live.observations.texts.length} states`);
  failed(await agent.call("car_give_diagnosis", { cause: "vacuum_leak", evidence: "A guess" }), /hardly been driven/);

  press(0.5);
  await until(() => /Now: [4-9]\d km\/h/.test(live.observations.latest), "some speed", 12_000);
  const table = live.observations.latest.split("\n").filter((line) => /^\d+\.\d \| /.test(line));
  assert.ok(table.length > 4);
  assert.doesNotMatch(live.observations.latest, /gear|vacuum/i, "OBD-II has no gear, and nobody tells the fault");
  assert.equal(JSON.stringify(live.app).includes("vacuum_leak"), false, "The view does not know it either");

  // An instruction reaches the driver, who says that they can't.
  const told = await agent.call("car_coach_driver", { text: "Stop here.", target: { signal: "speed", min: 0, max: 1, seconds: 1 } });
  assert.deepEqual(Object.keys(told.structuredContent as object), ["instruction", "second"]);
  await until(() => last(live.app, "car:status")?.instruction?.text === "Stop here.", "the instruction");
  live.send({ type: "car:decline" });
  live.send({ type: "car:felt" });
  await sameState(live, /Your instruction 1, .*"Stop here\." .*: the driver can't do it now\.\nThe driver felt the problem at second [\d.]+\./);

  // Then they do it, and the fault shows. A correction that comes too late does not start their hold again.
  const target = { signal: "speed", min: 0, max: 1, seconds: 2 };
  await agent.call("car_coach_driver", { text: "Stop when it is safe.", target });
  press(0, 0.6);
  await until(() => (last(live.app, "car:status")?.instruction?.held ?? 0) > 0, "the hold", 12_000);
  failed(await agent.call("car_coach_driver", { text: "Brake harder.", target }), /doing it now: they have held it for \d\.\d s/);
  await live.observations.until(/Your instruction 2, .*: done\./);
  await live.observations.until(/Now: 0 km\/h, .* fuel trim 2\d% short/);
  await until(() => heard.some(({ data }) => data.outcome === "done"), "the event for the test");
  assert.deepEqual(heard.filter(({ name }) => name === TEST_EVENT).map(({ data }) => [data.instruction, data.outcome]), [[1, "declined"], [2, "done"]]);
  assert.match(String(heard.find(({ data }) => data.outcome === "done")!.data.readings), /\| 0 \| 7\d\d-8\d\d \|/);
  await live.observations.until(/Engine light: ON, stored P0171/);
  await until(() => heard.some(({ data }) => /P0171/.test(String(data.detail))), "the event for the code");
  assert.match(await watcher.read("car-telemetry://drive/state"), /P0171/);

  assert.match(textOf(await agent.call("car_give_diagnosis", { cause: "weak_fuel_pump", evidence: "Lean" })), /It is wrong\. It was vacuum_leak/);
  failed(await agent.call("car_give_diagnosis", { cause: "vacuum_leak", evidence: "Lean at idle" }), /already has a diagnosis/);
  failed(await agent.call("car_coach_driver", { text: "Again." }), /diagnosis is finished/);
  await sameState(live, /Diagnosis given: Weak fuel pump.* That is wrong\. It was: Air leak/);

  live.send({ type: "car:new", fault: "cooling_fan" });
  await sameState(live, /Second \d\.\d of this drive[^]*Engine light: off\.\nThe driver has no instruction from you\.\n\n/);
});

test("the car lets go of the pedals when the driver's view is gone, and bad commands are refused", async (t) => {
  const { host } = await start(t, "slipping_clutch");
  const agent = await host("ada");
  const driver = await host("ben");
  const cockpit = await driver.connect("car-telemetry");
  cockpit.send({ type: "car:pedals", throttle: 7, brake: 0 });
  await until(() => last(cockpit.app, "car:error"), "the refusal");
  cockpit.send({ type: "car:decline" });
  await until(() => /not asking for anything/.test(last(cockpit.app, "car:error")?.message ?? ""), "the second refusal");

  // Pressed once and never again, as if the view had frozen.
  cockpit.send({ type: "car:pedals", throttle: 1, brake: 0 });
  await until(() => (last(cockpit.app, "car:tick")?.cockpit?.throttle ?? 0) > 0.9, "the pedal");
  await until(() => (last(cockpit.app, "car:tick")?.cockpit?.throttle ?? 1) < 0.1, "the release");
  assert.match(textOf(await agent.call("car_get_readings", { seconds: 30 })), /The last 30 seconds:\nsecond \| km\/h/);
});

test("the engine is off, and the car keeps its secret, until the driver starts it", async (t) => {
  const { host } = await start(t, "cooling_fan");
  const agent = await host("ada");
  const live = await agent.follow(await agent.call("car_open"));
  await until(() => /The engine is off/.test(live.observations.latest), "the parked car");
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  assert.match(live.observations.latest, /Now: 0 km\/h, 0 rpm/);
  assert.match(live.observations.latest, /Engine light: off/);
  live.send({ type: "car:pedals", throttle: 0.05, brake: 0 });
  await until(() => /Now: \d+ km\/h, [6-9]\d\d rpm/.test(live.observations.latest), "the idling engine");
  assert.doesNotMatch(live.observations.latest, /The engine is off/);
});

test("the scripted mechanic tells gear changes from a misfire and from a slipping clutch", () => {
  // Each line is half a second.
  const found = (lines: Array<[drop: number, ratio: number, load: number]>) => {
    const mechanic = new ScriptedMechanic();
    mechanic.read(lines.map(([drop, ratio, load], index) => `${(index / 2).toFixed(1)} | 60 | 2000-3000 | ${drop} | ${ratio} | 90 | ${load} | 0 | 90 | 14.1`).join("\n"));
    const action = mechanic.decide();
    return action?.tool === "car_give_diagnosis" ? action.arguments.cause : undefined;
  };
  const light = Array.from({ length: 4 }, () => [0, 47.7, 40] as [number, number, number]);
  const pull = (drop: number, ratio: number) => Array.from({ length: 6 }, () => [drop, ratio, 100] as [number, number, number]);
  const shifts = Array.from({ length: 5 }, () => [[0, 70.7, 100], [900, 55, 100], [300, 47.7, 100], [0, 47.7, 100]] as Array<[number, number, number]>).flat();
  assert.equal(found([...light, ...shifts]), undefined);
  assert.equal(found([...light, ...pull(220, 47)]), "ignition_misfire");
  assert.equal(found([...light, ...pull(0, 56)]), "slipping_clutch");
});

test("the car streams live WebRTC video alongside telemetry and returns JPEG snapshots", async (t) => {
  const { registry, createServer, close } = createCarServer({ fault: "cooling_fan" });
  t.after(close);
  const server = await serveMedia(t, { registry, createMcpServer: createServer });
  const host = await server.host();
  const opened = await host.call("car_open");
  const feed = await host.follow(opened);
  assert.ok(feed.source.profiles.includes("webrtc"));
  assert.deepEqual(feed.source.media, [{ kind: "video", direction: "server-to-host" }]);
  await assertVideo(feed);

  const snap = async () => {
    const { content } = await host.call("car_get_snapshot");
    const image = (content as Array<{ type: string; data?: string }>).find(({ type }) => type === "image");
    return Buffer.from(image!.data!, "base64");
  };
  const parked = await snap();
  assert.equal(parked.readUInt16BE(0), 0xffd8, "snapshot must be a valid JPEG");

  const press = pedals(t, (cmd) => feed.connection.sendApp(cmd));
  press(0.8);
  await until(() => /Now: [2-9]\d km\/h/.test(feed.observations.at(-1) ?? ""), "the car to accelerate", 10_000);
  const moving = await snap();
  assert.equal(moving.readUInt16BE(0), 0xffd8);
  assert.notDeepEqual(moving, parked, "the video snapshot must reflect the moving car");
});
