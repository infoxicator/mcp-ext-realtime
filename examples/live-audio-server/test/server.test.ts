import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { serve, textOf, until } from "@mcp-realtime/testing";
import { MediaStreamTrack } from "werift";
import { createAudioServer } from "../server.js";
import { downsample, FRAME, OpusReceiver, OpusSender, RATE } from "../src/audio.js";
import { SPEECH_RATE, SpeechDetector } from "../src/speech.js";
import { commandTranscriber, type Transcribe } from "../src/transcriber.js";

async function start(t: TestContext, transcribe?: Transcribe, accounts = false) {
  const audio = createAudioServer({ transcribe });
  t.after(() => audio.close());
  return serve(t, { registry: audio.registry, createMcpServer: audio.createServer, accounts });
}

type Sound = (seconds: number) => number;
const silence: Sound = () => 0;
const noise: Sound = () => 0.2 * (Math.random() * 2 - 1);
/** Like a voice: a buzz with a moving pitch, in syllables. */
const voice: Sound = (at) => {
  const phase = 130 * at + 3 * Math.sin(2 * Math.PI * 1.5 * at);
  const buzz = [1, 2, 3, 4, 5, 6].reduce((sum, n) => sum + Math.sin(2 * Math.PI * n * phase) / n, 0);
  return 0.15 * buzz * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * at));
};
const frame = (sound: Sound, index: number) => Int16Array.from({ length: FRAME }, (_, i) => 32767 * sound((index * FRAME + i) / RATE));

/** A microphone that plays whatever `sound` is, in real time. */
function microphone(t: TestContext) {
  const track = new MediaStreamTrack({ kind: "audio" });
  const opus = new OpusSender();
  const mic = { track, sound: silence, muted: false };
  let index = 0;
  const start = performance.now();
  const timer = setInterval(() => {
    for (; index * 20 < performance.now() - start; index++) if (!mic.muted) track.writeRtp(opus.packet(frame(mic.sound, index)));
  }, 10);
  t.after(() => { clearInterval(timer); opus.close(); });
  return mic;
}

/** How strongly the sound contains the bearing's 900 Hz knock, against the whole. */
function knock(samples: Int16Array) {
  let cos = 0, sin = 0, energy = 0;
  samples.forEach((sample, i) => {
    cos += sample * Math.cos(2 * Math.PI * 900 * i / RATE);
    sin += sample * Math.sin(2 * Math.PI * 900 * i / RATE);
    energy += sample * sample;
  });
  return Math.hypot(cos, sin) / Math.sqrt(energy * samples.length || 1);
}

test("a model hears the motor and a change it made, and learns the new speed", async (t) => {
  const host = await (await start(t)).host();
  const opened = await host.call("listen_to_motor");
  assert.match(textOf(opened), /set to 1200 rpm.*record_motor_clip/);
  const feed = await host.follow(opened);
  assert.deepEqual(feed.source.media, [{ kind: "audio", direction: "server-to-host" }]);
  await feed.observation(/set to 1200 rpm/);
  await until(() => feed.packets.audio.length > 60, "audio");

  const refused = await host.call("set_motor_speed", { rpm: 9_000 });
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /accepts 0 to 3000 rpm, so its speed did not change.*set to 1200 rpm/);
  const from = feed.packets.audio.length;
  const changed = await host.call("set_motor_speed", { rpm: 2_800 });
  assert.match(textOf(changed), /The speed was changed\. .*2800 rpm/);
  // It says the speed, but the knock is only in the sound.
  assert.doesNotMatch(await feed.bothSay(/set to 2800 rpm\. It was changed from 1200/), /knock/i);
  await until(() => feed.packets.audio.length > from + 130, "the faster motor");

  const opus = new OpusReceiver();
  const loudness = feed.packets.audio.map((packet) => {
    const samples = opus.samples(packet);
    return samples ? knock(samples) : 0;
  });
  opus.close();
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const before = mean(loudness.slice(10, 50)), after = mean(loudness.slice(-40));
  assert.ok(after > before * 3, `knock ${before} -> ${after}`);
});

test("without live audio, the motor can be recorded and read", async (t) => {
  const host = await (await start(t)).host();
  await host.call("set_motor_speed", { rpm: 0 });
  assert.match(textOf(await host.call("get_motor_state")), /is stopped/);
  const { content } = await host.call("record_motor_clip") as { content: Array<{ type: string; data?: string; mimeType?: string }> };
  const clip = content.find(({ type }) => type === "audio")!;
  assert.equal(clip.mimeType, "audio/wav");
  const bytes = Buffer.from(clip.data!, "base64");
  assert.equal(bytes.toString("latin1", 0, 4), "RIFF");
  assert.equal(bytes.length, 44 + 2 * 2 * 16_000);
  assert.match(textOf(await host.call("get_listening_state")), /No microphone is connected/);
});

test("results arrive while the user is still speaking, and noise is not speech", async (t) => {
  const server = await start(t, undefined, true);
  const host = await server.host("ada");
  const mic = microphone(t);
  const feed = await host.follow(await host.call("start_listening"), [mic.track]);
  await feed.observation(/not speaking\. They have not spoken yet/);
  mic.sound = noise;
  await delay(1_500);
  assert.equal(feed.observations.some((text) => /is speaking/.test(text)), false);

  mic.sound = voice;
  await feed.observation(/is speaking now/);
  await feed.bothSay(/is speaking .*for 2 seconds so far/);
  // The user has not stopped yet, and a host without observations can read the same.
  assert.match(textOf(await host.call("get_listening_state")), /is speaking at a normal level.*does not recognise words/s);
  assert.match(textOf(await (await server.host("bob")).call("get_listening_state")), /No microphone is connected/);
  mic.sound = silence;
  await feed.bothSay(/not speaking\. They have spoken once, most recently at a normal level for \d seconds/);
  mic.muted = true;
  await feed.observation(/no audio is arriving/);
  await feed.connection.close();
  await until(async () => /No microphone/.test(textOf(await host.call("get_listening_state"))), "the microphone to be released");
  await until(() => /No microphone/.test(feed.resource.at(-1)!), "the resource to say so");
});

test("a new microphone replaces the caller's previous one", async (t) => {
  const host = await (await start(t)).host();
  const first = await host.follow(await host.call("start_listening"), [microphone(t).track]);
  const second = await host.follow(await host.call("start_listening"), [microphone(t).track]);
  await until(() => first.connection.ended === "source_ended", "the first to end");
  assert.equal(second.connection.state, "open");
  assert.match(textOf(await host.call("get_listening_state")), /microphone is connected|not speaking/);
});

test("an optional program turns speech into words while the user speaks", async (t) => {
  // Stands in for a speech model: it prints how long the recording is.
  const script = "const s = require('fs').statSync(process.argv[1]).size; console.log('words after', (s - 44) / 32000 >= 1.5 ? 'plenty' : 'little')";
  const host = await (await start(t, commandTranscriber([process.execPath, "-e", script]))).host();
  const mic = microphone(t);
  const feed = await host.follow(await host.call("start_listening"), [mic.track]);
  mic.sound = voice;
  const during = await feed.observation(/words after plenty/);
  assert.match(during, /is speaking .*so far.*\nWords heard, which may be wrong/);
});

test("the detector tells a voice from noise, a click and a quiet room", () => {
  const detect = (sound: Sound, seconds: number) => {
    const detector = new SpeechDetector();
    const changes = [];
    for (let i = 0; i < seconds * 50; i++) {
      const change = detector.push(downsample(frame(sound, i), RATE / SPEECH_RATE));
      if (change) changes.push(change);
    }
    return changes;
  };
  assert.deepEqual(detect(noise, 4), []);
  assert.deepEqual(detect(silence, 2), []);
  assert.deepEqual(detect((at) => at % 1 < 0.003 ? 0.9 : 0, 3), []);
  assert.deepEqual(detect((at) => (at > 1 && at < 2 ? voice(at) : 0) + noise(at) * 0.02, 4), ["started", "stopped"]);
});
