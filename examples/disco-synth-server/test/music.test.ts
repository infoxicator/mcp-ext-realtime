import assert from "node:assert/strict";
import { test } from "node:test";
import { midiToHz, noteToMidi, parseChord, position, stepDurationMs } from "../src/music.js";
import { applyPatchInput, clientMessage } from "../src/protocol.js";

test("parses chord symbols into roots and intervals", () => {
  const cases: Array<[string, string, number, number[]]> = [
    ["Dm7", "Dm7", 2, [0, 3, 7, 10]],
    ["Fmaj7", "Fmaj7", 5, [0, 4, 7, 11]],
    ["G7", "G7", 7, [0, 4, 7, 10]],
    ["Bb7", "Bb7", 10, [0, 4, 7, 10]],
    ["F#m7b5", "F#m7b5", 6, [0, 3, 6, 10]],
    ["Cb", "Cb", 11, [0, 4, 7]],
    ["B#", "B#", 0, [0, 4, 7]],
    [" e♭M7 ", "Ebmaj7", 3, [0, 4, 7, 11]],
    ["CΔ7", "Cmaj7", 0, [0, 4, 7, 11]],
    ["Asus4", "Asus4", 9, [0, 5, 7]],
  ];
  for (const [input, symbol, root, intervals] of cases) {
    const chord = parseChord(input);
    assert.deepEqual([chord?.symbol, chord?.root, chord?.intervals], [symbol, root, intervals], input);
  }
});

test("rejects malformed chords at the parser and the wire schema", () => {
  for (const input of ["", "H7", "Dm7/", "Dfoo", "D##"]) assert.equal(parseChord(input), null, input);
  assert.ok(!clientMessage.safeParse({ type: "synth:set_chords", bars: ["Dm7", "H7", "F", "G"] }).success);
  assert.ok(!clientMessage.safeParse({ type: "synth:set_chords", bars: ["Dm7"] }).success);
  assert.ok(!applyPatchInput.safeParse({ transport: { bpm: 200 } }).success);
  assert.ok(!clientMessage.safeParse({ type: "synth:set_stem", stem: "bass", timbre: "phaser-organ" }).success);
});

test("converts notes and musical positions", () => {
  assert.equal(noteToMidi("A4"), 69);
  assert.equal(noteToMidi("C#5"), 73);
  assert.equal(noteToMidi("rest"), null);
  assert.equal(midiToHz(69), 440);
  assert.deepEqual(position(0), { bar: 1, beat: 1, step: 0 });
  assert.deepEqual(position(21), { bar: 2, beat: 2, step: 5 });
});

test("swing moves offbeats without changing the beat length", () => {
  assert.equal(stepDurationMs(0, 120, 0), 125);
  assert.ok(stepDurationMs(0, 120, 0.3) > stepDurationMs(1, 120, 0.3));
  assert.equal(stepDurationMs(0, 120, 0.3) + stepDurationMs(1, 120, 0.3), 250);
});
