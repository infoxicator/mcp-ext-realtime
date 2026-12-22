import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { followState, listSources, type LiveState } from "../src/client.js";
import type { ObservationContent } from "../src/protocol.js";
import { RealtimeRegistry } from "../src/server.js";
import { connect, peerSource, serve, socketSource, text, until } from "./helpers.js";

const live = { data: ["observations" as const, "app" as const], stateResource: "test://shared/state" };
const source = { ...socketSource, ...live };

function record(state: LiveState) {
  const seen: Array<{ seq: number; content: ObservationContent[]; at: number }> = [];
  state.onObservation(({ seq, content }) => seen.push({ seq, content, at: Date.now() }));
  return seen;
}
const isText = (state: LiveState, value: string) => {
  const item = state.observation?.content[0];
  return item?.type === "text" && item.text === value;
};

for (const each of [source, { ...peerSource, ...live }]) {
  test(`${each.profiles[0]}: the resource and the observations carry the same state`, async (t) => {
    let content: ObservationContent[] = [...text("Door closed"), { type: "image", data: "AQID", mimeType: "image/png" }];
    const server = await serve(t, each, { describeState: () => content });
    const client = await server.client();
    assert.deepEqual(await listSources(client), [each]);
    const paths: LiveState[] = [await connect(client, each), await followState(client, each)];
    t.after(() => Promise.all(paths.map((path) => path.close())));
    await until(() => paths.every(({ observation }) => observation));
    for (const path of paths) assert.deepEqual(path.observation, { kind: "observation", seq: 1, content });

    content = text("Door open");
    server.registry.stateChanged(each.id);
    await until(() => paths.every(({ observation }) => observation?.seq === 2));
    for (const path of paths) assert.deepEqual(path.observation, { kind: "observation", seq: 2, content });
  });
}

test("each caller gets only their own state, and hears only of changes to it", async (t) => {
  const notes: Record<string, string> = { ada: "Ada 1", eve: "Eve 1" };
  const server = await serve(t, source, { describeState: ({ caller }) => text(notes[caller]) });
  const [ada, eve] = [await server.client("ada"), await server.client("eve")];
  const paths = {
    ada: [await connect(ada, source), await followState(ada, source)],
    eve: [await connect(eve, source), await followState(eve, source)],
  };
  t.after(() => Promise.all([...paths.ada, ...paths.eve].map((path) => path.close())));
  let evesReads = 0;
  const read = eve.readResource.bind(eve);
  eve.readResource = (...args) => { evesReads += 1; return read(...args); };

  notes.ada = "Ada 2";
  server.registry.stateChanged(source.id);
  await until(() => paths.ada.every((path) => isText(path, "Ada 2")));
  await delay(600);
  assert.ok(paths.eve.every((path) => isText(path, "Eve 1")));
  assert.equal(evesReads, 0, "a change that Eve cannot see is not announced to her");
});

test("without access, the resource looks like one that does not exist", async (t) => {
  let allowed = ["ada"];
  let value = "one";
  const server = await serve(t, source, {
    authorize: ({ caller }) => allowed.includes(caller), describeState: () => text(value),
  });
  const [ada, eve] = [await server.client("ada"), await server.client("eve")];
  assert.deepEqual((await ada.listResources()).resources.map(({ uri }) => uri), [source.stateResource]);
  assert.deepEqual((await eve.listResources()).resources, []);
  const errors = await Promise.all([source.stateResource, "test://missing/state"].map((stateResource) =>
    followState(eve, { stateResource }).then(() => assert.fail("followed"), (error) =>
      ({ code: error.code, message: error.message.replace(stateResource, "") }))));
  assert.deepEqual(errors[0], errors[1]);

  // A bare subscription is accepted for any URI, so it must stay silent.
  let announced = 0;
  eve.setNotificationHandler("notifications/resources/updated", () => { announced += 1; });
  const subscription = await eve.listen({ resourceSubscriptions: [source.stateResource] });
  t.after(() => subscription.close());
  const state = await followState(ada, source);
  value = "two";
  server.registry.stateChanged(source.id);
  await until(() => isText(state, "two"));
  await delay(100);
  assert.equal(announced, 0);

  allowed = [];
  value = "three";
  server.registry.stateChanged(source.id);
  await until(() => state.state === "closed");
  assert.ok(state.error);
  assert.ok(isText(state, "two"));
});

test("both paths coalesce to the latest state, at most two a second", async (t) => {
  let value = 0;
  const server = await serve(t, source, { describeState: () => text(String(value)) });
  const client = await server.client();
  const paths: LiveState[] = [await connect(client, source), await followState(client, source)];
  t.after(() => Promise.all(paths.map((path) => path.close())));
  let reads = 0;
  const read = client.readResource.bind(client);
  client.readResource = (...args) => { reads += 1; return read(...args); };
  const seen = paths.map(record);
  for (value = 1; value <= 60; value++) {
    server.registry.stateChanged(source.id);
    await delay(20);
  }
  value = 60;
  await until(() => paths.every((path) => isText(path, "60")));
  for (const all of seen) assert.ok(all.length >= 3 && all.length <= 6, `${all.length} states`);
  assert.ok(reads <= 5, `${reads} reads`);

  const count = reads;
  server.registry.stateChanged(source.id);
  await delay(600);
  assert.equal(reads, count, "an unchanged state is not announced");
});

test("a state that was undone before it was announced does not leave the host behind", async (t) => {
  let value = "A";
  const server = await serve(t, source, { describeState: () => text(value) });
  const client = await server.client();
  const change = (next: string) => { value = next; server.registry.stateChanged(source.id); };
  const state = await followState(client, source);
  t.after(() => state.close());
  change("B");
  await until(() => isText(state, "B"));
  // A host that reads at the wrong moment would see C, so it must be told to read again although B is back.
  const read = client.readResource.bind(client);
  let announced = 0;
  client.readResource = (...args) => { announced += 1; return read(...args); };
  change("C");
  change("B");
  await until(() => announced === 1);
});

test("a read that a newer one overtook is dropped", async (t) => {
  let value = "1";
  const server = await serve(t, source, { describeState: () => text(value) });
  const client = await server.client();
  const state = await followState(client, source);
  t.after(() => state.close());
  const seen = record(state);
  const read = client.readResource.bind(client);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let reads = 0;
  let late = false;
  client.readResource = async (...args) => {
    const first = ++reads === 1;
    const result = await read(...args);
    if (first) {
      await held;
      setTimeout(() => { late = true; }, 20);
    }
    return result;
  };
  value = "2";
  server.registry.stateChanged(source.id);
  await until(() => reads === 1);
  await delay(50);
  value = "3";
  server.registry.stateChanged(source.id);
  await until(() => isText(state, "3"));
  release();
  await until(() => late);
  assert.deepEqual(seen.map(({ content }) => content), [text("3")]);
  assert.equal(state.observation?.seq, 2);
});

describe("the subscription without a realtime connection", () => {
  test("follows the state, catches up after a lost connection, and stops when closed", async (t) => {
    let value = "1";
    const server = await serve(t, source, { describeState: () => text(value) });
    const client = await server.client();
    const state = await followState(client, source);
    value = "2";
    server.registry.stateChanged(source.id);
    await until(() => isText(state, "2"));

    server.running.httpServer.closeAllConnections();
    value = "3";
    server.registry.stateChanged(source.id);
    await until(() => isText(state, "3"));
    value = "4";
    server.registry.stateChanged(source.id);
    await until(() => isText(state, "4"));
    assert.equal(state.state, "open");
    assert.equal(server.opened.length, 0);

    const states: string[] = [];
    state.onStateChange((next) => states.push(next));
    await state.close();
    value = "5";
    server.registry.stateChanged(source.id);
    await delay(100);
    assert.deepEqual(states, ["closed"]);
    assert.equal(state.error, undefined);
    assert.ok(isText(state, "4"));
  });

  test("tries again after a read that failed", async (t) => {
    let value = "1";
    const server = await serve(t, source, { describeState: () => text(value) });
    const client = await server.client();
    const state = await followState(client, source);
    t.after(() => state.close());
    const read = client.readResource.bind(client);
    client.readResource = async () => {
      client.readResource = read;
      throw new Error("network");
    };
    value = "2";
    server.registry.stateChanged(source.id);
    await until(() => isText(state, "2"));
  });

  test("ends with the access token, and continues with a new one", async (t) => {
    let expiresAt = Math.ceil(Date.now() / 1000) + 1;
    let value = "1";
    const server = await serve(t, source, { describeState: () => text(value) }, { expiresAt: () => expiresAt });
    const client = await server.client();
    let subscriptions = 0;
    const listen = client.listen.bind(client);
    client.listen = (...args) => { subscriptions += 1; return listen(...args); };
    const state = await followState(client, source);
    t.after(() => state.close());
    expiresAt += 3600;
    await until(() => subscriptions === 2);
    value = "2";
    server.registry.stateChanged(source.id);
    await until(() => isText(state, "2"));
  });

  test("two sources on one client do not disturb each other, and an abort stops one", async (t) => {
    const other = { ...source, id: "other", stateResource: "test://other/state" };
    const values: Record<string, string> = { state: "1", other: "1" };
    const server = await serve(t, source, { describeState: () => text(values.state) });
    server.registry.registerSource(other, { describeState: () => text(values.other) });
    const client = await server.client();
    const abort = new AbortController();
    const [a, b] = [await followState(client, source, { signal: abort.signal }), await followState(client, other)];
    t.after(() => b.close());
    values.other = "2";
    server.registry.stateChanged("other");
    await until(() => isText(b, "2"));
    assert.equal(a.observation?.seq, 1);
    abort.abort();
    assert.equal(a.state, "closed");
    values.other = "3";
    server.registry.stateChanged("other");
    await until(() => isText(b, "3"));
  });
});

test("a source with live state must describe it as a resource", () => {
  const registry = new RealtimeRegistry();
  const describeState = () => text("1");
  assert.throws(() => registry.registerSource({ ...source, stateResource: undefined }, {}), /needs a stateResource/);
  assert.throws(() => registry.registerSource(socketSource, { describeState }), /needs a stateResource/);
  assert.throws(() => registry.registerSource(source, {}), /needs describeState/);
  registry.registerSource(source, { describeState });
  assert.throws(() => registry.registerSource({ ...source, id: "copy" }, { describeState }), /already uses/);
});
