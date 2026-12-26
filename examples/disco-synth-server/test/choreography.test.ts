import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultArrangement, applyArrangement } from "../src/arrangement.js";
import { cues } from "../src/choreography.js";

test("the lights use the selected groove and the mixer's solo rules", () => {
  const performance = { arrangement: defaultArrangement, playing: true, tick: 7, energy: .8 };
  const disco = cues(performance, false);
  performance.arrangement = applyArrangement(defaultArrangement, { preset: "phaser-funk" }, 1);
  const funk = cues(performance, false);
  assert.ok(funk.kick > disco.kick && funk.sparkle > 0);
  performance.arrangement = applyArrangement(performance.arrangement, { stems: { bass: { solo: true } } }, 1);
  const solo = cues(performance, false);
  assert.ok(solo.bass > 0);
  assert.equal(solo.kick + solo.clap + solo.wash + solo.sparkle, 0);
});

test("reduced motion holds the stage steady through chord and energy changes", () => {
  const state = { arrangement: defaultArrangement, playing: true, tick: 0, energy: .1 };
  const later = { ...state, tick: 36.2, energy: .85 };
  assert.notEqual(cues(state, false).root, cues(later, false).root);
  assert.deepEqual(cues(state, true), cues(later, true));
});
