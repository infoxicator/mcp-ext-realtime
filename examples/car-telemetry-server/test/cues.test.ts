import assert from "node:assert/strict";
import { test } from "node:test";
import { Cues, type Cue } from "../src/cues.js";
import type { Sample } from "../src/protocol.js";

test("the driver hears at once when they reach, hold, lose and finish a target", () => {
  const heard: Cue[] = [];
  const cues = new Cues((cue) => heard.push(cue));
  const target = { signal: "load", min: 80, max: 101, seconds: 1 } as const;
  const load = (value: number | null) => cues.tick({ t: 0, load: value } as Sample);
  const instruction = (id: number, held: number, status = "active") => cues.status({ id, held, status, target });
  const expect = (...cue: Cue[]) => assert.deepEqual(heard.splice(0), cue);

  load(90);
  expect();
  instruction(1, 0);
  load(55);
  expect();
  load(85);
  load(90);
  expect("in");
  instruction(1, 0.25);
  instruction(1, 0.5);
  expect("tick");
  load(60);
  instruction(1, 0);
  expect("out");
  load(null);
  expect();
  load(100);
  instruction(1, 0.5);
  instruction(1, 1, "done");
  instruction(1, 1, "done");
  load(20);
  expect("in", "tick", "done");

  // A correction starts over, and one that was declined says nothing.
  instruction(2, 0);
  load(90);
  expect("in");
  instruction(2, 0.25, "declined");
  load(10);
  cues.status(null);
  load(90);
  expect();
});
