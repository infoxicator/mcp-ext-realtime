import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { closeConnection, listSources, openSource } from "../src/client.js";
import type { Observation } from "../src/protocol.js";
import { FileRealtimeStore, MemoryRealtimeStore } from "../src/server.js";
import { connect, peerSource, serve, socketSource, text, until, upgrade } from "./helpers.js";

const profiles = [socketSource, peerSource];
const refused = /Unknown source, or no access to it/;
const refusedClose = /Unknown connection, or no access to it/;

async function openTicket(server: Awaited<ReturnType<typeof serve>>, caller?: string) {
  const opened = await openSource(await server.client(caller), { sourceId: socketSource.id, profile: "websocket" });
  assert.equal(opened.profile, "websocket");
  return opened as Extract<typeof opened, { profile: "websocket" }>;
}

for (const source of profiles) {
  describe(source.profiles[0], () => {
    test("carries observations, app messages and binary, and cleans up without realtime/close", async (t) => {
      const received: unknown[] = [];
      const server = await serve(t, source, {
        onConnect(connection) {
          connection.sendApp({ hello: "view" });
          connection.sendBinary(new Uint8Array([1, 2, 3]));
          connection.publishObservation(text("Door closed"));
        },
        onApp: (_connection, payload) => { received.push(payload); },
        onBinary: (_connection, bytes) => { received.push([...bytes]); },
      });
      const client = await server.client();
      assert.deepEqual(await listSources(client), [source]);

      const connection = await connect(client, source, { params: { room: 4 } });
      const messages: unknown[] = [];
      connection.onApp((payload) => messages.push(payload));
      connection.onBinary((bytes) => messages.push([...bytes]));
      await until(() => connection.observation);
      assert.deepEqual(messages, [{ hello: "view" }, [1, 2, 3]]);
      assert.deepEqual(connection.observation, { kind: "observation", seq: 1, content: text("Door closed") });
      assert.match(connection.connectionId, /^rt_/);
      assert.deepEqual(server.opened[0].params, { room: 4 });
      assert.equal(server.opened[0].connectionId, connection.connectionId);

      connection.sendApp({ key: "a" });
      connection.sendBinary(new Uint8Array([4, 5]));
      await until(() => received.length === 2);
      assert.deepEqual(received, [{ key: "a" }, [4, 5]]);

      await connection.close();
      await until(() => server.closed.length === 1);
      assert.equal(server.opened[0].signal.aborted, true);
      await assert.rejects(closeConnection(client, connection.connectionId), refusedClose);
      assert.equal(server.closed.length, 1);
    });

    test("ends at authorizedUntil", async (t) => {
      const authorizedUntil = new Date(Date.now() + 1_500);
      const server = await serve(t, source, { authorize: () => ({ authorizedUntil }) });
      const connection = await connect(await server.client(), source);
      assert.deepEqual(connection.authorizedUntil, authorizedUntil);
      await delay(Math.max(0, authorizedUntil.getTime() - Date.now() - 100));
      assert.equal(connection.state, "open");
      await until(() => connection.state === "closed", 1_000);
      assert.equal(connection.ended, "token_expiry");
      await until(() => server.closed.length === 1);
      assert.ok(Date.now() - authorizedUntil.getTime() < 700);
    });

    test("ends no later than the access token expires", async (t) => {
      const expiresAt = Math.ceil(Date.now() / 1000) + 1;
      const server = await serve(t, source, {
        authorize: () => ({ authorizedUntil: new Date(Date.now() + 60_000) }),
      }, { expiresAt: () => expiresAt });
      const connection = await connect(await server.client(), source);
      assert.equal(connection.authorizedUntil?.getTime(), expiresAt * 1000);
      await until(() => connection.ended === "token_expiry");
    });

    test("tells the host why it ended", async (t) => {
      const server = await serve(t, source);
      const connection = await connect(await server.client(), source);
      const states: string[] = [];
      connection.onStateChange((state) => states.push(state));
      server.opened[0].publishObservation(text("Running"));
      server.opened[0].publishObservation(text("Finished"));
      await server.opened[0].end("source_ended");
      await until(() => connection.state === "closed");
      assert.equal(connection.ended, "source_ended");
      assert.deepEqual(connection.observation?.content, text("Finished"));
      assert.deepEqual(states, ["closed"]);
    });

    test("hides a source from callers without access, exactly like one that does not exist", async (t) => {
      const server = await serve(t, source, { authorize: ({ caller }) => caller === "ada" });
      const eve = await server.client("eve");
      assert.deepEqual(await listSources(eve), []);
      const errors = await Promise.all([source, { ...source, id: "missing" }].map((target) =>
        connect(eve, target).then(() => assert.fail("opened"), (error) => ({ code: error.code, message: error.message }))));
      assert.match(errors[0].message, refused);
      assert.deepEqual(errors[0], errors[1]);
      assert.equal(server.opened.length, 0);
    });

    test("lets only the caller who opened a connection close it", async (t) => {
      const server = await serve(t, source);
      const [ada, eve] = [await server.client("ada"), await server.client("eve")];
      const connection = await connect(ada, source);
      const errors = await Promise.all([connection.connectionId, "rt_0000000000000000"].map((id) =>
        closeConnection(eve, id).then(() => assert.fail("closed"), (error) => ({ code: error.code, message: error.message }))));
      assert.match(errors[0].message, refusedClose);
      assert.deepEqual(errors[0], errors[1]);
      assert.equal(server.closed.length, 0);

      await closeConnection(ada, connection.connectionId);
      assert.equal(server.closed.length, 1);
      await until(() => connection.state === "closed");
      await assert.rejects(closeConnection(ada, connection.connectionId), refusedClose);
    });

    test("one account is one caller on every connection and after a token refresh", async (t) => {
      const server = await serve(t, source);
      const [first, second, eve] = await Promise.all(["ada/1", "ada/2", "eve"].map((token) => server.client(token)));
      const connections = [await connect(first, source), await connect(second, source)];
      await until(() => server.opened.length === 2);
      assert.deepEqual(server.opened.map(({ caller }) => caller), ["ada", "ada"]);

      const refreshed = await server.client("ada/3");
      for (const { connectionId } of connections) {
        await assert.rejects(closeConnection(eve, connectionId), refusedClose);
        await closeConnection(refreshed, connectionId);
      }
      await until(() => connections.every(({ state }) => state === "closed"));
    });

    test("two callers on one source can receive different observations", async (t) => {
      const server = await serve(t, source, {
        onConnect: (connection) => connection.publishObservation(text(`For ${connection.caller}`)),
      });
      const callers = ["ada", "eve"];
      const connections = await Promise.all(callers.map(async (caller) => connect(await server.client(caller), source)));
      const seen = connections.map((connection) => {
        const all: unknown[] = [];
        connection.onObservation(({ seq, content }) => all.push([seq, content]));
        return all;
      });
      await until(() => connections.every(({ observation }) => observation));
      server.opened.find(({ caller }) => caller === "ada")!.publishObservation(text("Only ada"));
      await until(() => connections[0].observation?.seq === 2);
      // Longer than the coalescing interval, so a leaked observation would have arrived.
      await delay(600);
      assert.deepEqual(connections.map(({ observation }) => observation?.content), [text("Only ada"), text("For eve")]);
      assert.ok(!JSON.stringify(seen[0]).includes("eve") && !JSON.stringify(seen[1]).includes("ada"));
    });

    test("closes from another instance that shares the store", async (t) => {
      const directory = await mkdtemp(path.join(tmpdir(), "realtime-store-"));
      t.after(() => rm(directory, { recursive: true, force: true }));
      const [a, b] = await Promise.all([1, 2].map(() => serve(t, source, {}, { store: new FileRealtimeStore(directory, 50) })));
      const connection = await connect(await a.client(), source);
      await assert.rejects(closeConnection(await b.client("eve"), connection.connectionId), refusedClose);
      await closeConnection(await b.client(), connection.connectionId);
      await until(() => connection.state === "closed" && a.closed.length === 1);
      assert.deepEqual(await readdir(directory), []);
    });

    test("coalesces observations to the latest, at most two a second", async (t) => {
      const server = await serve(t, source, {
        onConnect: (connection) => connection.publishObservation(text("0")),
      });
      const connection = await connect(await server.client(), source);
      const seen: Array<Observation & { at: number }> = [];
      connection.onObservation((observation) => seen.push({ ...observation, at: Date.now() }));
      for (let value = 1; value <= 60; value++) {
        server.opened[0].publishObservation(text(String(value)));
        await delay(20);
      }
      await until(() => seen.at(-1)?.content[0].type === "text" && (seen.at(-1)!.content[0] as { text: string }).text === "60");
      assert.ok(seen.length >= 3 && seen.length <= 5, `${seen.length} observations`);
      assert.deepEqual(seen.map(({ seq }) => seq), seen.map((_, index) => index + 1));
      for (let index = 1; index < seen.length; index++) assert.ok(seen[index].at - seen[index - 1].at > 400);

      server.opened[0].publishObservation(text("60"));
      await delay(600);
      assert.equal(connection.observation?.seq, seen.length, "an unchanged state is not sent again");
      assert.throws(() => server.opened[0].publishObservation([{ type: "audio", data: "", mimeType: "" } as never]));
    });
  });
}

test("a server that authenticates requests does not start without identifyCaller", async (t) => {
  await assert.rejects(serve(t, socketSource, {}, { identifyCaller: undefined }), /needs identifyCaller/);
});

test("without its own authentication, a server has one fixed caller", async (t) => {
  const before = process.env.MCP_BEARER_TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.MCP_BEARER_TOKEN;
    else process.env.MCP_BEARER_TOKEN = before;
  });
  for (const [token, caller] of [["one", "bearer"], ["two", "bearer"], ["", "anonymous"]]) {
    process.env.MCP_BEARER_TOKEN = token;
    const server = await serve(t, socketSource, {}, { authenticate: undefined, identifyCaller: undefined });
    await connect(await server.client(token || "any"), socketSource);
    await until(() => server.opened.length === 1);
    assert.equal(server.opened[0].caller, caller);
    if (token) await assert.rejects(server.client("wrong"));
  }
});

test("a ticket works once, on time, and only as a subprotocol", async (t) => {
  const server = await serve(t, socketSource);
  const opened = await openTicket(server);
  assert.ok(!opened.url.includes(opened.ticket));
  assert.equal(new URL(opened.url).pathname, "/realtime/ws");
  const lifetime = Date.parse(opened.ticketExpiresAt) - Date.now();
  assert.ok(lifetime > 25_000 && lifetime <= 30_000);

  assert.equal((await upgrade(`${opened.url}?ticket=${opened.ticket}`, ["mcp.realtime.v1"])).status, 401);
  assert.equal((await upgrade(opened.url, [`ticket.${opened.ticket}`])).status, 401);
  assert.equal((await upgrade(opened.url, ["mcp.realtime.v1", "ticket.wrong"])).status, 401);
  const first = await upgrade(opened.url, ["mcp.realtime.v1", `ticket.${opened.ticket}`]);
  assert.equal(first.protocol, "mcp.realtime.v1");
  assert.equal((await upgrade(opened.url, ["mcp.realtime.v1", `ticket.${opened.ticket}`])).status, 401);
  assert.equal(server.opened.length, 1);
  assert.equal(server.opened[0].caller, "ada");
  assert.equal(server.opened[0].connectionId, opened.connectionId);

  const cancelled = await openTicket(server);
  await closeConnection(await server.client(), cancelled.connectionId);
  assert.equal((await upgrade(cancelled.url, ["mcp.realtime.v1", `ticket.${cancelled.ticket}`])).status, 401);
});

test("an expired ticket is refused, and no server can allow more than 30 seconds", async (t) => {
  const brief = await serve(t, socketSource, {}, { ticketTtlMs: 30 });
  const opened = await openTicket(brief);
  await delay(50);
  assert.equal((await upgrade(opened.url, ["mcp.realtime.v1", `ticket.${opened.ticket}`])).status, 401);

  const long = await serve(t, socketSource, {}, { ticketTtlMs: 600_000 });
  assert.ok(Date.parse((await openTicket(long)).ticketExpiresAt) - Date.now() <= 30_000);
});

test("a ticket is refused once its authorization has run out", async (t) => {
  const server = await serve(t, socketSource, { authorize: () => ({ authorizedUntil: new Date(Date.now() + 200) }) });
  const opened = await openTicket(server);
  await delay(250);
  assert.equal((await upgrade(opened.url, ["mcp.realtime.v1", `ticket.${opened.ticket}`])).status, 401);
});

test("a ticket from one instance works once on another that shares the store", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "realtime-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const [a, b] = await Promise.all([1, 2].map(() => serve(t, socketSource, {}, { store: new FileRealtimeStore(directory, 50) })));
  const opened = await openTicket(a);
  assert.ok(!(await readdir(directory)).join().includes(opened.ticket), "tickets are not stored in the clear");

  const address = (server: typeof a) => `${server.url.replace("http", "ws")}/realtime/ws`;
  const protocols = ["mcp.realtime.v1", `ticket.${opened.ticket}`];
  const attempts = await Promise.all([a, b, a, b].map((server) => upgrade(address(server), protocols)));
  assert.equal(attempts.filter(({ protocol }) => protocol).length, 1);
  assert.equal(attempts.filter(({ status }) => status === 401).length, 3);

  const second = await openTicket(a);
  const { protocol } = await upgrade(address(b), ["mcp.realtime.v1", `ticket.${second.ticket}`]);
  assert.equal(protocol, "mcp.realtime.v1");
  const holder = b.opened.find(({ connectionId }) => connectionId === second.connectionId);
  assert.equal(holder?.caller, "ada");
  await closeConnection(await a.client(), second.connectionId);
  await until(() => holder!.signal.aborted);
});

for (const [name, create] of [
  ["memory", async () => new MemoryRealtimeStore()],
  ["file", async () => new FileRealtimeStore(await mkdtemp(path.join(tmpdir(), "realtime-store-")), 20)],
] as const) {
  test(`the ${name} store redeems once, forgets expired tickets and reports removals`, async () => {
    const store = await create();
    const record = { connectionId: "rt_aa", sourceId: "s", caller: "c", profile: "websocket" as const, params: {} };
    await store.add(record, { ticket: "one", ticketExpiresAt: Date.now() + 1_000 });
    const redeemed = await Promise.all([1, 2, 3].map(() => store.redeem("one")));
    assert.deepEqual(redeemed.filter(Boolean), [record]);

    await store.add({ ...record, connectionId: "rt_bb" }, { ticket: "two", ticketExpiresAt: Date.now() - 1 });
    assert.equal(await store.redeem("two"), undefined);
    assert.equal(await store.get("rt_bb"), undefined);
    assert.equal(await store.get("../rt_aa"), undefined);

    let removed = 0;
    store.watch("rt_aa", () => { removed += 1; });
    await store.remove("rt_aa");
    await until(() => removed === 1);
    store.watch("rt_aa", () => { removed += 1; });
    await until(() => removed === 2);
  });
}

test("an invalid message is ignored and the connection stays open", async (t) => {
  const received: unknown[] = [];
  const server = await serve(t, socketSource, { onApp: (_connection, payload) => { received.push(payload); } });
  const opened = await openTicket(server);
  const { socket } = await upgrade(opened.url, ["mcp.realtime.v1", `ticket.${opened.ticket}`]);
  const warn = mock.method(console, "warn", () => {});
  t.after(() => warn.mock.restore());
  for (const message of ["nope", '{"type":"old"}', '{"kind":"observation","seq":1,"content":[]}', '{"kind":"app","payload":7}']) {
    socket.send(message);
  }
  await until(() => received.length === 1);
  assert.deepEqual(received, [7]);
  assert.equal(warn.mock.callCount(), 3);
});

test("the server notices a WebSocket host that vanished", async (t) => {
  const server = await serve(t, socketSource);
  const [dropped, silent] = await Promise.all([openTicket(server), openTicket(server)]);
  const { socket } = await upgrade(dropped.url, ["mcp.realtime.v1", `ticket.${dropped.ticket}`]);
  socket.terminate();
  await until(() => server.closed.length === 1);

  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
  const quiet = await upgrade(silent.url, ["mcp.realtime.v1", `ticket.${silent.ticket}`]);
  // A host without a network neither answers pings nor closes.
  (quiet.socket as unknown as { _socket: { pause(): void } })._socket.pause();
  mock.timers.tick(15_000);
  assert.equal(server.closed.length, 1);
  mock.timers.tick(15_000);
  await until(() => server.closed.length === 2);
});

test("shutting down ends open connections and refuses new ones", async (t) => {
  const server = await serve(t, socketSource);
  const client = await server.client();
  const connection = await connect(client, socketSource);
  await server.registry.closeAll();
  await until(() => connection.ended === "source_ended");
  await assert.rejects(connect(client, socketSource));
});
