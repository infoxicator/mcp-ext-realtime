import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { listChannels } from "@mcp-realtime/ext-channels/client";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import { createStudio, SERVER_NAME } from "../server.js";
import { CHANNEL_ID, RESOURCE_URI } from "../src/protocol.js";
import { connectClient, Listener } from "./client.js";

async function start(t: TestContext) {
  const studio = createStudio();
  const server = await startRealtimeMcpServer({
    name: SERVER_NAME, host: "127.0.0.1", port: 0, registry: studio.registry, createMcpServer: studio.createServer,
  });
  const timer = setInterval(() => studio.engine.advance(), 10);
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const client = await connectClient(address.port);
  t.after(async () => {
    clearInterval(timer);
    await client.close();
    await server.close();
  });
  return client;
}

test("advertises the channel and links the app to the open tool", async (t) => {
  const client = await start(t);
  const channel = (await listChannels(client)).find(({ id }) => id === CHANNEL_ID);
  assert.deepEqual([channel?.transports, channel?.direction, channel?.media, channel?.appUri],
    [["websocket"], "bidirectional", ["data"], RESOURCE_URI]);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), ["disco_apply_patch", "disco_get_state", "open_disco_studio"]);
  assert.equal((tools.find(({ name }) => name === "open_disco_studio")?._meta?.ui as { resourceUri: string }).resourceUri, RESOURCE_URI);
});

test("every listener receives the same edits and clock", async (t) => {
  const client = await start(t);
  const [first, second] = [await Listener.open(client), await Listener.open(client)];
  first.send({ type: "synth:transport", playing: true, bpm: 160 });
  await second.next("synth:clock", (message) => message.playing);
  first.send({ type: "synth:patch", bars: ["Am7", "Cmaj7", "Em7", "Bb7"], stems: { bass: { pattern: "walking" } }, actor: "agent", prompt: "walk it" });
  const events = await Promise.all([first, second].map((listener) => listener.next("synth:event", ({ event }) => event === "agent.patch")));
  assert.deepEqual(events[0], events[1]);
  assert.equal(events[0].intent.targetTick % 16, 0);
  const clocks = await Promise.all([first, second].map((listener) =>
    listener.next("synth:clock", ({ tick }) => tick === events[0].intent.targetTick)));
  assert.equal(clocks[0].stepAt, clocks[1].stepAt);
  assert.equal(clocks[0].chord, "Am7");
  assert.deepEqual(first.state, second.state);

  const late = await Listener.open(client);
  assert.deepEqual(late.state, first.state);
  await Promise.all([first, second, late].map(({ session }) => session.close()));
});

test("a stateless patch reaches live listeners and is readable without a channel", async (t) => {
  const client = await start(t);
  const listener = await Listener.open(client);
  const result = await client.callTool({ name: "disco_apply_patch", arguments: {
    stems: { chords: { timbre: "phaser-organ" }, tambourine: { enabled: true } },
    visuals: { theme: "disco-ball" }, prompt: "phaser organ and tambourine",
  } });
  assert.ok(!result.isError);
  assert.equal((result.structuredContent as { status: string }).status, "applied");
  const event = await listener.next("synth:event", ({ event }) => event === "agent.patch");
  assert.equal(event.intent.prompt, "phaser organ and tambourine");
  const state = (await client.callTool({ name: "disco_get_state", arguments: {} })).structuredContent as any;
  assert.equal(state.stems.chords.timbre, "phaser-organ");
  assert.ok(state.stems.tambourine.enabled);
  assert.equal(state.visuals.theme, "disco-ball");
  assert.equal(state.activeChord, "Dm7");
  await listener.session.close();
});

test("invalid commands are reported only to the sender", async (t) => {
  const client = await start(t);
  const [sender, bystander] = [await Listener.open(client), await Listener.open(client)];
  sender.send({ type: "synth:transport", bpm: 900 });
  assert.match((await sender.next("synth:error")).message, /Invalid studio command\. bpm: .*160/);
  assert.ok(!bystander.messages.some(({ type }) => type === "synth:error"));
  const empty = await client.callTool({ name: "disco_apply_patch", arguments: {} });
  assert.ok(empty.isError);
  await Promise.all([sender, bystander].map(({ session }) => session.close()));
});
