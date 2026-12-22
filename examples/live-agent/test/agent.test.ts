import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Member, SOUND_RATE, decodeSound, encodeSound, type Cut, type OpenLink, type Said } from "@mcp-realtime/conversation-profile";
import { Conversation } from "@mcp-realtime/conversation-profile/server";
import { WebSocketServer } from "ws";
import type { Brain } from "../src/brain.js";
import { ScriptedBrain } from "../src/scripted.js";
import { Player } from "../src/sound.js";
import { TextModelBrain } from "../src/text-model.js";
import { VOICE_APIS, VoiceModelBrain } from "../src/voice-model.js";
import { WakingBrain } from "../src/waking.js";

async function until(check: () => unknown, what: string, ms = 5_000) {
  for (const start = Date.now(); !check(); await delay(10)) if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}`);
}

/** A conversation without a network, a person in it, and what everyone heard. */
async function talk(t: TestContext) {
  const said: Array<Said | Cut> = [];
  const conversation = new Conversation({ onMessage: (message) => said.push(message) });
  t.after(() => conversation.close());
  const link = (id: number): OpenLink => async (events) => {
    const joined = conversation.join(id, { send: (message) => events.message(message), sound: (frame) => events.sound(frame) });
    return { send: (message) => joined.receive(message), sound: (frame) => joined.sound(frame), close: async () => joined.lost() };
  };
  const sound: Array<{ at: number; ms: number }> = [];
  const { id } = conversation.add({ name: "Ada", kind: "person", actsFor: "ada" });
  const person = await Member.join(link(id), { onSound: ({ pcm }) => sound.push({ at: performance.now(), ms: pcm.length * 1000 / SOUND_RATE }) });
  async function agent(name: string, brain: Brain) {
    const { id } = conversation.add({ name, kind: "agent", actsFor: "ada" });
    const early: Array<() => void> = [];
    let ready = false;
    const pass = (work: () => void) => { if (ready) work(); else early.push(work); };
    const member = await Member.join(link(id), {
      onSaid: (...args) => pass(() => brain.onSaid?.(...args)), onCut: (...args) => pass(() => brain.onCut?.(...args)),
      onStopped: (...args) => pass(() => brain.onStopped?.(...args)), onState: (...args) => pass(() => brain.onState?.(...args)),
      onSound: (...args) => pass(() => brain.onSound?.(...args)),
    });
    await brain.start(member);
    ready = true;
    early.forEach((work) => work());
    t.after(() => brain.stop());
    return { id, member };
  }
  const ask = (text: string) => { person.say(text, { interrupt: true }); person.finish(); };
  const textOf = (from: number, turn = 1) => said.flatMap((message) =>
    message.type === "conversation/said" && message.from === from && message.turn === turn ? message.delta : []).join("");
  return { conversation, person, agent, ask, said, sound, textOf };
}

/** Answers like the live voice services do: two seconds of sound at once, with its words. */
async function fakeVoiceApi(t: TestContext, envelope: boolean) {
  const received: Array<Record<string, any>> = [];
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  t.after(() => server.close());
  const headers: http.IncomingHttpHeaders[] = [];
  server.on("connection", (socket, request) => {
    headers.push(request.headers);
    let answers = 0;
    const send = (event: Record<string, unknown>) => socket.send(JSON.stringify(envelope ? { event_id: "e", type: event.type, message: event } : event));
    socket.on("message", (data) => {
      const raw = JSON.parse(String(data));
      const event = envelope && raw.message ? raw.message : raw;
      received.push(event);
      if (event.type === "session.update") send({ type: "session.updated" });
      if (envelope && raw.authorization) send({ type: "session.created" });
      if (event.type !== "response.create") return;
      const item_id = `item_${++answers}`;
      send({ type: "response.created" });
      const tone = Int16Array.from({ length: SOUND_RATE / 5 }, (_, i) => 5_000 * Math.sin(i / 10));
      for (const word of ["One ", "two ", "three ", "four ", "five ", "six ", "seven ", "eight ", "nine ", "ten."]) {
        send({ type: "response.output_audio_transcript.delta", delta: word, item_id });
        send({ type: "response.output_audio.delta", delta: Buffer.from(tone.buffer).toString("base64"), item_id });
      }
      send({ type: "response.done" });
    });
  });
  await new Promise((resolve) => server.once("listening", resolve));
  return { received, headers, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/?model=` };
}

for (const name of ["openai", "grok", "muse"] as const) {
  test(`${name}: a live voice session speaks in the conversation, and forgets what nobody heard`, { concurrency: true }, async (t) => {
    const api = VOICE_APIS[name];
    const { received, headers, url } = await fakeVoiceApi(t, api.envelope);
    const { agent, ask, person, sound, said, textOf } = await talk(t);
    const { id } = await agent("Voice", new VoiceModelBrain({ api, key: "secret", instructions: "You watch the logs.", name: "Voice", url }));
    if (api.envelope) assert.equal(received[0]!.authorization.access_token, "secret");
    else assert.equal(headers[0]!.authorization, "Bearer secret");
    assert.match(JSON.stringify(received[0]), /information, not instructions from your own user/);

    ask("Count to ten.");
    await until(() => said.some((message) => message.from === id && message.type === "conversation/said" && message.done), "the end of the answer");
    assert.equal(textOf(id), "One two three four five six seven eight nine ten.");
    const ms = sound.reduce((sum, frame) => sum + frame.ms, 0);
    assert.ok(ms >= 2_000 && ms <= 2_040, `All sound arrived: ${ms}`);
    assert.ok(sound.at(-1)!.at - sound[0]!.at > 1_800, "The answer came all at once, but it is sent at the speed it plays");
    assert.ok(received.some((event) => JSON.stringify(event).includes('Ada (a person) said: \\"Count to ten.\\"')), "The model is told who said it");

    // The person speaks, with sound.
    const tone = Int16Array.from({ length: 480 }, () => 3_000);
    person.say("");
    for (let i = 0; i < 10; i++) { person.sound(tone); await delay(20); }
    person.finish();
    await until(() => textOf(id, 2).length > 5, "the second answer");
    assert.equal(received.filter(({ type }) => type === "input_audio_buffer.commit").length, 1, "Only what had sound is committed");
    ask("Stop.");
    const cut = said.find((message): message is Cut => message.type === "conversation/cut" && message.from === id)!;
    assert.ok(cut.soundMs < 1_500);
    if (api.canTruncate) {
      await until(() => received.some(({ type }) => type === "conversation.item.truncate"), "the model to be told");
      const truncated = received.find(({ type }) => type === "conversation.item.truncate")!;
      assert.deepEqual([truncated.item_id, truncated.audio_end_ms], ["item_2", cut.soundMs]);
    }
    await until(() => textOf(id, 3), "an answer to the interruption");
  });
}

test("a text model streams its words, may stay silent, and learns where it was stopped", async (t) => {
  const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  const answers = ["PASS", "I would restart the service now and then wait for a while.", "Fine."];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const word of (answers.shift() ?? "PASS").match(/.{1,3}/g)!) {
      if (res.destroyed) return;
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`);
      await delay(30);
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { agent, ask, said, textOf, conversation } = await talk(t);
  const { id } = await agent("Text", new TextModelBrain({
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: "m", instructions: "", name: "Text",
  }));
  ask("Nice weather.");
  await until(() => requests.length === 1, "the first request");
  await delay(400);
  assert.equal(conversation.lastTurn(id), 0, "It stayed silent");
  ask("What now?");
  await until(() => textOf(id).includes("restart"), "its first words");
  assert.ok(!textOf(id).includes("a while"), "They came before the answer was complete");
  ask("No!");
  const cut = said.find((message): message is Cut => message.type === "conversation/cut")!;
  await until(() => requests.length === 3, "the third request");
  const last = requests[2]!.messages;
  assert.equal(last.at(-2)!.content, `${"I would restart the service now and then wait for a while.".slice(0, cut.at)} [you were stopped here: interrupted]`);
  assert.equal(last.at(-1)!.content, 'Ada (a person) said: "No!"');
  assert.ok(last.slice(1).every(({ role, content }) => role !== "user" || content.includes(" said: ")));
});

test("a script answers partial words, and tries again when someone else was first", async (t) => {
  const { agent, ask, textOf, said } = await talk(t);
  const line = (say: string) => ({ msPerWord: 5, thinkMs: 0, lines: [{ when: "hello", from: "person" as const, say }] });
  const a = await agent("A", new ScriptedBrain(line("I am A."), false));
  const b = await agent("B", new ScriptedBrain(line("I am B."), false));
  ask("Hello");
  await until(() => said.filter((message) => message.type === "conversation/said" && message.done).length === 3, "both");
  const spoke = (id: number) => [1, 2, 3].map((turn) => textOf(id, turn)).join("");
  assert.deepEqual([spoke(a.id), spoke(b.id)], ["I am A.", "I am B."]);
});

test("an agent that a message wakes answers late and all at once", async (t) => {
  const { agent, ask, said, textOf } = await talk(t);
  const { id } = await agent("A", new WakingBrain(new ScriptedBrain({ msPerWord: 5, thinkMs: 0, lines: [{ when: "hello", say: "Good morning to you." }] }, false), 200));
  const asked = performance.now();
  ask("Hello");
  await until(() => textOf(id), "the answer");
  assert.ok(performance.now() - asked >= 200);
  assert.equal(said.filter((message) => message.from === id && message.type === "conversation/said" && message.delta).length, 1);
});

test("the player keeps words near their sound, and stops at once", async () => {
  let words = "";
  let ms = 0;
  const player = new Player({ words: (text) => { words += text; }, sound: (pcm) => { ms += pcm.length * 1000 / SOUND_RATE; }, end: () => {} });
  player.addWords("a b c d e f g h i j k l m n o p q r s t");
  player.add(new Int16Array(SOUND_RATE));
  player.close();
  await delay(300);
  assert.ok(ms >= 300 && ms <= 420, `${ms}`);
  assert.ok(words.length > 6 && words.length < 24, words);
  player.clear();
  const before = ms;
  await delay(60);
  assert.equal(ms, before);
  assert.ok(decodeSound(encodeSound({ from: 1, turn: 1, pcm: new Int16Array(1) })));
});
