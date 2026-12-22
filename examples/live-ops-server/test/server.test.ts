import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openHost, sameState, serve, textOf, until } from "@mcp-realtime/demo-state/testing";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { createOpsServer } from "../server.js";
import { THRESHOLD_EVENT, type OpsCommand, type ThresholdCrossing } from "../src/ops-protocol.js";
import type { PtyCommand } from "../src/pty-protocol.js";

async function start(t: TestContext) {
  const { registry, createServer, close } = createOpsServer();
  const running = await serve(t, { registry, createMcpServer: createServer });
  t.after(close);
  return running;
}
const failed = (result: { isError?: boolean; content?: unknown }, reason: RegExp) => {
  assert.ok(result.isError, textOf(result));
  assert.match(textOf(result), reason);
};

test("a model reads and answers its user's terminal, and nobody else sees it", async (t) => {
  const { host } = await start(t);
  const [ada, ben] = [await host("ada"), await host("ben")];
  const opened = await ada.call("open_ops_console");
  const live = await ada.follow(opened);
  assert.ok(textOf(opened).startsWith(await sameState(live, /Your terminal has not been started/)));
  const bens = await ben.follow(await ben.call("open_ops_console"));

  const command = (message: PtyCommand) => live.send(message);
  command({ type: "pty:start", preset: "deploy-wizard", cols: 80, rows: 24 });
  const asked = await sameState(live, /run 1: deploy-wizard, running\.\nIts screen:\n(.*\n)*  \| Deploy to staging\? \[y\/N\]/);
  assert.match(asked, /ada started deploy-wizard \(live view\)/);
  assert.doesNotMatch(asked, /\x1b/);

  failed(await ben.call("pty_send_input", { runId: 1, data: "y\r" }), /nothing changed\. Your terminal has not been started/i);
  failed(await ada.call("pty_send_input", { runId: 1, data: "y\r", expect: "Delete production?" }), /now reads "Deploy to staging\? \[y\/N\]"/);
  failed(await ada.call("pty_start", { preset: "shell" }), /Run 1, deploy-wizard, is still running/);
  assert.equal(live.resource.latest, asked);

  const answered = await ada.call("pty_send_input", { runId: 1, data: "y\r", expect: "Deploy to staging?" });
  assert.match(textOf(answered), /ended with exit code 0[^]*Deployed to staging\./);
  await sameState(live, /ended with exit code 0[^]*  \| Deployed to staging\.[^]*ada typed in the terminal \(tool\)/);
  failed(await ada.call("pty_send_input", { runId: 1, data: "y\r" }), /Run 1 ended/);

  assert.doesNotMatch(await ben.read("live-ops://terminal/state"), /deploy/);
  assert.deepEqual([bens.resource.texts.length, bens.observations.texts.length, bens.app.length], [1, 1, 0], "Ben gets no update about it");
});

test("the terminal works with no realtime connection", async (t) => {
  const { plainHost } = await start(t);
  const ada = await plainHost("ada");
  const state = await ada.subscribeLinked(await ada.call("open_ops_console"));
  const started = await ada.call("pty_start", { preset: "runaway-worker" });
  assert.match(textOf(started), /^Started\. Run 1, runaway-worker, running[^]*Worker started/);
  await state.until(/RUNAWAY FAULT: worker retry/);
  assert.match(textOf(await ada.call("pty_send_signal", { runId: 1, signal: "SIGINT" })), /ended with exit code 130[^]*Worker interrupted/);
  await state.until(/ended with exit code 130/);

  const shell = await ada.call("pty_start", { preset: "shell" });
  assert.match(textOf(shell), /Run 2, shell, running[^]*live-ops:/);
  failed(await ada.call("pty_send_input", { runId: 1, data: "ls\r" }), /Run 1 is over\. Your terminal is at run 2/);
  assert.match(textOf(await ada.call("pty_send_input", { runId: 2, data: "echo $((6*7))\r" })), /\n42\n/);
  const { pid } = shell.structuredContent as { pid: number };
  assert.match(textOf(await ada.call("pty_stop", { runId: 2 })), /Run 2, shell, ended/);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("the reactor's state follows steps, not every reading, and a crossing is an event", async (t) => {
  const { url, host } = await start(t);
  const events = new EventsClientExtension();
  const watcher = await openHost(t, url, { account: "cleo", realtime: false, extensions: [events] });
  const crossings: ThresholdCrossing[] = [];
  const subscription = await events.subscribe({ name: THRESHOLD_EVENT, delivery: "push" });
  t.after(() => void subscription.cancel());
  void (async () => { for await (const event of subscription) crossings.push(event.data as unknown as ThresholdCrossing); })().catch(() => {});

  const [ada, ben] = [await host("ada"), await host("ben")];
  const live = await ada.follow(await ada.call("open_ops_console", { view: "reactor" }));
  await sameState(live, /Reactor, revision 0: nominal\.\nTemperature: about 50 °C, below the 88 °C threshold/);
  const ticks = () => live.app.filter((message) => (message as { type: string }).type === "telemetry:tick").length;
  await until(() => ticks() > 20, "20 Hz telemetry");
  assert.equal(live.resource.texts.length, 1, "Normal drift is not news for a model");

  const bens = await ben.connect("ops-telemetry");
  bens.send({ type: "ops:inject_fault" } satisfies OpsCommand);
  await sameState(live, /revision 1: thermal fault[^]*ABOVE the 88 °C[^]*ben injected a thermal spike \(live view\)/);
  await until(() => crossings.length === 1, "the event");
  assert.equal(crossings[0].direction, "above");
  assert.ok(crossings[0].tempC >= 88);
  assert.match(await watcher.read(crossings[0].stateResource), /ABOVE/, "The event names the state to read");

  failed(await ada.call("ops_inject_fault"), /already has a thermal fault/);
  assert.match(textOf(await ada.call("ops_estop", { reason: "Too hot" })), /^Stopped\. Reactor, revision 2: emergency stop/);
  await sameState(live, /below the 88 °C threshold\.\nIt last went below[^]*ada stopped the reactor: "Too hot" \(tool\)/);
  await until(() => crossings.at(-1)?.direction === "below", "the second event");
  failed(await ada.call("ops_reset", { revision: 1 }), /You saw revision 1, but the reactor is at revision 2: emergency stop/);
  failed(await ada.call("job_start", { preset: "deploy-pipeline" }), /Reset it before starting a job/);
  assert.ok(!(await ada.call("ops_reset", { revision: 2 })).isError);
  await sameState(live, /revision 3: nominal/);
  assert.match(textOf(await ada.call("ops_get_telemetry")), /"rpm":\d/);
});

test("a job runs, answers and stops with tools, with or without a connection", async (t) => {
  const { host, plainHost } = await start(t);
  const [ada, ben] = [await host("ada"), await plainHost("ben")];
  const live = await ada.follow(await ada.call("open_ops_console", { view: "job" }));
  await sameState(live, /No job has run/);
  const alias = await ada.connect("ops-processes");

  const state = await ben.subscribeLinked(await ben.call("open_ops_console", { view: "job" }));
  assert.match(textOf(await ben.call("job_start", { preset: "stress-test-runaway" })), /^Job 1, stress-test-runaway: running\. Started by ben \(tool\)/);
  await sameState(live, /  \| \[stderr\] RUNAWAY/);
  await alias.observations.until(/RUNAWAY/);
  failed(await ada.call("job_start", { preset: "deploy-pipeline" }), /Job 1, stress-test-runaway, is already running/);
  await ben.call("job_send_input", { jobId: 1, text: "status?" });
  await state.until(/  \| \[stdin\] status\?/);
  failed(await ada.call("job_interrupt", { jobId: 7 }), /Job 7 is over\. Job 1/);
  assert.match(textOf(await ada.call("job_interrupt", { jobId: 1, reason: "Runaway" })), /Job 1, stress-test-runaway: interrupted, signal SIGINT/);
  await state.until(/ada interrupted the job: "Runaway" \(tool\)/);
  failed(await ada.call("job_interrupt", { jobId: 1 }), /No job is running/);
});

test("a model cannot act by claiming to be someone in a message", async (t) => {
  const { host } = await start(t);
  const live = await (await host("ada")).connect("ops-telemetry");
  live.send({ type: "ops:estop", actor: "model", reason: "Forged" });
  await live.observations.until(/ada stopped the reactor: "Forged" \(live view\)/);
});
