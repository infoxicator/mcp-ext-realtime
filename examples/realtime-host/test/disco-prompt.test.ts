import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLE_PROMPT } from "@mcp-realtime/disco-synth-server/protocol";
import { discoPromptToPatch } from "../src/disco-prompt";

function intent(prompt: string) {
  const patch = discoPromptToPatch(prompt);
  if (!patch) return undefined;
  const { actor, prompt: _, ...rest } = patch;
  assert.equal(actor, "agent");
  return JSON.parse(JSON.stringify(rest));
}

test("one prompt changes timbre, stems and chords together", () => {
  const organ = {
    stems: { tambourine: { enabled: true }, chords: { enabled: true, timbre: "phaser-organ" } }, quantize: "next-bar",
  };
  assert.deepEqual(intent("Switch to phaser organ, add tambourine, D minor 7 to F major 7 to G"),
    { ...organ, bars: ["Dm7", "Fmaj7", "G", "Dm7"] });
  assert.deepEqual(intent(SAMPLE_PROMPT), { ...organ, bars: ["Dm7", "Dm7", "Fmaj7", "G7"] });
});

test("understands the prompts from the disco demo", () => {
  assert.deepEqual(intent("Give me a disco feel at 120 BPM"), { transport: { bpm: 120, style: "disco" } });
  assert.deepEqual(intent("D minor 7 for two bars, then F major 7, then G"),
    { bars: ["Dm7", "Dm7", "Fmaj7", "G"], quantize: "next-bar" });
  assert.deepEqual(intent("Swap the synth for a phaser organ"),
    { stems: { chords: { enabled: true, timbre: "phaser-organ" } } });
  assert.deepEqual(intent("Layer a funky octave bassline and tambourine"),
    { stems: { tambourine: { enabled: true }, bass: { enabled: true, pattern: "octave-disco" } } });
  assert.deepEqual(intent("Add a disco vocal hook"), { stems: { lead: { enabled: true, timbre: "vocoder-hook" } } });
  assert.deepEqual(intent("Add a synth lead"), { stems: { lead: { enabled: true } } });
});

test("handles transport, muting and scenes", () => {
  assert.deepEqual(intent("Pause the music"), { transport: { playing: false } });
  assert.deepEqual(intent("Play"), { transport: { playing: true } });
  assert.deepEqual(intent("Play at 124 BPM"), { transport: { playing: true, bpm: 124 } });
  assert.deepEqual(intent("mute the bass"), { stems: { bass: { enabled: false } } });
  assert.deepEqual(intent("show the disco ball"), { visuals: { theme: "disco-ball" } });
  assert.deepEqual(intent("B flat 7 to E flat major 7"), { bars: ["Bb7", "Ebmaj7", "Bb7", "Ebmaj7"], quantize: "next-bar" });
});

test("leaves unrelated chat alone", () => {
  for (const prompt of ["What is playing?", "Give me a break", "That was a great groove"]) assert.equal(intent(prompt), undefined, prompt);
});
