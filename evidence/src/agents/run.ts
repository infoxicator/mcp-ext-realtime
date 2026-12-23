// Task 12: agents that talk to each other. Every speaker here is a script with fixed timing. The numbers say how fast
// words, sound and a stop travel, and what the rules prevent. They say nothing about how well a model would talk.
import { mkdir, writeFile } from "node:fs/promises";
import { SOUND_FRAME_MS, SOUND_RATE, type SoundFrame } from "@mcp-realtime/conversation-profile";
import { now, random, sleep, sleepUntil, spread, watchEventLoop, type Spread } from "../lib/util.js";
import { WAYS, openTable, type Way } from "./ways.js";

// Each server prints its address. There are dozens here.
const print = console.log;
console.log = (...args: unknown[]) => { if (!String(args[0]).startsWith("[table]")) print(...args); };

const quick = process.argv.includes("--quick");
const RTTS = quick ? [80] : [0, 80, 200];
const times = (count: number) => quick ? Math.ceil(count / 4) : count;
/** A fast model writes about this fast. Speech is slower: about 330 ms for a word. */
const WORD_MS = 60;
const WORDS = 60;
/** The listener objects when it hears this one. */
const TRIGGER = 20;
const FRAME = SOUND_RATE * SOUND_FRAME_MS / 1000;
/** Sound that says which frame it is. */
const frame = (i: number) => new Int16Array(FRAME).fill(1_000 + i);
const indexOf = ({ pcm }: SoundFrame) => pcm[0]! - 1_000;
const OUTAGE_MS = 2_000;

const until = async (check: () => unknown, what: string) => {
  for (const start = now(); !check(); await sleep(1)) if (now() - start > 20_000) throw new Error(`Timed out: ${what}`);
};

/** So that an answer that never comes ends the run, and does not hang it. */
const answerTo = async (answer: Promise<void>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out: an answer")), 20_000); });
  await Promise.race([answer, late]).finally(() => clearTimeout(timer));
};

/** One speaker, one listener that answers or objects, and someone who only listens. */
async function text(way: Way, rtt: number) {
  const table = await openTable(way, rtt);
  let heard: { onWord?: (index: number) => void; onDone?: () => void } = {};
  let answered: (() => void) | undefined;
  let stoppedAt: number | undefined;
  let audience = 0;
  const speaker = await table.join("Speaker", {
    onSaid: ({ delta }) => { if (delta) { answered?.(); answered = undefined; } },
    onStopped: () => { stoppedAt = now(); },
  });
  const listener = await table.join("Listener", {
    onSaid: ({ delta, done }) => {
      for (const word of delta.match(/\d+/g) ?? []) heard.onWord?.(Number(word));
      if (done) heard.onDone?.();
    },
  });
  await table.join("Audience", { onSaid: ({ from, delta }) => { if (from === speaker.id) audience += delta.match(/\d+/g)?.length ?? 0; } });
  // A person resets the limit for agents. It is not what this measures.
  const free = async () => { await until(() => speaker.member.mayStart && listener.member.mayStart, "a free floor"); table.conversation.pause(false); await sleep(rtt + 5); };

  const gaps: number[] = [];
  for (let i = 0; i < times(16); i++) {
    await free();
    heard = { onDone: () => { listener.member.say("answer"); listener.member.finish(); } };
    const answer = new Promise<void>((resolve) => { answered = resolve; });
    speaker.member.say(`${i} `);
    speaker.member.finish();
    const asked = now();
    await answerTo(answer);
    gaps.push(now() - asked);
    heard = {};
  }

  const stops: number[] = [];
  const wasted: number[] = [];
  const reached: number[] = [];
  const before = speaker.link.bytes();
  const listenerBefore = listener.link.bytes();
  let whole: { up: number; down: number; requests: number } | undefined;
  for (let i = 0; i < times(8) + 1; i++) {
    await free();
    // The first turn is not stopped, to count bytes.
    const object = i > 0;
    stoppedAt = undefined;
    audience = 0;
    let triggeredAt = 0;
    let said = 0;
    heard = { onWord: (word) => { if (object && word === TRIGGER) { listener.member.say("Stop. ", { interrupt: listener.member.state.speaking[0] }); listener.member.finish(); } } };
    const start = now();
    const draft: string[] = [];
    for (let word = 0; word < WORDS && stoppedAt === undefined; word++) {
      await sleepUntil(start + word * WORD_MS);
      if (stoppedAt !== undefined) break;
      if (way === "finished") draft.push(`${word} `);
      else speaker.member.say(`${word} `);
      said += 1;
      if (word === TRIGGER) triggeredAt = now();
    }
    if (way === "finished") speaker.member.say(draft.join(""));
    if (stoppedAt === undefined) speaker.member.finish();
    if (!object) {
      await sleep(rtt * 2 + 100);
      const [up, down] = [speaker.link.bytes(), listener.link.bytes()];
      whole = { up: up.up - before.up, down: down.down - listenerBefore.down, requests: up.requests - before.requests };
      continue;
    }
    // Without partial words, the turn is over before anyone can object. It ended at its last word.
    const ended = way === "finished" ? now() : (await until(() => stoppedAt !== undefined, "the stop"), stoppedAt!);
    stops.push(ended - triggeredAt);
    wasted.push(said - TRIGGER - 1);
    // A call that needs a new connection takes longer.
    await sleep(rtt * 4 + 50);
    reached.push(audience - TRIGGER - 1);
  }
  heard = {};
  await table.close();
  return { gapMs: spread(gaps), stopMs: spread(stops), wordsAfterTrigger: spread(wasted), wordsOthersGotAfterTrigger: spread(reached), oneTurn: whole! };
}

async function sound(way: Exclude<Way, "finished">, rtt: number) {
  const table = await openTable(way, rtt);
  let onFrame: ((index: number, from: number) => void) | undefined;
  let stoppedAt: number | undefined;
  let answered: (() => void) | undefined;
  const speaker = await table.join("Speaker", { onStopped: () => { stoppedAt = now(); }, onSound: () => { answered?.(); answered = undefined; } });
  const listener = await table.join("Listener", { onSound: (heard) => onFrame?.(indexOf(heard), heard.from) });
  const free = async () => { await until(() => speaker.member.mayStart && listener.member.mayStart, "a free floor"); table.conversation.pause(false); await sleep(rtt + 70); };
  const play = async (frames: number, sent?: (index: number) => void) => {
    const start = now();
    speaker.member.say("");
    let i = 0;
    for (; i < frames && stoppedAt === undefined; i++) {
      await sleepUntil(start + i * SOUND_FRAME_MS);
      if (stoppedAt !== undefined) break;
      speaker.member.sound(frame(i));
      sent?.(i);
    }
    if (stoppedAt === undefined) speaker.member.finish();
    return i;
  };

  const gaps: number[] = [];
  for (let i = 0; i < times(12); i++) {
    await free();
    stoppedAt = undefined;
    onFrame = (index) => { if (index === 14) { onFrame = undefined; setTimeout(() => {
      // It answers at once, when the last sound arrived and the turn is over.
      void until(() => listener.member.mayStart, "the end").then(() => { listener.member.say(""); listener.member.sound(frame(0)); listener.member.finish(); });
    }, 0); } };
    const answer = new Promise<void>((resolve) => { answered = resolve; });
    let last = 0;
    await play(15, () => { last = now(); });
    await answerTo(answer);
    gaps.push(now() - last);
  }

  const stops: number[] = [];
  const late: number[] = [];
  let oneTurn: { up: number; down: number; requests: number } | undefined;
  for (let i = 0; i < times(8) + 1; i++) {
    await free();
    stoppedAt = undefined;
    const object = i > 0;
    onFrame = (index, from) => {
      if (!object || index !== TRIGGER || from !== speaker.id) return;
      onFrame = undefined;
      listener.member.say("Stop.", { interrupt: listener.member.state.speaking[0] });
      listener.member.finish();
    };
    const [up, down] = [speaker.link.bytes(), listener.link.bytes()];
    let triggeredAt = 0;
    const sent = await play(object ? 150 : 100, (index) => { if (index === TRIGGER) triggeredAt = now(); });
    if (object) {
      stops.push(stoppedAt! - triggeredAt);
      late.push((sent - TRIGGER - 1) * SOUND_FRAME_MS);
    } else {
      await sleep(rtt * 2 + 200);
      const [upNow, downNow] = [speaker.link.bytes(), listener.link.bytes()];
      oneTurn = { up: upNow.up - up.up, down: downNow.down - down.down, requests: upNow.requests - up.requests };
    }
  }
  await table.close();
  return { gapMs: spread(gaps), stopMs: spread(stops), soundAfterTriggerMs: spread(late), twoSeconds: oneTurn! };
}

/** The listener's network fails for two seconds in the middle of a turn. */
async function outage(way: Exclude<Way, "finished">, rtt: number) {
  const lostWords: number[] = [];
  const lostSound: number[] = [];
  const caughtUp: number[] = [];
  await Promise.all(Array.from({ length: times(4) }, async () => {
    const table = await openTable(way, rtt);
    const words = new Set<number>();
    const frames = new Set<number>();
    let complete = 0;
    const speaker = await table.join("Speaker", {});
    const listener = await table.join("Listener", {
      onSaid: ({ delta }) => { for (const word of delta.match(/\d+/g) ?? []) { words.add(Number(word)); if (words.size === 50) complete = now(); } },
      onSound: (heard) => frames.add(indexOf(heard)),
    });
    const start = now();
    let restored = 0;
    setTimeout(() => listener.link.cut(), 1_000);
    setTimeout(() => { listener.link.restore(); restored = now(); }, 1_000 + OUTAGE_MS);
    // Fifty words in two and a half seconds, so that the last ones fall into the outage. The sound goes on for five.
    for (let i = 0; i < 250; i++) {
      await sleepUntil(start + i * SOUND_FRAME_MS);
      if (i < 125 && i % 2.5 < 1 && Math.floor(i / 2.5) < 50) speaker.member.say(`${Math.floor(i / 2.5)} `);
      speaker.member.sound(frame(i));
    }
    speaker.member.finish();
    await until(() => complete || now() - start > 12_000, "the words");
    await sleep(rtt + 200);
    lostWords.push(50 - words.size);
    lostSound.push((250 - frames.size) * SOUND_FRAME_MS);
    caughtUp.push(complete - restored);
    await table.close();
  }));
  return { wordsLost: spread(lostWords), soundLostMs: spread(lostSound), caughtUpMs: spread(caughtUp) };
}

/** Three agents answer every turn after a random moment. What the rule of one speaker at a time costs and prevents. */
async function together(way: Exclude<Way, "finished">, oneAtATime: boolean) {
  const table = await openTable(way, 80, { oneAtATime, agentTurns: 1_000 });
  const think = random(12);
  let unheard = 0;
  let turns = 0;
  let overlapMs = 0;
  let stop = false;
  const agents: Awaited<ReturnType<typeof table.join>>[] = [];
  const answer = async (i: number) => {
    await sleep(200 + think() * 600);
    const { member } = agents[i]!;
    if (stop || member.speaking || (oneAtATime && !member.mayStart)) return;
    turns += 1;
    member.say("0 ");
    for (let word = 1; word < 12; word++) {
      await sleep(WORD_MS);
      if (!member.speaking) return;
      member.say(`${word} `);
    }
    member.finish();
  };
  for (let i = 0; i < 3; i++) {
    agents.push(await table.join(`Agent ${i + 1}`, {
      onSaid: ({ done }) => { if (done && agents.length === 3) void answer(i); },
      onStopped: (_cut, unsent) => { unheard += unsent.match(/\d+/g)?.length ?? 0; turns -= 1; },
    }));
  }
  const watch = setInterval(() => { if (table.conversation.speaking.length > 1) overlapMs += 5; }, 5);
  agents[0]!.member.say("0 ");
  agents[0]!.member.finish();
  const seconds = quick ? 5 : 12;
  await sleep(seconds * 1_000);
  stop = true;
  clearInterval(watch);
  await table.close();
  return { seconds, turns, overlapShare: Math.round(overlapMs / seconds / 10) / 100, wordsNobodyHeard: unheard };
}

/** Two polite agents that always answer. */
async function endless(limit: number) {
  const table = await openTable("realtime", 80, { agentTurns: limit });
  let turns = 0;
  const members: Awaited<ReturnType<typeof table.join>>[] = [];
  for (let i = 0; i < 2; i++) {
    members.push(await table.join(`Agent ${i + 1}`, {
      onSaid: ({ done }) => {
        if (!done) return;
        turns += 1;
        setTimeout(() => { members[i]!.member.say("Thank you!"); members[i]!.member.finish(); }, 50);
      },
    }));
  }
  members[0]!.member.say("Thank you!");
  members[0]!.member.finish();
  await sleep(6_000);
  const paused = table.conversation.paused === "limit";
  await table.close();
  return { limit: limit > 100 ? null : limit, seconds: 6, turns, stoppedByItself: paused };
}

const show = (value: Spread | null, unit = "") => value ? `${Math.round(value.p50)}${unit} (${Math.round(value.min)}–${Math.round(value.max)})` : "–";
const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

const loop = watchEventLoop();
const started = now();
const live = ["events", "realtime"] as const;
const withSound = ["events", "events-20", "realtime"] as const;
type Texts = Record<"finished" | "events" | "realtime", Awaited<ReturnType<typeof text>>>;
type Sounds = Record<typeof withSound[number], Awaited<ReturnType<typeof sound>>>;
// Text, sound and the rest one after the other, so that sound does not slow down the text. The report below says how
// late this process ran.
const texts = await Promise.all(RTTS.map(async (rtt) => {
  const [finished, events, realtime] = await Promise.all((["finished", ...live] as const).map((way) => text(way, rtt)));
  return { finished, events, realtime } as Texts;
}));
const sounds = await Promise.all(RTTS.map(async (rtt) => {
  const [events, single, realtime] = await Promise.all(withSound.map((way) => sound(way, rtt)));
  return { events, "events-20": single, realtime } as Sounds;
}));
const results = RTTS.map((rtt, i) => ({ rtt, text: texts[i]!, sound: sounds[i]! }));
const [eventsOutage, realtimeOutage] = await Promise.all(live.map((way) => outage(way, 80)));
const collisions = await Promise.all(live.flatMap((way) => [true, false].map(async (oneAtATime) => ({ way, oneAtATime, ...await together(way, oneAtATime) }))));
const loops = await Promise.all([1_000_000, 12].map(endless));
const report = {
  date: new Date().toISOString().slice(0, 10), node: process.version, quick, tookSeconds: Math.round((now() - started) / 1_000), eventLoop: loop(),
  setup: { WORD_MS, WORDS, TRIGGER, OUTAGE_MS }, delays: results, outage: { rtt: 80, events: eventsOutage, realtime: realtimeOutage }, collisions, loops,
};

const lines = [
  `Measured ${report.date} with ${report.node}. Median (lowest–highest). Scripts speak, not models.`, "",
  "**Text.** A turn has 60 words, one every 60 ms. Another agent objects at word 21.", "",
  "| Round trip | Way | From the end of a turn to the first word of the answer | From the wrong word to the stop | Words said after the wrong one | Words others got after it |",
  "| --- | --- | --- | --- | --- | --- |",
  ...results.flatMap(({ rtt, text }) => (Object.keys(text) as Array<keyof Texts>).map((way) => {
    const { gapMs, stopMs, wordsAfterTrigger, wordsOthersGotAfterTrigger } = text[way];
    return `| ${rtt} ms | ${WAYS[way]} | ${show(gapMs, " ms")} | ${way === "finished" ? `not possible: the turn ends after ${show(stopMs, " ms")}` : show(stopMs, " ms")} | ${show(wordsAfterTrigger)} | ${show(wordsOthersGotAfterTrigger)} |`;
  })), "",
  "**Sound.** 24 kHz PCM. Another agent objects at the 21st frame of 20 ms.", "",
  "| Round trip | Way | From the last sound to the first sound of the answer | From the wrong sound to the stop | Sound played after the wrong one |",
  "| --- | --- | --- | --- | --- |",
  ...results.flatMap(({ rtt, sound }) => withSound.map((way) =>
    `| ${rtt} ms | ${WAYS[way]} | ${show(sound[way].gapMs, " ms")} | ${show(sound[way].stopMs, " ms")} | ${show(sound[way].soundAfterTriggerMs, " ms")} |`)), "",
  `**A listener without network for ${OUTAGE_MS / 1_000} s, at a round trip of 80 ms.** 50 words and 5 s of sound.`, "",
  "| Way | Words lost | Sound lost | Words complete after the network returned |", "| --- | --- | --- | --- |",
  ...live.map((way) => { const { wordsLost, soundLostMs, caughtUpMs } = report.outage[way]; return `| ${WAYS[way]} | ${show(wordsLost)} | ${show(soundLostMs, " ms")} | ${show(caughtUpMs, " ms")} |`; }), "",
  "**Traffic of one turn, at a round trip of 80 ms.** Bytes with all headers, without TLS.", "",
  "| Way | 60 words: the speaker sends | One listener gets | Requests | 2 s of sound: the speaker sends | One listener gets | Requests |", "| --- | --- | --- | --- | --- | --- | --- |",
  ...(["finished", ...withSound] as const).map((way) => {
    const at = results.find(({ rtt }) => rtt === 80)!;
    const said = way === "events-20" ? undefined : at.text[way].oneTurn;
    const heard = way === "finished" ? undefined : at.sound[way].twoSeconds;
    return `| ${WAYS[way]} | ${said ? `${kb(said.up)} | ${kb(said.down)} | ${said.requests}` : "– | – | –"} | ${heard ? `${kb(heard.up)} | ${kb(heard.down)} | ${heard.requests}` : "– | – | –"} |`;
  }), "",
  `**Three agents that all want to answer, ${collisions[0]!.seconds} s, at a round trip of 80 ms.**`, "",
  "| Way | Rule | Turns | Time in which several spoke | Words that nobody heard |", "| --- | --- | --- | --- | --- |",
  ...collisions.map(({ way, oneAtATime, turns, overlapShare, wordsNobodyHeard }) =>
    `| ${WAYS[way]} | ${oneAtATime ? "One at a time" : "None"} | ${turns} | ${Math.round(overlapShare * 100)}% | ${wordsNobodyHeard} |`), "",
  "**Two agents that always answer, 6 s.**", "", "| Limit | Turns | Stopped by itself |", "| --- | --- | --- |",
  ...loops.map(({ limit, turns, stoppedByItself }) => `| ${limit ?? "None"} | ${turns} | ${stoppedByItself ? "Yes" : "No"} |`), "",
  `The test process itself was late by ${report.eventLoop.p50Ms} ms at the median and ${report.eventLoop.p99Ms} ms at the 99th percentile.`, "",
].join("\n");
console.log(lines);
if (!quick) {
  const folder = new URL("../../results/", import.meta.url);
  await mkdir(folder, { recursive: true });
  await writeFile(new URL("agents.json", folder), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(new URL("agents.md", folder), lines);
}
process.exit(0);
