// Can agents react before someone has finished? The stand-ins understand the sound they get, and a test plays their
// judgment. Everything about *when* a model is asked, and what happens to its answer, is the host's own code.
import assert from "node:assert/strict";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Member } from "@mcp-realtime/conversation-profile";
import { TextModelBrain } from "../src/text-model.js";
import { VOICE_APIS, VoiceModelBrain } from "../src/voice-model.js";
import { talk, until } from "./harness.js";
import { textStandIn, understand, voice, voiceStandIn, type Judge, type StandIn } from "./stand-in.js";

const WORD_MS = 100;
const LOOK_MS = 400;
/** Words that no code outside this file knows. */
const PLAN = "the purple valve leaks so I will open it now because that lets the steam out and then we wait for an hour and after that we write down what happened and go home for the day";
const CORRECTION = "no the purple valve holds back the acid";
/** Corrects the plan while it is the last thing said. */
const knowsTheValve: Judge = ({ words, speaker }) => speaker === "Plant" && /open it/.test(words) ? CORRECTION : undefined;
const kinds = ["openai", "grok", "muse", "text"] as const;
type Kind = typeof kinds[number];

/** The same stand-in judgment for a model that hears and one that reads. */
async function model(t: TestContext, kind: Kind, judge: Judge, lookMs = LOOK_MS, name = "Chemist") {
  if (kind === "text") {
    const standIn = await textStandIn(t, judge);
    return { standIn, brain: new TextModelBrain({ url: standIn.url, model: "stand-in", instructions: "", name, lookMs }) };
  }
  const api = VOICE_APIS[kind];
  const standIn = await voiceStandIn(t, api, judge, WORD_MS);
  return { standIn, brain: new VoiceModelBrain({ api, key: "k", instructions: "", name, url: standIn.url, lookMs }) };
}
/** Speaks with sound and words at the same time, until stopped. */
async function speak(member: Member, text: string, { words = true, interrupt }: { words?: boolean; interrupt?: true } = {}) {
  const startedAt = performance.now();
  const spoken = text.split(" ");
  const frames = voice(text, WORD_MS);
  const each = frames.length / spoken.length;
  member.say("", interrupt ? { interrupt } : {});
  for (let i = 0; i < frames.length && member.speaking; i++) {
    if (words && i % each === 0) member.say(`${spoken[i / each]} `);
    member.sound(frames[i]!);
    await delay(Math.max(0, startedAt + (i + 1) * 20 - performance.now()));
  }
  const finished = member.speaking;
  if (finished) member.finish();
  return { finished, startedAt, endedAt: performance.now(), wouldEndAt: startedAt + frames.length * 20 };
}
const started = ({ said }: Awaited<ReturnType<typeof talk>>, id: number) => said.filter((message) => message.type === "conversation/said" && message.from === id && message.at === 0);
const early = ({ asked }: StandIn) => asked.filter((question) => question.early);

describe("live agents", { concurrency: 12 }, () => {
  for (const kind of kinds) {
    test(`${kind}: corrects a mistake while the speaker is still speaking`, async (t) => {
      const table = await talk(t);
      const judge: Judge = knowsTheValve;
      const { standIn, brain } = await model(t, kind, judge);
      const [plant, chemist] = [await table.speaker("Plant"), await table.agent("Chemist", brain)];
      const turn = await speak(plant.member, PLAN);
      assert.equal(turn.finished, false, "The speaker was stopped");
      const cut = table.said.find((message) => message.type === "conversation/cut")!;
      assert.deepEqual([cut.from, cut.type === "conversation/cut" && cut.by, cut.type === "conversation/cut" && cut.reason], [plant.id, chemist.id, "interrupted"]);
      await until(() => table.textOf(chemist.id).trim() === CORRECTION, "the whole correction");
      const firstHeard = kind === "text" ? started(table, chemist.id)[0]!.time : table.sound.find(({ from }) => from === chemist.id)!.at;
      assert.ok(firstHeard < turn.wouldEndAt - 1_000, `The correction came ${Math.round(turn.wouldEndAt - firstHeard)} ms before the plan would have ended`);
      if (kind !== "text") await until(() => understand(table.sound.filter(({ from }) => from === chemist.id).map(({ pcm }) => pcm)) === CORRECTION, "its sound");
      assert.ok(early(standIn).length >= 1);
    });

    test(`${kind}: asked only at the end of a turn, it cannot`, async (t) => {
      const table = await talk(t);
      const { standIn, brain } = await model(t, kind, () => CORRECTION, 0);
      const [plant, chemist] = [await table.speaker("Plant"), await table.agent("Chemist", brain)];
      const turn = await speak(plant.member, PLAN);
      assert.equal(turn.finished, true, "This is what the tests above must be able to tell apart");
      await until(() => started(table, chemist.id).length, "the late answer");
      assert.ok(standIn.asked[0]!.at >= turn.endedAt);
    });

    test(`${kind}: listens, thinks, and stays silent`, async (t) => {
      const table = await talk(t);
      const { standIn, brain } = await model(t, kind, () => undefined);
      const [plant, chemist] = [await table.speaker("Plant"), await table.agent("Chemist", brain)];
      const turn = await speak(plant.member, PLAN);
      assert.equal(turn.finished, true);
      assert.ok(early(standIn).length >= 3, `It was asked ${early(standIn).length} times during the turn`);
      await until(() => standIn.asked.some(({ at }) => at >= turn.endedAt - 5), "the question at the end");
      await delay(400);
      assert.equal(table.conversation.lastTurn(chemist.id), 0);
      assert.equal(table.conversation.agentTurnsLeft, 11, "Silence uses no turns");
      const all = standIn.asked.at(-1)!.words;
      for (const word of ["purple", "steam", "hour", "day"]) assert.ok(all.includes(word), `It got all of the turn, also what was said while it thought: ${word} in ${all}`);
    });

    test(`${kind}: a person speaks first, and an answer nobody heard yet is dropped`, async (t) => {
      const table = await talk(t);
      // Slow enough that the person starts while it thinks.
      const { standIn, brain } = await model(t, kind, async ({ words }) => {
        if (/wait stop/.test(words)) return "of course";
        await delay(600);
        return /open it/.test(words) ? CORRECTION : undefined;
      });
      const [plant, chemist] = [await table.speaker("Plant"), await table.agent("Chemist", brain)];
      const talking = speak(plant.member, PLAN);
      await until(() => standIn.asked.some(({ words }) => /open it/.test(words)), "the draft");
      // Text models get no sound, so the person's words come with it.
      const person = await speak(table.person, "wait stop everything please", { interrupt: true });
      assert.equal((await talking).finished, false);
      assert.equal(person.finished, true, "Nobody interrupted the person");
      assert.ok(started(table, chemist.id).every(({ time }) => time >= person.endedAt - 5));
      assert.ok(standIn.asked.some(({ cancelledAt }) => cancelledAt !== undefined), "The model was told to stop");
      await until(() => table.textOf(chemist.id).trim() === "of course", "an answer to the person, and not the old correction");
    });

    test(`${kind}: stopped agents say nothing and ask nothing, until a person lets them go on`, async (t) => {
      const table = await talk(t);
      const { standIn, brain } = await model(t, kind, async () => { await delay(300); return "a long answer that has many words so that it can be stopped in the middle"; });
      const chemist = await table.agent("Chemist", brain);
      table.ask("Tell me about it.");
      await until(() => table.textOf(chemist.id).split(" ").length > 3, "the first words");
      table.person.pause(true);
      const at = performance.now();
      await delay(100);
      const heardAt = table.sound.at(-1)?.at ?? 0;
      const questions = standIn.asked.length;
      await delay(700);
      assert.ok(heardAt - at < 60, "Speech that was ready but not sent is dropped");
      assert.equal(standIn.asked.length, questions);
      assert.equal(table.conversation.lastTurn(chemist.id), 1);
      table.person.pause(false);
      table.ask("And now?");
      await until(() => table.conversation.lastTurn(chemist.id) === 2, "the follow-up");
      assert.match(standIn.asked.at(-1)!.words, /And now\?/);
    });

    test(`${kind}: what it thought about an unfinished turn does not count once the turn is over`, async (t) => {
      const table = await talk(t);
      const { standIn, brain } = await model(t, kind, async (question) => {
        if (!question.early) return "thanks that is right";
        await delay(1_500);
        return "you forgot the pump";
      });
      const [plant, chemist] = [await table.speaker("Plant"), await table.agent("Chemist", brain)];
      await speak(plant.member, "open the valve and then the door but first the pump");
      await until(() => table.textOf(chemist.id).trim() === "thanks that is right", "the new answer");
      assert.ok(early(standIn).length >= 1 && early(standIn)[0]!.cancelledAt, "The old answer was cancelled");
      assert.equal(table.conversation.lastTurn(chemist.id), 1);
    });
  }

  for (const kind of ["openai", "muse", "text"] as const) {
    test(`${kind}: two agents want to correct at once, and one is heard`, async (t) => {
      const table = await talk(t);
      const judge: Judge = knowsTheValve;
      const [a, b] = [await model(t, kind, judge, LOOK_MS, "A"), await model(t, kind, judge, LOOK_MS, "B")];
      const plant = await table.speaker("Plant");
      const [first, second] = [await table.agent("A", a.brain), await table.agent("B", b.brain)];
      await speak(plant.member, PLAN);
      const corrections = () => [first, second].filter(({ id }) => table.textOf(id).trim() === CORRECTION);
      await until(() => corrections().length, "a correction");
      await delay(600);
      assert.equal(corrections().length, 1, "The other one heard it, and had nothing to add");
      const cuts = table.said.filter((message) => message.type === "conversation/cut");
      assert.deepEqual(cuts.map(({ from }) => from), [plant.id], "Neither stopped the other");
    });
  }

  test("a slow model gets its say, although a fast one always has something to say", async (t) => {
    const table = await talk(t);
    const slow = await textStandIn(t, async ({ news }) => { await delay(500); return /slow one/.test(news) ? undefined : "this is the slow one"; });
    const fast = await textStandIn(t, () => "this is the fast one");
    const brain = ({ url }: StandIn, name: string) => new TextModelBrain({ url, model: "stand-in", instructions: "", name, lookMs: 0, fairMs: 1_000 });
    const ids = [await table.agent("Fast", brain(fast, "Fast")), await table.agent("Slow", brain(slow, "Slow")), await table.agent("Third", brain(fast, "Third"))].map(({ id }) => id);
    table.ask("What do you all think?");
    await until(() => started(table, ids[1]!).length, "the slow one");
    const turns = new Set(table.said.filter(({ from }) => from !== 1).map(({ from, turn }) => `${from}/${turn}`));
    assert.deepEqual([...turns].sort(), ids.map((id) => `${id}/1`), "Everyone spoke once before anyone spoke twice");
  });

  test("agents that always want to interrupt reach the limit, and then ask their models nothing", async (t) => {
    const table = await talk(t, { rules: { agentTurns: 4 } });
    const words = "I disagree with that because I see it in another way and I will explain that at length";
    const [a, b] = [await model(t, "openai", () => words, LOOK_MS, "A"), await model(t, "openai", () => words, LOOK_MS, "B")];
    await table.agent("A", a.brain);
    await table.agent("B", b.brain);
    table.ask("Is blue better than green?");
    await until(() => table.conversation.paused === "limit", "the limit", 15_000);
    const questions = a.standIn.asked.length + b.standIn.asked.length;
    await delay(800);
    assert.equal(a.standIn.asked.length + b.standIn.asked.length, questions);
    assert.equal(new Set(table.said.filter(({ from }) => from !== 1).map(({ from, turn }) => `${from}/${turn}`)).size, 4);
  });

  for (const kind of ["openai", "grok", "muse"] as const) {
    test(`${kind}: a question that is only spoken starts and steers the conversation`, async (t) => {
      const table = await talk(t);
      const judge: Judge = ({ news }) => /otters/.test(news) ? "they hold hands while they sleep" : /winter/.test(news) ? "their fur is thick" : undefined;
      const { brain } = await model(t, kind, judge);
      const { id } = await table.agent("Chemist", brain);
      const first = await speak(table.person, "why do otters drift", { words: false, interrupt: true });
      await until(() => table.said.some((message) => message.from === id && message.type === "conversation/said" && message.done), "the answer");
      assert.equal(table.textOf(id).trim(), "they hold hands while they sleep");
      const audible = table.sound.find(({ from }) => from === id)!.at - first.endedAt;
      const complete = table.said.find((message) => message.from === id && message.type === "conversation/said" && message.done)!.time - first.endedAt;
      t.diagnostic(`from the end of the question: first sound ${Math.round(audible)} ms, complete ${Math.round(complete)} ms`);
      assert.ok(audible < 700 && complete < 2_000);
      await speak(table.person, "and in winter", { words: false, interrupt: true });
      await until(() => table.textOf(id, 2).trim() === "their fur is thick", "the follow-up");
    });
  }
});
