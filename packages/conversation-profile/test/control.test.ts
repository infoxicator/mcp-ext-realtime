import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { until } from "@mcp-realtime/demo-state/testing";
import { ACT_MS, start, ways } from "./harness.js";

// The same rules, whichever way the conversation travels. An action is an ordinary tool call in both.
for (const way of ways) {
  const table = async (t: Parameters<typeof start>[0]) => {
    const all = await start(t, way);
    return { ...all, deploys: await all.join("Deploys"), logs: await all.join("Logs"), ada: await all.join("Ada", "person") };
  };

  test(`${way}: an action happens if nobody objects, and not before its time`, async (t) => {
    const { deploys, logs, done } = await table(t);
    deploys.member.say("I go back to 4.1 now. ");
    const acting = deploys.act("4.1");
    // Its own words do not count as an objection.
    deploys.member.finish();
    await until(() => logs.heard.size, "the announcement");
    await delay(ACT_MS / 2);
    assert.deepEqual(done, []);
    assert.equal(await acting, "done");
    assert.deepEqual(done, ["4.1"]);
  });

  test(`${way}: the first words of a correction stop it, and the agent does the right thing instead`, async (t) => {
    const { deploys, logs, done } = await table(t);
    const acting = deploys.act("4.1");
    await delay(ACT_MS / 4);
    logs.member.say("4.1 has ");
    assert.equal(await acting, "unheard");
    // It cannot go on before the other has finished.
    await until(() => deploys.heard.size, "the first words");
    assert.equal(await deploys.act("4.1"), "speaking");
    logs.member.say("the same fault. Take 4.0.");
    logs.member.finish();
    await until(() => deploys.heard.get(`${logs.id}/1`)?.endsWith("4.0.") && !deploys.member.state.speaking.length, "the rest");
    assert.equal(await deploys.act("4.0"), "done");
    assert.deepEqual(done, ["4.0"]);
  });

  test(`${way}: a correction that is taken back lets the first action go ahead`, async (t) => {
    const { deploys, logs, done } = await table(t);
    const acting = deploys.act("4.1");
    await delay(ACT_MS / 4);
    logs.member.say("Not 4.1. ");
    assert.equal(await acting, "unheard");
    logs.member.say("Sorry, I read the wrong line. 4.1 is right.");
    logs.member.finish();
    await until(() => !deploys.member.state.speaking.length && deploys.heard.get(`${logs.id}/1`)?.endsWith("right."), "the rest");
    assert.equal(await deploys.act("4.1"), "done");
    assert.deepEqual(done, ["4.1"]);
  });

  test(`${way}: a correction that the agent has not received yet still counts`, async (t) => {
    const { deploys, logs, done } = await table(t);
    const decided = deploys.member.basis;
    logs.member.say("Wait, not 4.1.");
    logs.member.finish();
    await until(() => deploys.heard.size && !deploys.member.state.speaking.length, "the correction");
    // The request was on its way when the correction reached the server.
    assert.equal(await deploys.act("4.1", decided), "unheard");
    assert.deepEqual(done, []);
  });

  test(`${way}: a person stops an action by speaking, by stopping the agents and by taking control`, async (t) => {
    const { deploys, ada, done } = await table(t);
    const steps = [
      { stop: () => ada.member.say("Hm. "), reason: "outdated", undo: () => ada.member.finish() },
      { stop: () => ada.member.pause(true), reason: "person", undo: () => ada.member.pause(false) },
      { stop: () => ada.member.take("person"), reason: "person", undo: () => ada.member.take("agents") },
    ];
    for (const { stop, reason, undo } of steps) {
      const decided = deploys.member.basis;
      const acting = deploys.act("4.1");
      await delay(ACT_MS / 4);
      stop();
      assert.equal(await acting, reason);
      await until(() => deploys.member.basis.control > decided.control, "the new number");
      undo();
      await until(() => deploys.member.state.control.by === "agents" && deploys.member.mayStart, "the agents to have control again");
      // The same request, sent again or late, is about a moment that is over, although nobody said anything else.
      assert.equal(await deploys.act("4.1", { ...decided, heard: deploys.member.basis.heard }), "outdated");
    }
    assert.deepEqual(done, []);
    assert.equal(await deploys.act("4.1"), "done", "Decided again, it is allowed");
  });

  test(`${way}: an objection that is refused because the agent itself still speaks stops its action too`, async (t) => {
    const { deploys, logs, done } = await table(t);
    deploys.member.say("I go back to 4.1 now, ");
    const acting = deploys.act("4.1");
    await delay(ACT_MS / 4);
    // It does not name the turn that it interrupts, as a host that has not heard of that turn yet.
    logs.member.say("Wait, not 4.1.");
    logs.member.finish();
    assert.equal(await acting, "tried");
    await until(() => logs.stopped.length, "the refusal");
    assert.deepEqual([logs.stopped[0]!.reason, deploys.heard.size], ["busy", 0]);
    deploys.member.say("because it worked.");
    deploys.member.finish();
    await until(() => logs.member.mayStart, "a free floor");
    logs.member.say("Wait, not 4.1.");
    logs.member.finish();
    await until(() => deploys.heard.size && deploys.member.mayStart, "the objection");
    assert.deepEqual(done, []);
    assert.equal(await deploys.act("4.0"), "done");
  });

  test(`${way}: to let agents go on who never stopped ends nothing`, async (t) => {
    const { deploys, logs, ada, done } = await table(t);
    const decided = deploys.member.basis;
    const acting = deploys.act("4.1");
    await delay(ACT_MS / 4);
    ada.member.pause(false);
    assert.equal(await acting, "done");
    assert.equal(deploys.member.basis.control, decided.control);
    deploys.member.say("Done.");
    deploys.member.finish();
    await until(() => logs.heard.size, "the words");
    assert.deepEqual(done, ["4.1"]);
  });

  test(`${way}: while a person has control agents can talk, and cannot act or take it`, async (t) => {
    const { deploys, logs, ada, done } = await table(t);
    ada.member.take("person");
    await until(() => deploys.member.state.control.by === "person", "the change");
    deploys.member.take("agents");
    deploys.member.pause(false);
    deploys.member.say("I would go back to 4.1.");
    deploys.member.finish();
    await until(() => logs.heard.size, "the words");
    assert.equal(await deploys.act("4.1"), "person");
    // A person needs nobody's permission, and does not wait.
    assert.equal(await ada.act("4.2"), "done");
    assert.deepEqual(done, ["4.2"]);
  });

  test(`${way}: only one agent acts at a time, and a new choice of the same agent replaces the old one`, async (t) => {
    const { deploys, logs, done } = await table(t);
    const first = deploys.act("4.1");
    await delay(ACT_MS / 4);
    assert.equal(await logs.act("4.2"), "busy");
    const second = deploys.act("4.0");
    assert.deepEqual([await first, await second], ["replaced", "done"]);
    assert.deepEqual(done, ["4.0"]);
  });

  test(`${way}: an agent can take its action back by canceling the call`, async (t) => {
    const { deploys, attempts, done } = await table(t);
    const cancel = new AbortController();
    const acting = deploys.act("4.1", deploys.member.basis, cancel.signal).catch(() => "canceled");
    await delay(ACT_MS / 4);
    cancel.abort();
    assert.equal(await acting, "canceled");
    await until(() => attempts.length, "the server to know");
    assert.deepEqual([attempts, done], [[{ done: false, reason: "withdrawn" }], []]);
  });

  test(`${way}: what waited during an outage does not count as new when the agent is back`, async (t) => {
    const { conversation, deploys, logs, attempts, done, dropConnections } = await table(t);
    const decided = deploys.member.basis;
    const acting = deploys.act("4.1").catch(() => "lost");
    await delay(ACT_MS / 4);
    dropConnections();
    // The agent goes on, and does not know that a person steps in and leaves again meanwhile.
    deploys.member.say("I go back to 4.1 now.");
    deploys.member.sound(new Int16Array(480));
    deploys.member.finish();
    conversation.take("person");
    conversation.take("agents");
    await until(() => deploys.member.basis.control === decided.control + 2 && deploys.stopped.length, "the agent to be back");
    assert.deepEqual([deploys.stopped[0]!.reason, deploys.stopped[0]!.unsent], ["outdated", "I go back to 4.1 now."]);
    await acting;
    assert.equal(await deploys.act("4.1", decided), "outdated");
    assert.ok(attempts.length > 1 && attempts.every((attempt) => !attempt.done), JSON.stringify(attempts));
    assert.deepEqual([done, logs.heard.size, logs.sound.length], [[], 0, 0]);
    assert.equal(await deploys.act("4.1"), "done", "It can decide again");
  });

  test(`${way}: words decided before a person stepped in are refused, also after control is back`, async (t) => {
    const { deploys, logs, ada } = await table(t);
    const { control } = deploys.member.basis;
    ada.member.take("person");
    ada.member.take("agents");
    await until(() => deploys.member.basis.control === control + 2, "the change");
    deploys.member.say("As I said, I do it now.", { control });
    deploys.member.finish();
    await until(() => deploys.stopped.length, "the refusal");
    assert.deepEqual([deploys.stopped[0]!.reason, deploys.stopped[0]!.at, logs.heard.size], ["outdated", 0, 0]);
    deploys.member.say("What should I do?");
    deploys.member.finish();
    await until(() => logs.heard.size, "new words");
  });
}
