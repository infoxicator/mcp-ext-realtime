import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sameState, serve, textOf } from "@mcp-realtime/demo-state/testing";
import { createStudio } from "../server.js";
import { RESOURCE_URI } from "../src/protocol.js";
import { Listener } from "./client.js";

async function start(t: TestContext) {
  const { registry, createServer, engine } = createStudio();
  const timer = setInterval(() => engine.advance(), 10);
  t.after(() => clearInterval(timer));
  return serve(t, { registry, createMcpServer: createServer });
}

test("the open tool links the App, the state and the source, and only tools let a model act", async (t) => {
  const { host } = await start(t);
  const ada = await host("ada");
  const { tools } = await ada.client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), ["disco_apply_patch", "disco_get_state", "open_disco_studio"]);
  assert.equal((tools.find(({ name }) => name === "open_disco_studio")?._meta?.ui as { resourceUri: string }).resourceUri, RESOURCE_URI);

  const opened = await ada.call("open_disco_studio");
  const live = await ada.follow(opened);
  assert.ok(textOf(opened).startsWith(await sameState(live, /revision 0: paused at 120 BPM.*\nChords, one per bar: Dm7 \| Dm7 \| Fmaj7 \| G7[^]*Recent changes: none/)));
  const listener = await Listener.open(ada.client);
  listener.session.sendApp({ type: "synth:patch", stems: { bass: { enabled: false } } });
  assert.match((await listener.next("synth:error")).message, /Unknown command/);
  assert.match(live.resource.latest, /revision 0/);
});

test("a change is queued, then heard, and the state says so the same both ways", async (t) => {
  const { host } = await start(t);
  const [ada, ben] = [await host("ada"), await host("ben")];
  const live = await ada.follow(await ada.call("open_disco_studio"));
  const [first, second] = [await Listener.open(ben.client), await Listener.open(ada.client)];
  first.send({ type: "synth:transport", playing: true, bpm: 80 });
  await second.next("synth:clock", (message) => message.playing);
  await sameState(live, /revision 1: playing at 80 BPM[^]*ben changed play · 80 BPM \(live view\)/);

  const result = await ada.call("disco_apply_patch", {
    revision: 1, bars: ["Am7", "Cmaj7", "Em7", "Bb7"], stems: { bass: { pattern: "walking" } }, prompt: "walk it",
  });
  assert.match(textOf(result), /^Queued, not heard yet\. From bar \d+, beat 1: Am7 \/ Cmaj7 \/ Em7 \/ Bb7 · bass walking\. The groove is at revision 2/);
  await sameState(live, /Dm7 \| Dm7[^]*Queued, not heard yet:\n- Am7 .*from bar \d+, beat 1 \(ada, tool\)/);
  await sameState(live, /Am7 \| Cmaj7[^]*Nothing is queued[^]*ada changed Am7 .*asked for "walk it" \(tool\)/);

  const events = await Promise.all([first, second].map((listener) => listener.next("synth:event", ({ event, actor }) => event === "patch" && actor.via === "tool")));
  assert.deepEqual(events[0], events[1]);
  assert.equal(events[0].intent.targetTick % 16, 0);
  const clocks = await Promise.all([first, second].map((listener) => listener.next("synth:clock", ({ tick }) => tick === events[0].intent.targetTick)));
  assert.equal(clocks[0].stepAt, clocks[1].stepAt);
  assert.equal(clocks[0].chord, "Am7");
  assert.deepEqual(first.state, second.state);
  assert.deepEqual((await Listener.open(ada.client)).state, first.state);
});

test("invalid and outdated changes say why and change nothing", async (t) => {
  const { host } = await start(t);
  const [ada, ben] = [await host("ada"), await host("ben")];
  const [sender, bystander] = [await Listener.open(ben.client), await Listener.open(ada.client)];
  sender.send({ type: "synth:transport", bpm: 900 });
  assert.match((await sender.next("synth:error")).message, /Invalid studio command\. bpm: .*160/);
  assert.ok(!bystander.messages.some(({ type }) => type === "synth:error"));

  sender.send({ type: "synth:set_stem", stem: "bass", enabled: false });
  await bystander.next("synth:event");
  for (const [args, reason] of [
    [{ revision: 0, stems: { bass: { enabled: true } } }, /nothing changed.*revision 1 ben changed stems\.bass\.enabled/],
    [{ revision: 1, stems: { bass: { enabled: false } } }, /already like that/],
    [{ revision: 1 }, /at least one/],
  ] as const) {
    const result = await ada.call("disco_apply_patch", args);
    assert.ok(result.isError);
    assert.match(textOf(result), reason);
  }
  assert.equal(((await ada.call("disco_get_state")).structuredContent as { revision: number }).revision, 1);
});

test("the whole flow works with no realtime connection", async (t) => {
  const { plainHost } = await start(t);
  const [ada, ben] = [await plainHost("ada"), await plainHost("ben")];
  const state = await ada.subscribeLinked(await ada.call("open_disco_studio"));
  const applied = await ben.call("disco_apply_patch", {
    revision: 0, stems: { chords: { timbre: "phaser-organ" } }, visuals: { theme: "disco-ball" }, prompt: "phaser organ",
  });
  assert.match(textOf(applied), /^Applied: chords phaser-organ · disco-ball/);
  await state.until(/chords: on, level 64%, phaser-organ[^]*Visuals: disco-ball[^]*ben changed/);
  assert.ok(!(await ada.call("disco_apply_patch", { revision: 0, transport: { playing: true } })).isError);
  await state.until(/playing at 120 BPM/);
  assert.match(textOf(await ben.call("disco_get_state")), /^Now at bar \d+, beat \d, chord Dm7/);
});
