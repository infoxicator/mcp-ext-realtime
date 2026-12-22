import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { connectSource, createRealtimeClientExtension } from "@mcp-realtime/ext-realtime/client";
import { arrivalDifference, StateComparison } from "@mcp-realtime/state-compare";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import WebSocket from "ws";
import { startUnseenServer, tank } from "./unseen-server";

async function compare(t: TestContext, roundTrip: number) {
  const server = await startUnseenServer();
  const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
  const connection = await connectSource(client, tank, { WebSocket: WebSocket as never });
  const raw: number[] = [];
  connection.onObservation(() => raw.push(performance.now()));
  const comparison = await StateComparison.start({ url: server.url, source: tank, connection, delay: roundTrip });
  t.after(async () => {
    await comparison.close();
    await connection.close();
    await client.close();
    await server.close();
  });
  const settle = async (percent: number) => {
    const text = JSON.stringify(`Brine is ${percent}%`).slice(1, -1);
    const deadline = Date.now() + 5_000;
    while (!(comparison.ledger.read().sameState && JSON.stringify(comparison.ledger.read().sides.resource.content).includes(text))) {
      if (Date.now() > deadline) assert.fail(`The sides did not reach ${percent}%: ${JSON.stringify(comparison.ledger.read())}`);
      await delay(5);
    }
  };
  // Past the server's limit of two states a second, so that each change is sent on its own.
  const change = async (percent: number) => {
    await delay(550);
    raw.length = 0;
    const changedAt = performance.now();
    server.setBrine(percent);
    await settle(percent);
    return { changedAt, rawAt: raw[0] };
  };
  return { server, comparison, change, settle };
}

test("both sides end with the same content, and the totals fit the changes", async (t) => {
  const { server, comparison, change, settle } = await compare(t, 0);
  const { ledger } = comparison;
  assert.deepEqual(ledger.read().sides.resource.totals, { updates: 0, requests: 0, bytes: 0, replaced: 0 }, "Setup is not counted.");
  await change(41);
  ledger.used();
  await change(42);
  await change(43);

  const { sides, rows } = ledger.read();
  assert.deepEqual(sides.resource.content, sides.observations.content);
  assert.equal(rows.length, 4);
  assert.ok(rows.slice(1).every((row) => arrivalDifference(row) !== undefined));
  const { bytes: resourceBytes, ...resource } = sides.resource.totals;
  const { bytes: observationBytes, ...observations } = sides.observations.totals;
  assert.deepEqual(resource, { updates: 3, requests: 3, replaced: 1 });
  assert.deepEqual(observations, { updates: 3, requests: 0, replaced: 1 });
  const observation = { kind: "observation", seq: 2, content: sides.observations.content };
  assert.equal(observationBytes, 3 * JSON.stringify(observation).length);
  assert.ok(resourceBytes > observationBytes);

  // Faster than the server sends. States are skipped, but both sides still end on the last one.
  for (let percent = 50; percent <= 70; percent++) {
    server.setBrine(percent);
    await delay(20);
  }
  await settle(70);
});

test("the simulated delay holds back every message on both sides", async (t) => {
  const { comparison, change } = await compare(t, 200);
  const { changedAt } = await change(80);
  const row = comparison.ledger.read().rows.at(-1)!;
  // Against the same clock: one message for the observation, and three for the resource.
  const started = performance.now() - changedAt;
  assert.ok(started >= 300, `Both sides had it after ${started} ms`);
  const difference = arrivalDifference(row)!;
  assert.ok(difference >= 180 && difference < 300, `The resource needs one more round trip, but took ${difference} ms`);

  comparison.delay = 0;
  comparison.ledger.reset();
  const fast = await change(81);
  assert.ok(performance.now() - fast.changedAt < 100);
});

test("an observation is held back too", async (t) => {
  const { comparison, change } = await compare(t, 200);
  let arrived = 0;
  comparison.ledger.onChange(() => {
    const { content } = comparison.ledger.read().sides.observations;
    if (!arrived && JSON.stringify(content).includes("90%")) arrived = performance.now();
  });
  const { rawAt } = await change(90);
  assert.ok(arrived - rawAt >= 98 && arrived - rawAt < 180, `Held for ${arrived - rawAt} ms`);
});
