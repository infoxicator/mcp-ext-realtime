import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { isReply, withoutQueries } from "../src/queries.js";
import { TerminalView, type TerminalLink, type TerminalState } from "../src/index.js";
import { SharedTerminal } from "../src/server.js";

/** A connection without a network: what one side sends, the other has at once. */
function wire(terminal: SharedTerminal, since?: number) {
  const app = new Set<(payload: unknown) => void>();
  const binary = new Set<(bytes: Uint8Array) => void>();
  const server = {
    ended: undefined as string | undefined,
    sendApp: (payload: unknown) => app.forEach((listener) => listener(JSON.parse(JSON.stringify(payload)))),
    sendBinary: (bytes: Uint8Array) => binary.forEach((listener) => listener(bytes)),
    end: async (reason: string) => { server.ended = reason; },
  };
  const connection = server as unknown as RealtimeServerConnection;
  const link: TerminalLink = {
    sendApp: (payload) => assert.ok(terminal.receive(connection, JSON.parse(JSON.stringify(payload)))),
    sendBinary: (bytes) => terminal.receiveBytes(connection, bytes),
    onApp: (listener) => { app.add(listener); return () => app.delete(listener); },
    onBinary: (listener) => { binary.add(listener); return () => binary.delete(listener); },
  };
  let shown = "";
  let missing = false;
  const states: TerminalState[] = [];
  const view = new TerminalView(link, {
    onOutput: (bytes) => { shown += Buffer.from(bytes).toString("latin1"); },
    onState: (state) => states.push(state), onMissing: () => { missing = true; },
  }, since);
  return { view, link, states, server, connection, shown: () => shown, missing: () => missing, leave: () => terminal.detach(connection) };
}

function start(options?: ConstructorParameters<typeof SharedTerminal>[1]) {
  let typed = "";
  const sizes: unknown[] = [];
  const terminal = new SharedTerminal({
    write: (bytes) => { typed += Buffer.from(bytes).toString("latin1"); }, resize: (size) => sizes.push(size),
  }, options);
  terminal.started();
  const print = (text: string) => terminal.output(Buffer.from(text, "latin1"));
  return { terminal, print, typed: () => typed, sizes };
}

test("keys, bytes and sizes pass unchanged, and a late view sees the same screen", () => {
  const { terminal, print, typed, sizes } = start();
  const first = wire(terminal);
  first.view.type("ls\r");
  first.view.type(new Uint8Array([0x03, 0xff]));
  print("one\r\n\xff");
  first.view.resize({ cols: 120, rows: 40 });
  first.view.resize({ cols: 120, rows: 40 });
  const late = wire(terminal);
  print("two");
  assert.equal(typed(), "ls\r\x03\xff");
  assert.equal(first.shown(), "one\r\n\xfftwo");
  assert.equal(late.shown(), first.shown());
  assert.equal(late.view.position, first.view.position);
  assert.deepEqual(sizes, [{ cols: 120, rows: 40 }]);
  assert.deepEqual([late.view.state?.cols, late.view.state?.rows, late.view.state?.control], [120, 40, "person"]);
  terminal.ended(3);
  assert.deepEqual([late.view.state?.running, late.view.state?.exitCode], [false, 3]);
});

test("a view continues where its last connection stopped, or learns that output is gone", () => {
  const { terminal, print } = start({ keepBytes: 10 });
  const first = wire(terminal);
  print("12345");
  first.leave();
  print("678");
  const second = wire(terminal, first.view.position);
  print("9");
  assert.equal(first.shown() + second.shown(), "123456789");
  assert.equal(second.missing(), false);
  second.leave();
  print("abcdefgh");
  print("ij");
  const third = wire(terminal, second.view.position - 5);
  assert.equal(third.missing(), true);
  assert.equal(third.shown(), "abcdefghij");
  assert.equal(third.view.position, 19);
  assert.equal(wire(terminal, 1_000).missing(), true, "A position from another terminal");
});

test("a person's key keeps the agent out until they hand control back", (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { terminal } = start({ keepControlMs: 1_000 });
  terminal.requireAgent();
  const person = wire(terminal);
  terminal.requireAgent();
  person.view.type("r");
  assert.throws(() => terminal.requireAgent(), /A person has control/);
  person.view.setControl("shared");
  terminal.requireAgent();

  person.view.type("m");
  person.leave();
  t.mock.timers.tick(900);
  assert.throws(() => terminal.requireAgent(), "A short outage changes nothing");
  const back = wire(terminal, person.view.position);
  t.mock.timers.tick(5_000);
  assert.throws(() => terminal.requireAgent());
  back.leave();
  t.mock.timers.tick(1_100);
  terminal.requireAgent();
});

test("only one view answers a program's question, an answer is not typing, and old questions are not asked again", () => {
  for (const reply of ["\x1b[?1;2c", "\x1b[24;80R", "\x1b[>0;276;0c", "\x1b]11;rgb:0c0c/1313/1c1c\x07", "\x1bP>|xterm\x1b\\", "\x1b[0n\x1b[?2026;2$y"]) {
    assert.ok(isReply(Buffer.from(reply)), JSON.stringify(reply));
  }
  for (const key of ["\x1b", "\x1b[A", "\x1b[1;5C", "\x1bOP", "\x1b[3~", "c", "\x1b[200~x\x1b[201~", "\x1b[?1;2cq"]) assert.ok(!isReply(Buffer.from(key)), JSON.stringify(key));
  assert.equal(Buffer.from(withoutQueries(Buffer.from("a\x1b[cb\x1b[6n\x1b[32mc\x1b]11;?\x07"))).toString(), `a\0\0\0b\0\0\0\0\x1b[32mc${"\0".repeat(7)}`);

  const { terminal, print, typed } = start();
  const first = wire(terminal);
  const second = wire(terminal);
  first.view.type("\x1b[?1;2c");
  second.view.type("\x1b[?6c");
  assert.equal(typed(), "\x1b[?1;2c");
  assert.equal(terminal.state.control, "shared");
  second.view.type("x");
  first.view.type("\x1b[?1;2c");
  second.view.type("\x1b[?6c");
  assert.equal(typed(), "\x1b[?1;2cx\x1b[?6c");
  print("\x1b[6n");
  assert.equal(first.shown(), "\x1b[6n");
  assert.equal(wire(terminal).shown(), "\0\0\0\0");
});

test("a view that shows nothing makes the server wait, and one that never does is ended", async (t: TestContext) => {
  const { terminal, print } = start();
  const view = wire(terminal);
  const block = "x".repeat(50_000);
  for (let i = 0; i < 20; i += 1) print(block);
  assert.equal(terminal.busy, false, "This view says what it received");
  assert.equal(terminal.receive(view.connection, { type: "terminal/received", position: 9e9 }), true);

  const other = { sendApp() {}, sendBinary() {}, ended: "", end: async (reason: string) => { other.ended = reason; } };
  const slow = other as unknown as RealtimeServerConnection;
  terminal.receive(slow, { type: "terminal/attach" });
  for (let i = 0; i < 6; i += 1) print(block);
  assert.equal(terminal.busy, true);
  setTimeout(() => terminal.receive(slow, { type: "terminal/received", position: view.view.position }), 30);
  await terminal.drained();
  assert.equal(other.ended, "");

  let now = Date.now();
  t.mock.method(Date, "now", () => now += 3_000);
  for (let i = 0; i < 6; i += 1) print(block);
  await terminal.drained();
  assert.equal(other.ended, "source_ended");
  assert.equal(view.server.ended, undefined);
});

test("a view without listeners still knows the state", () => {
  const { terminal } = start();
  const wired = wire(terminal);
  const view = new TerminalView({ ...wired.link }, { onOutput() {} });
  terminal.ended(7);
  assert.equal(view.state?.exitCode, 7);
});
