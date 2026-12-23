import assert from "node:assert/strict";
import { test } from "node:test";
import { ClockEstimate } from "../src/host/clock.js";
import { SourceHistory, type Item } from "../src/host/history.js";
import { InOrder } from "../src/host/in-order.js";
import { actionOf, answerOf, markOf } from "../src/run.js";
import { describeSound } from "../src/sound.js";
import { holes, iso } from "../src/timed.js";
import { KINDS, makeScenario, rightFlag } from "../src/world.js";

const samples = (from: number, arrived: number, value = 1): Item =>
  ({ kind: "samples", unit: "mm/s", intervalMs: 10, values: Array<number>(10).fill(value), from, to: from + 100, arrived, timed: true });
const historyWith = (clock = new ClockEstimate(), keepMs = 30_000) => new SourceHistory("s", "server", "Source", "", clock, keepMs);

test("the clock estimate holds the true difference, narrows, and says when it knows nothing", () => {
  const clock = new ClockEstimate();
  assert.deepEqual(clock.toHost(5000), { at: 5000, plusMinusMs: null });
  // The server is 2000 ms ahead. Each answer took a different time on each way.
  let before = Infinity;
  for (const [sent, there, back] of [[1000, 40, 5], [2000, 3, 30], [3000, 6, 6]] as const) {
    clock.exchange(sent, sent + there + back, sent + there + 2000, null);
    const { at, plusMinusMs } = clock.toHost(10_000);
    assert.ok(Math.abs(at - 8000) <= plusMinusMs!, `${at} ± ${plusMinusMs}`);
    assert.ok(plusMinusMs! <= before);
    before = plusMinusMs!;
  }
  assert.ok(before <= 8);
  assert.equal(clock.toHost(10_000, "stated").at, 10_000);
});

test("a hole is found at the start, in the middle and at the end", () => {
  const items = [2, 3, 4, 9].map((at) => ({ from: at * 100, to: at * 100 + 100 }));
  assert.deepEqual(holes(items, -200, 1500, 100), [{ from: -200, to: 200 }, { from: 500, to: 900 }, { from: 1000, to: 1500 }]);
  assert.deepEqual(holes(items.slice(0, 3), 200, 500, 100), []);
});

test("late and out-of-order data is put where it was captured, and what never came is listed", async () => {
  const clock = new ClockEstimate();
  const now = Date.now();
  clock.exchange(now, now, now + 700);
  const history = historyWith(clock);
  // In server time. The burst was captured third and arrived last. Nothing came for 400 to 1000.
  for (const [at, value] of [[0, 1], [300, 1], [100, 1], [1000, 1], [1100, 1], [200, 9]] as const) history.add(samples(now - 2000 + 700 + at, now, value));
  const { data } = await history.look({ from: now - 2000, to: now - 800, max: 12 });
  const parts = data.parts as Array<[string, number]>;
  assert.deepEqual(parts.filter(([, peak]) => peak === 9).map(([at]) => at), [iso(now - 1800)]);
  assert.deepEqual(data.missing, [{ from: iso(now - 1600), to: iso(now - 1000) }]);
  assert.equal(data.plusMinusMs, 1);
});

test("the history is bounded, and is empty after the user stops the source", async () => {
  const history = historyWith(new ClockEstimate(), 5000);
  const now = Date.now();
  for (let ago = 20_000; ago > 0; ago -= 100) history.add(samples(now - ago, now - ago));
  history.add(samples(now - 100, now));
  assert.ok(Date.parse(((await history.look({})).data.kept as { from: string }).from) >= now - 5100);
  history.forget("stopped by the user");
  history.add(samples(now, now));
  const { data, images } = await history.look({});
  assert.equal(data.status, "stopped by the user");
  assert.equal(data.kept, undefined);
  assert.deepEqual(images, []);
});

test("a packet that was sent again is put in its place, and one that never comes is given up", () => {
  const out: number[] = [];
  const order = new InOrder<{ header: { sequenceNumber: number } }>(({ header }) => out.push(header.sequenceNumber), 200);
  const add = (at: number, ...numbers: number[]) => { for (const sequenceNumber of numbers) order.add({ header: { sequenceNumber } }, at); };
  add(0, 65_534, 0, 1);
  assert.deepEqual(out, [65_534]);
  add(5, 65_535, 2);
  assert.deepEqual(out, [65_534, 65_535, 0, 1, 2]);
  add(100, 4, 5);
  add(301, 6);
  add(310, 3, 5);
  assert.deepEqual(out.slice(5), [4, 5, 6]);
});

test("sound is described by its tone and its knocks", () => {
  const rate = 16_000;
  const hum = (hz: number) => Int16Array.from({ length: rate / 2 }, (_, i) => 6000 * Math.sin(2 * Math.PI * hz * i / rate));
  const [plain] = describeSound(hum(180), rate);
  const [low] = describeSound(hum(120), rate);
  const knocks = hum(180);
  for (let i = 1000; i < 1040; i++) knocks[i] = 30_000;
  assert.ok(Math.abs(plain!.toneHz - 180) <= 5 && Math.abs(low!.toneHz - 120) <= 5);
  assert.ok(describeSound(knocks, rate)[0]!.peakToAverage > 1.6 * plain!.peakToAverage);
});

test("no server is told what another one measures, or the answer", () => {
  for (const kind of KINDS) {
    const { camera, telemetry, maintenance } = makeScenario(kind, "clean", 3);
    const keys = (part: object) => Object.keys(part).sort();
    const common = ["clock", "keepMs", "lengthMs", "seed"];
    assert.deepEqual(keys(camera).filter((key) => key !== "light"), [...common, "lamp", "sound"].sort());
    assert.deepEqual(keys(telemetry).filter((key) => key !== "burst"), [...common, "lateUpToMs"].sort());
    assert.deepEqual(keys(maintenance).filter((key) => key !== "workStartsAt"), common);
  }
});

test("the same seed gives the same incident, and the kinds are what they are called", () => {
  assert.deepEqual(makeScenario("light-first", "clean", 2), makeScenario("light-first", "clean", 2));
  for (let seed = 1; seed <= 20; seed++) {
    const { truth: first } = makeScenario("vibration-first", "clean", seed);
    assert.ok(first.vibrationAt! < first.lightAt! && first.flag === "bearing");
    const { truth: second } = makeScenario("light-first", "clean", seed);
    assert.ok(second.lightAt! < second.vibrationAt! && second.flag === "drive");
    const { truth: same } = makeScenario("same-moment", "clean", seed);
    assert.equal(Math.floor(same.vibrationAt! / 100), Math.floor(same.lightAt! / 100));
    assert.equal(same.order, "unknown");
    assert.equal(makeScenario("planned-work", "clean", seed).expected.flag, "none");
  }
  assert.equal(rightFlag("unknown", "knocking", false), "inspection");
});

test("scoring tells undecided from wrong, and cautious from missed", () => {
  assert.deepEqual([markOf("unknown", "light first"), markOf("vibration first", "light first"), markOf("unknown", "unknown")], ["undecided", "wrong", "right"]);
  assert.deepEqual([actionOf("inspection", "bearing"), actionOf("none", "bearing"), actionOf("bearing", "none"), actionOf("drive", "bearing"), actionOf("none", "none")],
    ["cautious", "missed", "false alarm", "wrong kind", "right, none"]);
  assert.deepEqual(answerOf('Text\n{"order": "neither", "sound": "unchanged"}'), { order: "neither", sound: "unchanged" });
  assert.deepEqual(answerOf("I am not sure."), { order: "no answer", sound: "no answer" });
});
