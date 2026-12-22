import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RESOURCE_URI } from "../src/protocol.js";
import { connectClient, Listener } from "./client.js";

const PORT = 13109;

test("a headless client jams with the real server process", { timeout: 30_000 }, async (t) => {
  const child = spawn(process.execPath, ["--import", "tsx", "main.ts"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "ignore", "inherit"],
  });
  t.after(async () => {
    if (child.exitCode !== null) return;
    child.kill();
    await once(child, "exit");
  });
  const deadline = Date.now() + 10_000;
  for (;;) {
    // Without this check another process on the port could answer for a server that failed to bind.
    assert.equal(child.exitCode, null, "The server exited before it was ready.");
    const ready = await fetch(`http://127.0.0.1:${PORT}/mcp`).then(() => true, () => false);
    if (ready) break;
    assert.ok(Date.now() < deadline, "The server did not start.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const client = await connectClient(PORT);
  t.after(() => client.close());
  const resource = await client.readResource({ uri: RESOURCE_URI });
  assert.match((resource.contents[0] as { text: string }).text, /Disco Studio/);

  const listener = await Listener.open(client);
  listener.send({ type: "synth:transport", playing: true, bpm: 120, swing: 0 });
  await listener.next("synth:clock", ({ playing }) => playing);
  const from = listener.messages.length;
  const state = (await client.callTool({ name: "disco_get_state", arguments: {} })).structuredContent as { revision: number };
  const changed = await client.callTool({ name: "disco_apply_patch", arguments: {
    revision: state.revision, prompt: "Phaser organ, tambourine, A minor 7",
    bars: ["Am7", "Am7", "Cmaj7", "Em7"], stems: { chords: { timbre: "phaser-organ" }, tambourine: { enabled: true } },
  } });
  assert.ok(!changed.isError);
  const queued = await listener.next("synth:state", ({ pending }) => pending.length === 1, from);
  const { targetTick } = queued.pending[0];
  const landed = await listener.next("synth:clock", ({ tick }) => tick === targetTick, from);
  assert.deepEqual([landed.step, landed.beat, landed.chord], [0, 1, "Am7"]);

  // Beat pulses hold tempo in wall-clock time across the edit.
  const later = await listener.next("synth:clock", ({ tick }) => tick === targetTick + 8, from);
  assert.ok(Math.abs(later.stepAt - landed.stepAt - 1_000) < 0.01);
  assert.ok(later.timestamp - later.stepAt < 100, "The beat pulse was sent late.");
  await listener.session.close();
});
