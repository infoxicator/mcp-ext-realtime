import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { serve, textOf, until, type ToolResult } from "@mcp-realtime/testing";
import { OpusReceiver, RATE, wav } from "../src/audio.js";
import type { Computer } from "../src/computer.js";
import { CrackleDetector } from "../src/crackle.js";
import { extensionId } from "../src/extension.js";
import { EVERYTHING, Mac } from "../src/mac.js";
import { Player } from "../src/player.js";
import { ALLOWED_ORIGINS, createEarsServer } from "../server.js";

/** Each app plays one steady tone. */
class Tones implements Computer {
  readonly hearing: string[] = [];
  private readonly pitches: Record<string, number> = { "Music": 400, "Music Studio": 1000, "Calls": 2000 };
  constructor(private readonly silent = false) {}
  async apps() { return Object.keys(this.pitches).map((name) => ({ name, playing: true })); }
  async hear(app: string, sound: (samples: Int16Array) => void) {
    this.hearing.push(app);
    const start = performance.now();
    let at = 0;
    const timer = setInterval(() => {
      const until = Math.floor((performance.now() - start) / 1000 * RATE);
      // Odd sizes, as from a real program.
      sound(Int16Array.from({ length: until - at }, (_, i) => this.silent ? 0 : 8000 * Math.sin(2 * Math.PI * this.pitches[app] * (at + i) / RATE)));
      at = until;
    }, 10);
    return () => { clearInterval(timer); this.hearing.splice(this.hearing.indexOf(app), 1); };
  }
}

async function start(t: TestContext, options: Parameters<typeof createEarsServer>[0] = {}) {
  const ears = createEarsServer(options);
  t.after(() => ears.close());
  return serve(t, { registry: ears.registry, createMcpServer: ears.createServer, allowedOrigins: ALLOWED_ORIGINS });
}
/** How much of the sound is this tone: near 1 for only the tone. */
function tone(samples: Int16Array, pitch: number, rate: number): number {
  let cos = 0, sin = 0, energy = 0;
  samples.forEach((sample, i) => {
    cos += sample * Math.cos(2 * Math.PI * pitch * i / rate);
    sin += sample * Math.sin(2 * Math.PI * pitch * i / rate);
    energy += sample * sample;
  });
  return Math.hypot(cos, sin) * Math.SQRT2 / Math.sqrt(energy * samples.length || 1);
}
function clipOf(result: ToolResult): Int16Array {
  const clip = (result.content as Array<{ type: string; data?: string }>).find(({ type }) => type === "audio");
  assert.ok(clip, textOf(result));
  const bytes = Buffer.from(clip.data!, "base64").subarray(44);
  return Int16Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2));
}
const nextOf = (result: ToolResult) => Number(/after=([\d.]+)\.$/.exec(textOf(result))![1]);

test("a host hears the crackle live, which nothing tells it in words", async (t) => {
  const player = new Player(undefined, () => 2);
  const host = await (await start(t, { player })).host();
  const feed = await host.follow(await host.call("open_ears"));
  assert.deepEqual(feed.source.media, [{ kind: "audio", direction: "server-to-host" }]);
  await feed.bothSay(/Listening to Demo player\. Sound is arriving\..*not from the user/);
  const opus = new OpusReceiver(), detector = new CrackleDetector();
  t.after(() => opus.close());
  let next = 0, heardAt = 0;
  await until(() => {
    for (; next < feed.packets.audio.length; next++) {
      const samples = opus.samples(feed.packets.audio[next]);
      if (samples && detector.push(samples)) return heardAt = performance.now();
    }
  }, "the crackle");
  const late = heardAt - player.cracklesAt!;
  assert.ok(late > 0 && late < 1_000, `${late} ms`);
  await host.call("control_player", { action: "pause" });
  await feed.bothSay(/It is quiet now/);
  assert.doesNotMatch([...feed.observations, ...feed.resource, textOf(await host.call("list_apps"))].join(), /crackl/i);
});

test("clips follow each other without a gap, and the first says how to go on", async (t) => {
  const host = await (await start(t, { computer: new Tones() })).host();
  const first = await host.call("record_app", { app: "calls", seconds: 0.5 });
  assert.match(textOf(first), /0\.5 s of Calls\..*not from the user/);
  const second = await host.call("record_app", { app: "Calls", seconds: 0.5, after: nextOf(first) });
  assert.doesNotMatch(textOf(second), /missed/);
  assert.ok(Math.abs(nextOf(second) - nextOf(first) - 0.5) < 0.001);
  const both = Int16Array.from([...clipOf(first), ...clipOf(second)]);
  assert.equal(both.length, 16_000);
  // A gap would break the phase, and lower this.
  assert.ok(tone(both, 2000, 16_000) > 0.98, String(tone(both, 2000, 16_000)));
  // A listener that was busy gets all it missed in one clip.
  await delay(1_000);
  const third = await host.call("record_app", { app: "Calls", seconds: 0.25, after: nextOf(second) });
  assert.ok(nextOf(third) - nextOf(second) >= 1, textOf(third));
});

test("another app ends the connection instead of changing what it carries", async (t) => {
  const computer = new Tones();
  const host = await (await start(t, { computer })).host();
  const music = await host.follow(await host.call("open_ears", { app: "music" }));
  await music.observation(/Listening to Music\. Sound is arriving/);
  await until(() => music.packets.audio.length > 30, "sound");
  const calls = await host.follow(await host.call("open_ears", { app: "Calls" }));
  await until(() => music.connection.ended === "source_ended", "the first connection to end");
  await calls.bothSay(/Listening to Calls\. Sound is arriving/);
  const opus = new OpusReceiver();
  t.after(() => opus.close());
  const heard = music.packets.audio.slice(5).flatMap((packet) => [...opus.samples(packet) ?? []]);
  assert.ok(tone(Int16Array.from(heard), 400, RATE) > 0.9);
  assert.ok(tone(Int16Array.from(heard), 2000, RATE) < 0.05);
  await until(() => computer.hearing.join() === "Calls", "Music to be released");
  await calls.connection.close();
  await until(() => computer.hearing.length === 0, "everything to be released");
  await until(() => /^Not listening/.test(calls.resource.at(-1)!), "the state to say so");
});

test("names: a part is enough if it fits one app, and an unknown app is refused", async (t) => {
  const server = await start(t, { computer: new Tones() });
  const host = await server.host();
  assert.match(textOf(await host.call("open_ears", { app: "studio" })), /live sound of Music Studio/);
  const unclear = await host.call("record_app", { app: "mus" });
  assert.equal(unclear.isError, true);
  assert.match(textOf(unclear), /could be: Music, Music Studio/);
  await assert.rejects(host.follow({ ...unclear, _meta: { "io.modelcontextprotocol/realtime": { sourceId: "computer-audio", params: { app: "Nothing" } } } }), /no access/);
});

test("real apps are off unless the user turned them on", async (t) => {
  const host = await (await start(t)).host();
  const list = textOf(await host.call("list_apps"));
  assert.match(list, /^- Demo player \(playing\)\nReal apps are turned off/);
  const refused = await host.call("record_app", { app: "Everything" });
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /Real apps are turned off/);
});

test("only silence from an app points to the macOS permission", async (t) => {
  const host = await (await start(t, { computer: new Tones(true) })).host();
  const feed = await host.follow(await host.call("open_ears", { app: "Calls" }));
  await feed.bothSay(/Nothing but silence so far.*System Audio Recording/);
});

test("websites and other extensions cannot use the server; a page on this computer and our extension can", async (t) => {
  const { url } = await start(t);
  const ask = (origin?: string) => fetch(`${url}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...origin && { Origin: origin } },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "record_app", arguments: { seconds: 0.25 } } }),
  }).then(async (response) => ({ status: response.status, body: await response.text() }));
  for (const origin of ["https://example.com", "null", "http://localhost.example.com", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]) {
    const site = await ask(origin);
    assert.equal(site.status, 403, origin);
    assert.doesNotMatch(site.body, /audio/);
  }
  const [page, extension, program] = await Promise.all([ask("http://localhost:8080"), ask(`chrome-extension://${extensionId()}`), ask()]);
  assert.match(page.body, /audio\/wav/);
  assert.match(extension.body, /audio\/wav/);
  assert.match(program.body, /audio\/wav/);
});

/** Plays a quiet tone with afplay and hears only that program, so nothing else on this Mac is recorded. */
test("a Mac's real sound arrives, from one app only", { skip: process.platform !== "darwin" || process.env.CI ? "needs a Mac with sound" : false }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "computer-ears-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "tone.wav");
  await writeFile(file, wav(Int16Array.from({ length: 15 * RATE }, (_, i) => 3000 * Math.sin(2 * Math.PI * 700 * i / RATE)), RATE));
  const mac = new Mac();
  assert.ok((await mac.apps()).some(({ name }) => name === EVERYTHING));
  const playing = spawn("afplay", ["-v", "0.05", file]);
  t.after(() => playing.kill());
  await until(async () => (await mac.apps()).find(({ name }) => name === "afplay")?.playing, "afplay to play");
  const host = await (await start(t, { computer: mac })).host();
  const feed = await host.follow(await host.call("open_ears", { app: "afplay" }));
  await feed.bothSay(/Listening to afplay\. Sound is arriving/);
  const clip = clipOf(await host.call("record_app", { app: "afplay", seconds: 1 }));
  assert.ok(tone(clip, 700, 16_000) > 0.95, String(tone(clip, 700, 16_000)));
  await until(() => feed.packets.audio.length > 40, "live sound");
});
