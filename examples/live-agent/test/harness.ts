import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Member, SOUND_RATE, type Cut, type OpenLink, type Said } from "@mcp-realtime/conversation-profile";
import { Conversation, type ConversationOptions } from "@mcp-realtime/conversation-profile/server";
import type { Brain, Seat } from "../src/brain.js";

export async function until(check: () => unknown, what: string | (() => string), ms = 5_000) {
  for (const start = Date.now(); !check(); await delay(10)) if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${typeof what === "string" ? what : what()}`);
}

/** A conversation without a network, a person in it, and what everyone heard. */
export async function talk(t: TestContext, options: ConversationOptions = {}) {
  const said: Array<(Said | Cut) & { time: number }> = [];
  const conversation = new Conversation({ ...options, onMessage: (message) => said.push({ ...message, time: performance.now() }) });
  t.after(() => conversation.close());
  const link = (id: number): OpenLink => async (events) => {
    const joined = conversation.join(id, { send: (message) => events.message(message), sound: (frame) => events.sound(frame) });
    return { send: (message) => joined.receive(message), sound: (frame) => joined.sound(frame), close: async () => joined.lost() };
  };
  const sound: Array<{ at: number; ms: number; from: number; pcm: Int16Array }> = [];
  const { id } = conversation.add({ name: "Ada", kind: "person", actsFor: "ada" });
  const person = await Member.join(link(id), { onSound: ({ from, pcm }) => sound.push({ at: performance.now(), ms: pcm.length * 1000 / SOUND_RATE, from, pcm }) });
  async function agent(name: string, brain: Brain, tools?: (id: number) => Pick<Seat, "tools" | "call">) {
    const { id } = conversation.add({ name, kind: "agent", actsFor: "ada" });
    const early: Array<() => void> = [];
    let ready = false;
    const pass = (work: () => void) => { if (ready) work(); else early.push(work); };
    const member = await Member.join(link(id), {
      onSaid: (...args) => pass(() => brain.onSaid?.(...args)), onCut: (...args) => pass(() => brain.onCut?.(...args)),
      onStopped: (...args) => pass(() => brain.onStopped?.(...args)), onState: (...args) => pass(() => brain.onState?.(...args)),
      onSound: (...args) => pass(() => brain.onSound?.(...args)),
    });
    await brain.prepare?.();
    await brain.start(Object.assign(member, tools?.(id)));
    ready = true;
    early.forEach((work) => work());
    t.after(() => brain.stop());
    return { id, member };
  }
  /** Someone whose words and sound the test decides. */
  async function speaker(name: string) {
    const { id } = conversation.add({ name, kind: "agent", actsFor: "ada" });
    return { id, member: await Member.join(link(id)) };
  }
  const ask = (text: string) => { person.say(text, { interrupt: true }); person.finish(); };
  const textOf = (from: number, turn = 1) => said.flatMap((message) =>
    message.type === "conversation/said" && message.from === from && message.turn === turn ? message.delta : []).join("");
  return { conversation, person, agent, speaker, ask, said, sound, textOf };
}
