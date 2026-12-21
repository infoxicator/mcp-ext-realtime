import assert from "node:assert/strict";
import { test } from "node:test";
import type { RealtimeDataListener, RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import type { PtyMessage, PtyState } from "../../live-ops-server/src/pty-protocol";
import { LiveModelBridge, type ModelFeedEntry } from "../src/model-bridge";

test("the model sees clean terminal text, types into the PTY, and interrupts a runaway preset", async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "document", descriptor);
    else Reflect.deleteProperty(globalThis, "document");
  });

  const sends: Array<{ payload: unknown; sender?: string }> = [];
  const listeners = new Set<RealtimeDataListener>();
  const entries: ModelFeedEntry[] = [];
  const session: RealtimeConnection = {
    connectionId: "test-pty", sourceId: "ops-pty", transport: "websocket", state: "open", mediaStream: null,
    send: (payload, sender) => { sends.push({ payload, sender }); },
    onData(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emitLocal() {},
    onStateChange: () => () => {},
    onMediaStream: () => () => {},
    getStats: () => ({ messagesIn: 0, messagesOut: 0, videoFramesTransferred: 0 }),
    async close() {},
  };
  const emit = (message: PtyMessage) => {
    for (const listener of listeners) listener(message, { timestamp: Date.now(), sender: "server" });
  };
  const bridge = new LiveModelBridge({
    onEntry: (entry) => entries.push(entry),
    onStatusChange() {},
    getServers: () => [],
    callTool: async () => assert.fail("Unexpected stateless tool call"),
    openSource: async () => assert.fail("Unexpected source open"),
  });
  t.after(() => bridge.detachSession());
  bridge.attachSession(session);
  const state: PtyState = {
    type: "pty:state", running: true, pid: 123, cols: 80, rows: 24, cwd: "/tmp/example",
    exitCode: null, preset: "deploy-wizard", lastActor: "human", runId: 1,
  };
  emit(state);
  const prompt = { type: "pty:output", seq: 1, data: "\x1b[32mDeploy? [y/N]", plain: "Deploy? [y/N]", ts: 1 } as const;
  emit(prompt);
  emit(prompt); // The iframe can replay the transcript when it attaches.
  emit({ type: "pty:alert", kind: "prompt", message: "Deploy? [y/N]", runId: 1, ts: 2 });
  assert.equal(entries.at(-1)?.text, "Deploy? [y/N]");
  assert.deepEqual(sends, [{ payload: { type: "pty:sync" }, sender: "model" }]);

  const inspected = await bridge["executeTool"]({ id: "inspect", name: "realtime_inspect", arguments: {} }, new AbortController().signal);
  assert.equal(inspected.screen, "Deploy? [y/N]");
  assert.equal(inspected.state, state);
  await bridge.sendUserPrompt("answer y");
  assert.deepEqual(sends.at(-1), { payload: { type: "pty:input", data: "y\r", actor: "agent" }, sender: "model" });

  const sent = await bridge["executeTool"]({
    id: "send", name: "realtime_send", arguments: { payload: { type: "pty:input", data: "n\r", actor: "human" } },
  }, new AbortController().signal);
  assert.equal(sent.sent, true);
  assert.deepEqual(sends.at(-1), { payload: { type: "pty:input", data: "n\r", actor: "agent" }, sender: "model" });

  emit({ ...state, preset: "runaway-worker", runId: 2 });
  emit({ type: "pty:output", seq: 2, data: "RUNAWAY FAULT", plain: "RUNAWAY FAULT", ts: 3 });
  emit({ type: "pty:alert", kind: "runaway", message: "RUNAWAY FAULT", runId: 2, ts: 4 });
  assert.deepEqual(sends.at(-1), { payload: { type: "pty:signal", signal: "SIGINT", actor: "agent" }, sender: "model" });
  const context = JSON.parse((await bridge["sourceContext"]()).split("\n")[1]).pty;
  assert.equal(context.screen, "RUNAWAY FAULT");
  assert.equal(context.state.runId, 2);

  emit({ type: "pty:output", seq: 3, data: "\x1b[?1049h\x1b[H\x1b[2Jframe 1\r\nload 1", plain: "frame 1\r\nload 1", ts: 5 });
  emit({ type: "pty:output", seq: 4, data: "\x1b[1;7H2\x1b[2;6H9", plain: "29", ts: 6 });
  const redrawn = await bridge["executeTool"]({ id: "frame", name: "realtime_inspect", arguments: {} }, new AbortController().signal);
  assert.equal(redrawn.screen, "frame 2\nload 9", "the model sees the redrawn screen, not a log of updates");
});
