import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "@mcp-realtime/demo-state";
import { DiscoEngine } from "../src/engine.js";
import { serverMessage, type SynthMessage } from "../src/protocol.js";

const ben: Actor = { caller: "ben", via: "live view" };
const STEP = 125; // One sixteenth note at 120 BPM without swing.

function studio(playing = true) {
  let time = 1_000;
  const engine = new DiscoEngine(() => {}, () => time);
  const messages: SynthMessage[] = [];
  engine.connect("listener", (message) => messages.push(serverMessage.parse(message)));
  engine.submit({ transport: { playing, swing: 0 } }, ben);
  messages.length = 0;
  return {
    engine, messages,
    /** Advance in 10 ms slices, as the server's timer does. */
    run(ms: number) {
      const end = time + ms;
      while (time < end) {
        time = Math.min(end, time + 10);
        engine.advance();
      }
    },
  };
}

test("next-beat edits wait for the beat and leave the clock alone", () => {
  const { engine, run } = studio();
  run(STEP);
  const { status, change } = engine.submit({ stems: { chords: { timbre: "phaser-organ" } } }, ben);
  assert.deepEqual([status, change.quantize, change.targetTick], ["queued", "next-beat", 4]);
  run(STEP * 3 - 10);
  assert.equal(engine.getState().stems.chords.timbre, "disco-synth");
  run(10);
  const state = engine.getState();
  assert.equal(state.stems.chords.timbre, "phaser-organ");
  assert.deepEqual([state.bar, state.beat, state.step, state.clock.stepAt], [1, 2, 4, 1_000 + STEP * 4]);
  assert.deepEqual(state.pending, []);
});

test("chords default to next-bar and the new progression starts on its first chord", () => {
  const { engine, run } = studio();
  run(STEP * 5);
  const { change } = engine.submit({ bars: ["Am7", "Cmaj7", "Em7", "Bb7"] }, ben);
  assert.deepEqual([change.quantize, change.targetTick], ["next-bar", 16]);
  run(STEP * 10);
  assert.equal(engine.getState().activeChord, "Dm7");
  run(STEP);
  assert.deepEqual([engine.getState().bar, engine.getState().activeChord], [2, "Am7"]);
  run(STEP * 16);
  assert.equal(engine.getState().activeChord, "Cmaj7");
  run(STEP * 48);
  assert.equal(engine.getState().activeChord, "Am7");
});

test("an edit made exactly on a boundary waits for the following one", () => {
  const { engine, run } = studio();
  run(STEP * 16);
  assert.equal(engine.submit({ fx: { reverbMix: 0.5 } }, ben).change.targetTick, 20);
  assert.equal(engine.submit({ preset: "cosmic-italo" }, ben).change.targetTick, 32);
});

test("rapid-fire edits land together, in order, in one state update", () => {
  const { engine, messages, run } = studio();
  engine.submit({ stems: { tambourine: { enabled: true } }, prompt: "add tambourine" }, { caller: "ada", via: "tool" });
  engine.submit({ stems: { chords: { timbre: "string-machine" } } }, ben);
  engine.submit({ stems: { chords: { timbre: "phaser-organ" } } }, ben);
  assert.equal(engine.getState().pending.length, 3);
  messages.length = 0;
  run(STEP * 4);
  const updates = messages.filter((message) => message.type === "synth:state");
  assert.equal(updates.length, 1);
  assert.deepEqual(Object.keys(updates[0].patch), ["stems"]);
  const { stems } = engine.getState();
  assert.ok(stems.tambourine.enabled);
  assert.equal(stems.chords.timbre, "phaser-organ");
  assert.deepEqual(messages.filter((message) => message.type === "synth:event").map(({ actor }) => actor.name), ["ada", "ben", "ben"]);
});

test("tempo changes keep the bar position and retime later steps", () => {
  const { engine, run } = studio();
  run(STEP * 2);
  engine.submit({ transport: { bpm: 150 } }, ben);
  run(STEP * 2);
  assert.deepEqual([engine.getState().clock.tick, engine.getState().transport.bpm], [4, 150]);
  run(100);
  assert.equal(engine.getState().clock.tick, 5);
});

test("pause and resume keep the phase within a step", () => {
  const { engine, run } = studio();
  run(STEP * 5 + 60);
  engine.submit({ transport: { playing: false } }, ben);
  run(5_000);
  assert.equal(engine.getState().clock.tick, 5);
  engine.submit({ transport: { playing: true } }, ben);
  run(STEP - 60 - 10);
  assert.equal(engine.getState().clock.tick, 5);
  run(10);
  assert.equal(engine.getState().clock.tick, 6);
});

test("pausing lands queued edits so they cannot overwrite newer ones on resume", () => {
  const { engine, run } = studio();
  engine.submit({ bars: ["Am7", "Am7", "Am7", "Am7"], transport: { playing: true } }, ben);
  engine.submit({ transport: { playing: false } }, ben);
  assert.deepEqual([engine.getState().transport.playing, engine.getState().pending.length], [false, 0]);
  assert.equal(engine.getState().bars[0], "Am7");
  assert.equal(engine.submit({ bars: ["Cm7", "Cm7", "Cm7", "Cm7"] }, ben).status, "applied");
  engine.submit({ transport: { playing: true } }, ben);
  run(STEP * 20);
  assert.equal(engine.getState().bars[0], "Cm7");
});

test("a preset combines with overrides and does not stop playback", () => {
  const { engine } = studio();
  engine.submit({ preset: "phaser-funk", bars: ["Em7", "Em7", "Am7", "B7"], transport: { bpm: 118 }, quantize: "immediate" }, ben);
  const state = engine.getState();
  assert.deepEqual([state.transport.playing, state.transport.bpm, state.transport.style], [true, 118, "funk"]);
  assert.deepEqual(state.bars, ["Em7", "Em7", "Am7", "B7"]);
  assert.equal(state.stems.chords.timbre, "phaser-organ");
});

test("rejects empty patches and bounds the queue", () => {
  const { engine } = studio();
  assert.throws(() => engine.submit({ stems: { bass: {} } }, ben), /at least one/);
  for (let i = 0; i < 64; i++) engine.submit({ transport: { bpm: 100 + i / 10 } }, ben);
  assert.throws(() => engine.submit({ transport: { bpm: 120 } }, ben), /queue is full/);
});

test("an outdated change is refused only if someone else changed the same setting", () => {
  const { engine, run } = studio();
  const ada: Actor = { caller: "ada", via: "tool" };
  const { revision } = engine.getState();
  engine.submit({ stems: { bass: { level: 0.2 } } }, ben);
  assert.throws(() => engine.submit({ revision, stems: { bass: { level: 0.9 } } }, ada), /revision 2 ben changed stems\.bass\.level \(live view\)/);
  assert.throws(() => engine.submit({ revision, preset: "phaser-funk" }, ada), /ben changed/);
  engine.submit({ revision, transport: { bpm: 100 } }, ada);
  run(STEP * 4);
  engine.submit({ revision, transport: { bpm: 110 } }, ada);
  run(STEP * 5);
  assert.deepEqual([engine.getState().transport.bpm, engine.getState().stems.bass.level], [110, 0.2]);
  engine.submit({ preset: "cosmic-italo" }, ben);
  assert.throws(() => engine.submit({ revision: revision + 5, visuals: { intensity: 0.1 } }, ada), /ben changed the whole groove/);
  assert.throws(() => engine.submit({ revision: 999, visuals: { intensity: 0.1 } }, ada), /not 999/);
});
