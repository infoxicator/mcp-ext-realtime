import assert from "node:assert/strict";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { digitsIn, dryRun, scoredRun } from "../src/live-model.js";
import { spread } from "../src/lib/util.js";
import { decode, readNumber } from "../src/lib/video.js";
import { pack, Recogniser, unpack, utterance } from "../src/tasks/listening.js";

test("percentiles use the nearest rank", () => {
  assert.deepEqual(spread([4, 1, 3, 2]), { n: 4, min: 1, p50: 2, p95: 4, max: 4 });
  assert.equal(spread([]), null);
});

test("the recogniser hears every word, however the packets were uploaded", () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { packets, words } = utterance(seed);
    for (const size of [1, 7, packets.length]) {
      const recogniser = new Recogniser();
      for (let start = 0; start < packets.length; start += size) {
        for (const packet of unpack(pack(packets.slice(start, start + size)))) recogniser.push(packet);
      }
      assert.deepEqual(recogniser.words, words.map(({ word }) => word));
      recogniser.close();
    }
  }
});

test("spoken digits are read from a transcript", () => {
  assert.equal(digitsIn("Four, seven, oh, two."), "4702");
  assert.equal(digitsIn("4 7 0 2"), "4702");
  assert.equal(digitsIn("No sign."), "");
});

test("a live feed reaches the image a model would get", async () => {
  assert.equal((await dryRun(["2468", "3579"])).passed, true);
});

// This stands in for the Live API to test the plumbing. It says nothing about a real model.
test("the scored run passes a stand-in that reads the video, and fails one that does not", async () => {
  const pair: [string, string] = ["2468", "3579"];
  const standIn = async (sees: boolean) => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    server.on("connection", (socket) => {
      let image: Buffer | undefined;
      socket.on("message", async (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.setup) socket.send(JSON.stringify({ setupComplete: {} }));
        if (message.realtimeInput?.video) image = Buffer.from(message.realtimeInput.video.data, "base64");
        if (!message.realtimeInput?.text) return;
        let text = "No sign.";
        if (image && sees) text = readNumber((await decode("jpeg", [image]))[0]!) < 140 ? pair[0] : pair[1];
        socket.send(JSON.stringify({ serverContent: { outputTranscription: { text }, turnComplete: true } }));
      });
    });
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as { port: number };
    try {
      return await scoredRun({ apiKey: "test", model: "stand-in", endpoint: `ws://127.0.0.1:${port}`, pair });
    } finally {
      server.close();
    }
  };
  const [sighted, blind] = await Promise.all([standIn(true), standIn(false)]);
  assert.equal(sighted.passed, true, JSON.stringify(sighted));
  assert.equal(blind.passed, false);
  assert.equal(blind.checks.controlSawNothing, true);
});

test("a slow link lowers the video rate, and one late frame does not", async () => {
  const { Ladder } = await import("../src/netlab/adapt.js");
  const ladder = new Ladder(6, 3);
  for (let k = 0; k < 10; k += 1) ladder.seen(k === 5 ? 900 : 40, k * 100);
  assert.equal(ladder.level, 3);
  for (let k = 10; k < 30; k += 1) ladder.seen(400, k * 100);
  assert.ok(ladder.level < 3);
});
