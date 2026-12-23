// Task 12b: an agent is about to do the wrong thing, and someone objects. Does it happen anyway? Everyone here is a script
// with fixed timing, and the action changes a word in memory. The numbers show what the server and the connection prevent.
// They say nothing about how well a model would notice a mistake.
import { mkdir, writeFile } from "node:fs/promises";
import { now, sleep, sleepUntil, spread, watchEventLoop, type Spread } from "../lib/util.js";
import { WAYS, openTable, type Checks, type Way } from "./ways.js";

// Each server prints its address. There are dozens here.
const print = console.log;
console.log = (...args: unknown[]) => { if (!String(args[0]).startsWith("[table]")) print(...args); };

const quick = process.argv.includes("--quick");
const RTT = 80;
/** How long others can object. */
const WAIT_MS = 1_500;
const WORD_MS = 60;
/** What people saw with assistants that an Event wakes: 15 to 25 s. This is simulated. */
const START_MS = quick ? 3_000 : 15_000;
const OUTAGE_MS = 1_000;
const times = (count: number) => quick ? 2 : count;
const LIVE = ["events", "realtime"] as const;
const CHECKS = ["none", "control", "all"] as const;
const words = (count: number, first: string, last: string) => [first, ...Array.from({ length: count - 2 }, () => "and "), last];

const until = async (check: () => unknown, what: string) => {
  for (const start = now(); !check(); await sleep(1)) if (now() - start > 45_000) throw new Error(`Timed out: ${what}`);
};

/** An agent that wants version A, and takes B if someone says so. `Ada` is the person, `Other` objects. */
async function table(way: Way, checks: Checks, options: { startMs?: number } = {}) {
  const room = await openTable(way, RTT, { agentTurns: 100_000 }, { waitMs: WAIT_MS, checks });
  let cancel = new AbortController();
  let silentAt: number | undefined;
  /** What the agent does when it knows. It takes no time to think, so what is measured is everything else. */
  let react = true;
  let heard = "";
  const act = (version: string, basis = actor.member.basis) => { cancel = new AbortController(); return actor.install(version, basis, cancel.signal); };
  const actor = await room.join("Actor", {
    onStopped: () => { silentAt = now(); },
    onSaid: ({ at, delta, done }) => {
      heard = at ? heard + delta : delta;
      if (!react) return;
      if (/not A/.test(heard)) cancel.abort();
      if (!done) return;
      const version = /B/.test(heard) ? "B" : "A";
      if (options.startMs) setTimeout(() => void act(version), options.startMs);
      else void act(version);
    },
  });
  /** Why what someone said did not count, for when a run goes wrong. */
  const refused: string[] = [];
  const other = await room.join("Other", { onStopped: ({ reason, at }) => { refused.push(`${reason} at ${at}`); } });
  const listener = { frames: 0, words: 0 };
  await room.join("Listener", { onSound: () => { listener.frames += 1; }, onSaid: ({ from }) => { if (from === actor.id) listener.words += 1; } });

  const calm = async () => {
    await until(() => !room.conversation.speaking.length && actor.member.mayStart && other.member.mayStart, "a free floor");
    // Everyone knows everything, and calls that were canceled are over.
    await sleep(RTT * 2);
    room.acted.length = 0;
    silentAt = undefined;
    react = true;
    listener.frames = listener.words = 0;
  };
  const speak = async (member: typeof other.member, parts: string[]): Promise<void> => {
    const before = refused.length;
    await speakOnce(member, parts);
    if (member !== other.member) return;
    // It was refused, because the agent began to speak and this one had not heard that yet. Say it again.
    await sleep(RTT + 20);
    if (refused.slice(before).some((why) => why === "busy at 0")) return speak(member, parts);
  };
  const speakOnce = async (member: typeof other.member, parts: string[]) => {
    if (way === "finished") {
      await sleep(parts.length * WORD_MS);
      member.say(parts.join(""));
      return member.finish();
    }
    const start = now();
    const from = room.conversation.speaking[0];
    for (const [i, part] of parts.entries()) {
      await sleepUntil(start + i * WORD_MS);
      if (i > 0 && !member.speaking) return;
      member.say(part, i === 0 && from ? { interrupt: from } : {});
    }
    member.finish();
  };
  /** The agent says what it does, and does it. It goes on talking for 1.8 s, unless it is stopped. */
  const announce = () => {
    if (way !== "finished") return void speak(actor.member, words(30, "I install A ", "now."));
    actor.member.say("I install A now.");
    actor.member.finish();
  };
  return {
    ...room, actor, other, listener, act, announce, calm, speak,
    silentAt: () => silentAt, ignore: () => { react = false; },
    ended: (version: string, count = 1) => until(() => room.acted.filter((one) => one.version === version).length >= count, `${version}`)
      .catch((error: Error) => { throw new Error(`${error.message}, ${way}, ${checks}. Happened: ${JSON.stringify(room.acted)}. Objections stopped: ${refused.slice(-3).join(", ") || "none"}`); }),
    outcome: (version: string) => room.acted.filter((one) => one.version === version),
  };
}

/** Someone objects 300 ms after the agent began. */
async function correction(way: Way, checks: Checks, length: number, count: number) {
  const room = await table(way, checks);
  const silence: number[] = [];
  const stopped: number[] = [];
  const right: number[] = [];
  let wrong = 0;
  /** Of these, the server knew nothing of the objection yet. */
  let unknown = 0;
  for (let i = 0; i < count; i++) {
    await room.calm();
    room.triedAt.clear();
    room.spokeAt.clear();
    const start = now();
    room.announce();
    void room.act("A");
    await sleepUntil(start + 300);
    const objected = now();
    await room.speak(room.other.member, words(length, "Wait, not A, ", "but B."));
    await room.ended("B");
    const [a] = room.outcome("A");
    if (a!.done) {
      wrong += 1;
      if (Math.min(room.triedAt.get(room.other.id) ?? Infinity, room.spokeAt.get(room.other.id) ?? Infinity) > a!.at) unknown += 1;
    } else stopped.push(a!.at - objected);
    if (room.silentAt()) silence.push(room.silentAt()! - objected);
    right.push(room.outcome("B").at(-1)!.at - objected);
  }
  await room.close();
  return { way, checks, length, runs: count, wrong, unknown, silenceMs: spread(silence), stopMs: spread(stopped), rightMs: spread(right) };
}

/** An idle host may first have to open a connection for a tool call, which takes two round trips. */
const HEAD_START_MS = { events: 2 * RTT + 25, realtime: 25 };
/** The first word of the objection reaches the server just before the action happens. The agent cannot know of it yet. */
async function late(way: typeof LIVE[number], checks: Checks, count: number, headStartMs = HEAD_START_MS[way]) {
  const room = await table(way, checks);
  let wrong = 0;
  let inTime = 0;
  for (let i = 0; i < count; i++) {
    await room.calm();
    const start = now();
    void room.act("A");
    await sleepUntil(start + WAIT_MS - headStartMs);
    void room.speak(room.other.member, words(6, "Wait, not A, ", "but B."));
    await room.ended("B");
    const [a] = room.outcome("A");
    // An objection after the fact cannot prevent anything, whatever the server checks.
    if (a!.done && room.spokeAt.get(room.other.id)! > a!.at) continue;
    inTime += 1;
    if (a!.done) wrong += 1;
  }
  await room.close();
  return { way, checks, runs: inTime, wrong, tooLate: count - inTime };
}

/** A person takes control and hands it back while the request is on its way. Nobody says anything. */
async function delayed(way: typeof LIVE[number], checks: Checks, count: number) {
  const room = await table(way, checks);
  let wrong = 0;
  for (let i = 0; i < count; i++) {
    await room.calm();
    const decided = room.actor.member.basis;
    room.conversation.take("person");
    room.conversation.take("agents");
    await sleep(RTT);
    void room.act("A", decided);
    await room.ended("A");
    if (room.outcome("A")[0]!.done) wrong += 1;
  }
  await room.close();
  return { way, checks, runs: count, wrong };
}

/** The agent's network fails. It goes on talking, a person steps in and leaves, and then its host sends all of it again. */
async function outage(way: typeof LIVE[number], checks: Checks, count: number) {
  let wrong = 0;
  let wordsAsNew = 0;
  let soundAsNew = 0;
  await Promise.all(Array.from({ length: count }, async () => {
    const room = await table(way, checks);
    await room.calm();
    room.ignore();
    const decided = room.actor.member.basis;
    room.actor.link.cut();
    room.actor.member.say("I install A now.");
    for (let i = 0; i < 25; i++) room.actor.member.sound(new Int16Array(480).fill(9));
    room.actor.member.finish();
    room.conversation.take("person");
    room.conversation.take("agents");
    await sleep(OUTAGE_MS);
    room.actor.link.restore();
    await until(() => room.actor.member.basis.control === decided.control + 2, "the agent to be back");
    await room.act("A", decided);
    await sleep(RTT * 2);
    if (room.outcome("A").some(({ done }) => done)) wrong += 1;
    if (room.listener.words) wordsAsNew += 1;
    if (room.listener.frames) soundAsNew += 1;
    await room.close();
  }));
  return { way, checks, runs: count, wrong, wordsAsNew, soundAsNew };
}

/** What the strict check costs: someone only agrees, or takes an objection back. The action then has to start again. */
async function remark(way: typeof LIVE[number], count: number) {
  const room = await table(way, "all");
  const took: Record<"silence" | "remark" | "takenBack", number[]> = { silence: [], remark: [], takenBack: [] };
  for (let i = 0; i < count; i++) {
    for (const [kind, parts] of [["silence", []], ["remark", ["Good ", "idea ", "I ", "think."]], ["takenBack", ["Wait, not A, ", ...words(6, "no, ", "A is right.")]]] as const) {
      await room.calm();
      const start = now();
      void room.act("A");
      if (parts.length) { await sleepUntil(start + 300); await room.speak(room.other.member, [...parts]); }
      await until(() => room.outcome("A").some(({ done }) => done), "the action");
      took[kind].push(room.outcome("A").find(({ done }) => done)!.at - start);
    }
  }
  await room.close();
  return { way, silenceMs: spread(took.silence), remarkMs: spread(took.remark), takenBackMs: spread(took.takenBack) };
}

/** Agents that a finished message starts. The one who objects needs START_MS, and so does the one who has to repair it. */
async function cold() {
  const room = await table("finished", "all", { startMs: START_MS });
  await room.calm();
  const start = now();
  room.announce();
  void room.act("A");
  await sleep(RTT / 2 + START_MS);
  await room.speak(room.other.member, words(12, "Wait, not A, ", "but B."));
  await room.ended("B");
  const [a, b] = [room.outcome("A")[0]!, room.outcome("B")[0]!];
  await room.close();
  return { startMs: START_MS, wrong: a.done, wrongAfterMs: Math.round(a.at - start), repairedAfterMs: Math.round(b.at - start), simulatedMs: 2 * START_MS };
}

/** What it costs one agent to stay when nobody speaks. */
async function idle(way: typeof LIVE[number]) {
  const room = await table(way, "all");
  await room.calm();
  const before = room.actor.link.bytes();
  const seconds = quick ? 5 : 45;
  await sleep(seconds * 1_000);
  const after = room.actor.link.bytes();
  await room.close();
  const perMinute = (a: number, b: number) => Math.round((b - a) * 60 / seconds);
  return { way, seconds, connections: after.connections - before.connections, requests: after.requests - before.requests,
    bytesPerMinute: perMinute(before.up + before.down, after.up + after.down) };
}

// One server for each table.
process.setMaxListeners(0);
const loop = watchEventLoop();
const started = now();
const [corrections, lateOnes, lastMoment, delayedOnes, outages, remarks, start, idles] = await Promise.all([
  Promise.all([
    ...(["finished", ...LIVE] as const).flatMap((way) => [12, 40].map((length) => correction(way, "all", length, times(8)))),
    ...LIVE.map((way) => correction(way, "none", 12, times(8))),
  ]),
  Promise.all(LIVE.flatMap((way) => CHECKS.map((checks) => late(way, checks, times(12))))),
  Promise.all(LIVE.map((way) => late(way, "all", times(12), 25))),
  Promise.all(LIVE.flatMap((way) => CHECKS.map((checks) => delayed(way, checks, times(10))))),
  Promise.all(LIVE.flatMap((way) => CHECKS.map((checks) => outage(way, checks, times(4))))),
  Promise.all(LIVE.map((way) => remark(way, times(5)))),
  cold(),
  Promise.all(LIVE.map(idle)),
]);
const report = {
  date: new Date().toISOString().slice(0, 10), node: process.version, quick, tookSeconds: Math.round((now() - started) / 1_000), eventLoop: loop(),
  setup: { RTT, WAIT_MS, WORD_MS, START_MS, OUTAGE_MS }, corrections, late: lateOnes, lastMoment, delayed: delayedOnes, outages, remarks, cold: start, idle: idles,
};

const show = (value: Spread | null) => value ? `${Math.round(value.p50)} ms (${Math.round(value.min)}–${Math.round(value.max)})` : "–";
const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
const HAS: Record<Checks, string> = { none: "Nothing", control: "The control number", all: "The number, and that nobody spoke" };
const of = (rows: Array<{ way: Way; checks: Checks; wrong: number; runs: number }>, way: Way, checks: Checks) => {
  const row = rows.find((row) => row.way === way && row.checks === checks)!;
  return `${row.wrong} of ${row.runs}`;
};
const lines = [
  `Measured ${report.date} with ${report.node}. Median (lowest–highest). Round trip ${RTT} ms. An action waits ${WAIT_MS / 1_000} s for objections. Scripts act, not models, and they react at once.`, "",
  "**Someone objects 300 ms after the agent began.** One word every 60 ms. The first words already say what is wrong. Times count from the first word of the objection.", "",
  "| Way | The server checks | Objection | Wrong action happened | Wrong action stopped after | Agent silent after | Right action done after |", "| --- | --- | --- | --- | --- | --- | --- |",
  ...corrections.map((row) => `| ${WAYS[row.way]} | ${HAS[row.checks]} | ${row.length} words | **${row.wrong} of ${row.runs}** | ${show(row.stopMs)} | ${row.way === "finished" ? "it had finished" : show(row.silenceMs)} | ${show(row.rightMs)} |`), "",
  `In ${corrections.reduce((sum, row) => sum + row.unknown, 0)} of the ${corrections.reduce((sum, row) => sum + row.wrong, 0)} runs in which the wrong action happened, the server had heard nothing of the objection yet.`, "",
  "**The wrong action happened, by what the server checks.** The agent's host always cancels as soon as it knows.", "",
  "| Case | Way | Nothing | The control number | The number, and that nobody spoke |", "| --- | --- | --- | --- | --- |",
  ...([["The objection reaches the server just before the action", lateOnes], ["A person took control and handed it back while the request was on its way", delayedOnes], [`The host sends it again after ${OUTAGE_MS / 1_000} s without a network, in which a person stepped in`, outages]] as const)
    .flatMap(([title, rows]) => LIVE.map((way) => `| ${title} | ${WAYS[way]} | ${CHECKS.map((checks) => of(rows, way, checks)).join(" | ")} |`)), "",
  `Sent 25 ms before the last moment, an objection came too late in ${lastMoment.map((row) => `${row.tooLate} of ${row.tooLate + row.runs} runs with ${row.way === "events" ? "tools and Events" : "realtime"}`).join(", and ")}. A tool call often needs a new connection first.`, "",
  `In that outage the agent also spoke. Its old words were taken for new ones in ${outages.reduce((sum, row) => sum + row.wordsAsNew, 0)} of ${outages.reduce((sum, row) => sum + row.runs, 0)} runs, and its old sound in ${outages.reduce((sum, row) => sum + row.soundAsNew, 0)}.`, "",
  "**What the strict check costs.** From the agent's decision to the action.", "", "| Way | Nobody speaks | Someone agrees, in 4 words | Someone objects and takes it back |", "| --- | --- | --- | --- |",
  ...remarks.map((row) => `| ${WAYS[row.way]} | ${show(row.silenceMs)} | ${show(row.remarkMs)} | ${show(row.takenBackMs)} |`), "",
  `**Agents that a finished message starts,** one run, with a simulated start of ${START_MS / 1_000} s. The wrong action ${start.wrong ? "happened" : "did not happen"} after ${seconds(start.wrongAfterMs)}. The right one followed after ${seconds(start.repairedAfterMs)}, of which ${seconds(start.simulatedMs)} were the simulated starts.`, "",
  `**An agent that stays while nobody speaks,** ${idles[0]!.seconds} s.`, "", "| Way | Bytes in a minute | New requests |", "| --- | --- | --- |",
  ...idles.map((row) => `| ${WAYS[row.way]} | ${row.bytesPerMinute} | ${row.requests} |`), "",
  `This process ran up to ${report.eventLoop.maxMs} ms late, and ${report.eventLoop.p99Ms} ms at the 99th percentile. It took ${report.tookSeconds} s.`,
];
print(lines.join("\n"));
if (!quick) {
  await mkdir("results", { recursive: true });
  await writeFile("results/agents-actions.json", `${JSON.stringify(report, null, 2)}\n`);
  await writeFile("results/agents-actions.md", `${lines.join("\n")}\n`);
}
process.exit(0);
