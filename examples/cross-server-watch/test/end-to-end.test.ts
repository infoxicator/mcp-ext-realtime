/** Three real servers in their own processes, one host, and the script in the model's place. Needs ffmpeg. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runAgent } from "../src/host/agent.js";
import { Host } from "../src/host/host.js";
import { Lab, SERVERS, type Ports } from "../src/lab.js";
import { FOLLOW, question } from "../src/question.js";
import { answerOf, reportedBy } from "../src/run.js";
import { standIn } from "../src/stand-in.js";
import { HOST_KEEPS_MS, LENGTH_MS, makeScenario } from "../src/world.js";

const scenario = makeScenario("light-first", "clocks-wrong", 2);
const hosts: Host[] = [];
let lab: Lab;
let ports: Ports;
let startAt = 0;

const newHost = async (account: string, options: Partial<ConstructorParameters<typeof Host>[0]> = {}) => {
  const host = new Host({ keepMs: HOST_KEEPS_MS, consent: () => true, approve: () => true, ...options });
  hosts.push(host);
  for (const name of SERVERS) await host.connect(`http://127.0.0.1:${ports[name]}/mcp`, name === "maintenance" ? account : undefined);
  return host;
};
const call = async (host: Host, name: string, args: Record<string, unknown> = {}) => {
  const { text, images, isError } = await host.tools().find((tool) => tool.name === name)!.call(args);
  return { text, images, isError, get data() { return JSON.parse(text.split("\n")[0]!) as Record<string, any>; } };
};
const report = (revision: number, observedAt = new Date().toISOString()) => ({ category: "inspection", reason: "Test", revision, observedAt });

before(async () => {
  lab = await Lab.start();
  ports = await lab.prepare(scenario);
});
after(async () => {
  await Promise.all(hosts.map((host) => host.close()));
  lab.close();
});

test("a headless host follows three servers whose clocks disagree, and the answer and the report are right", { timeout: 60_000 }, async () => {
  const asked: string[] = [];
  const host = await newHost("alice", { consent: (question) => { asked.push(question); return true; }, approve: (tool) => { asked.push(tool); return true; } });
  const only = (server: string) => server === "press-maintenance";
  await runAgent({ model: standIn(), tools: host.tools({ only }), user: FOLLOW });
  assert.equal(asked.length, 3, "Each source needs its own consent.");
  startAt = Date.now() + 200;
  lab.begin(startAt);
  await sleep(startAt + LENGTH_MS - Date.now());

  const outcome = await runAgent({ model: standIn(), tools: host.tools({ only }), user: question() });
  assert.deepEqual(answerOf(outcome.answer), { order: scenario.expected.order, sound: scenario.expected.sound });
  assert.equal(await reportedBy(host), scenario.expected.flag);
  assert.equal(asked.length, 4, "The report needs the user's approval.");
  assert.ok(outcome.cost.images > 0, "The model saw pictures.");

  const { data } = await call(host, "list_incidents");
  assert.equal(data.incidents[0].reportedBy, "alice");
});

test("times from every server are on the host's clock, within what the host says", async () => {
  const [host] = hosts as [Host];
  const { data } = await call(host, "look_back", { source: "press-vibration", from: new Date(startAt + scenario.truth.vibrationAt! - 200).toISOString(), to: new Date(startAt + scenario.truth.vibrationAt! + 200).toISOString(), max: 40 });
  const loud = (data.parts as Array<[string, number]>).find(([, peak]) => peak > 3)!;
  const off = Date.parse(loud[0]) - startAt - scenario.truth.vibrationAt!;
  assert.ok(Math.abs(scenario.telemetry.clock.offsetMs) > 1000);
  assert.ok(Math.abs(off) <= data.plusMinusMs + 40, `${off} ms off, ±${data.plusMinusMs}`);
});

test("stopping one source deletes its data and leaves the others", async () => {
  const [host] = hosts as [Host];
  await call(host, "stop_source", { source: "press-camera" });
  const stopped = await call(host, "look_back", { source: "press-camera" });
  assert.equal(stopped.data.status, "stopped by the user");
  assert.equal(stopped.images.length, 0);
  assert.equal(stopped.data.kept, undefined);
  for (const source of ["press-microphone", "press-vibration"]) {
    const { data } = await call(host, "look_back", { source });
    assert.equal(data.status, "live");
    assert.ok(data.parts.length > 0);
  }
});

test("a refused source sends nothing, and a refused action does nothing", async () => {
  const host = await newHost("bob", { consent: (asked) => !asked.includes("Camera"), approve: () => false });
  assert.match((await call(host, "follow_source", { source: "press-camera" })).text, /refused/);
  assert.equal((await call(host, "look_back", { source: "press-camera" })).data.status, "refused by the user");
  assert.equal(host.mediaBytes, 0);
  const { revision } = (await call(host, "maintenance_log")).data;
  assert.equal((await call(host, "report_incident", report(revision))).isError, true);
  assert.equal(await reportedBy(host), "none");
});

test("a report needs the current log and fresh evidence, and belongs to who made it", async () => {
  const host = await newHost("carol");
  const { revision } = (await call(host, "maintenance_log")).data;
  const stale = await call(host, "report_incident", report(revision - 1));
  assert.equal(stale.isError, true);
  assert.equal(stale.data.revision, revision, "The refusal gives the new log.");
  assert.match((await call(host, "report_incident", report(revision, new Date(Date.now() - 120_000).toISOString()))).text, /seconds old/);
  assert.equal(await reportedBy(host), "none");

  const { incident } = (await call(host, "report_incident", report(revision))).data;
  assert.equal(incident.reportedBy, "carol");
  assert.equal((await call(host, "report_incident", report(revision))).isError, true, "One open incident for each caller.");
  assert.equal((await call(hosts[1]!, "list_incidents")).data.incidents.length, 0, "Bob cannot see Carol's.");
  assert.equal((await call(host, "withdraw_incident", { id: incident.id })).data.incident.withdrawn, true);
});
