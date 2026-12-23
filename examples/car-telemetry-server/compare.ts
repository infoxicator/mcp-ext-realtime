/**
 * The same scripted mechanic and driver find the same faults, with five ways to follow the car.
 *
 *   pnpm --filter @mcp-realtime/car-telemetry-server compare [--runs 3] [--turns 1,4,20] [--delay 80] [--out results/compare.json]
 *
 * --turns  How long the agent takes to start and finish a turn, in seconds. Each turn time and run has its own process.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { connectSource, createRealtimeClientExtension, followState, listSources } from "@mcp-realtime/ext-realtime/client";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { DelayLine, measuredTransport } from "@mcp-realtime/state-compare";
import { Client } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import WebSocket from "ws";
import { createCarServer } from "./server.js";
import { CAR_STATE_URI, READINGS_EVENT, simulatedFaults, TEST_EVENT, WARNING_EVENT, type CarMessage, type SimulatedFault } from "./src/protocol.js";
import { ScriptedDriver } from "./src/scripted-driver.js";
import { ScriptedMechanic } from "./src/scripted-mechanic.js";

const ways = {
  tool: "Tool, read in every turn",
  events: "Events for warnings and finished tests",
  stream: "Event with the state, twice a second",
  resource: "Resource subscription",
  realtime: "Realtime observations",
} as const;
type Way = keyof typeof ways;

/** Each run is real time, so this bounds the whole comparison. */
const LIMIT_S = Number(process.env.LIMIT_S ?? 170);

interface Result {
  way: Way; turn: number; fault: SimulatedFault; run: number;
  right: boolean; cause: string; seconds: number;
  /** From the driver's first, too gentle pull until the agent tells them so. Missing if it never did, or never had to. */
  correctedAfter?: number;
  /** How old the newest state was when the agent used it, in seconds. Median of its turns. */
  age: number;
}

/** The same numbers in every run with the same seed. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const textOf = ({ content }: { content?: unknown }) => (content as Array<{ text?: string }>).map(({ text }) => text ?? "").join("\n");

async function driveOnce(way: Way, turn: number, fault: SimulatedFault, run: number, roundTrip: number): Promise<Result> {
  const seed = run * 100 + simulatedFaults.indexOf(fault);
  const { registry, createServer, close, drive } = createCarServer({ fault, random: seeded(seed) });
  const running = await startRealtimeMcpServer({ name: "compare", port: 0, host: "127.0.0.1", registry, createMcpServer: createServer, onShutdown: close });
  const url = new URL(`http://127.0.0.1:${(running.httpServer.address() as { port: number }).port}/mcp`);
  const cleanups: Array<() => unknown> = [];

  // The driver is in the car, so nothing delays what they see and do.
  const driverClient = new Client({ name: "driver", version: "1" }, { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] });
  const undelayed = () => new DelayLine(() => 0);
  await driverClient.connect(measuredTransport(url, { up: undelayed(), down: undelayed() }, () => {}));
  const [source] = await listSources(driverClient);
  const cockpit = await connectSource(driverClient, source, { WebSocket: WebSocket as never });
  const driver = new ScriptedDriver((command) => cockpit.sendApp(command), seeded(seed + 7));
  cockpit.onApp((message) => driver.receive(message as CarMessage));
  cleanups.push(() => driver.close(), () => cockpit.close(), () => driverClient.close());

  // The agent is `roundTrip` away.
  const events = new EventsClientExtension();
  const agent = new Client({ name: "agent", version: "1" }, { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension(), events] });
  const line = () => new DelayLine(() => roundTrip);
  await agent.connect(measuredTransport(url, { up: line(), down: line() }, () => {}));
  cleanups.push(() => agent.close());

  const mechanic = new ScriptedMechanic();
  let newest = "";
  let wake = () => {};
  const inbox: Array<() => void> = [];
  const push = (deliver: () => void) => { inbox.push(deliver); wake(); };
  const listen = async (name: string, receive: (data: never) => void) => {
    const subscription = await events.subscribe({ name, delivery: "push" });
    cleanups.push(() => subscription.cancel());
    void (async () => { for await (const { data } of subscription) receive(data as never); })().catch(() => {});
  };
  if (way === "resource") {
    const followed = await followState(agent, { stateResource: CAR_STATE_URI });
    newest = textOf(followed.observation!);
    followed.onObservation((observation) => { newest = textOf(observation); });
    cleanups.push(() => followed.close());
  } else if (way === "realtime") {
    const connection = await connectSource(agent, source, { WebSocket: WebSocket as never });
    const down = line();
    connection.onObservation((observation) => down.pass(() => { newest = textOf(observation); }));
    cleanups.push(() => connection.close());
  } else if (way === "stream") {
    await listen(READINGS_EVENT, ({ state }: { state: string }) => { newest = state; });
  } else if (way === "events") {
    await listen(WARNING_EVENT, () => push(() => {}));
    await listen(TEST_EVENT, ({ instruction, outcome, readings }: { instruction: number; outcome: string; readings: string }) =>
      push(() => { mechanic.testFinished(instruction, outcome); mechanic.read(readings); }));
    // The first turn is the user's request.
    push(() => {});
  }

  const ages: number[] = [];
  const secondOf = (text: string) => Number(text.match(/Second ([\d.]+) of this drive/)?.[1]);
  while (!mechanic.done && drive.second < LIMIT_S) {
    if (way === "events") {
      if (!inbox.length) await Promise.race([new Promise<void>((resolve) => { wake = resolve; }), delay(1_000)]);
      if (!inbox.length) continue;
      for (const deliver of inbox.splice(0)) deliver();
      // A warning says that something happened, so the agent reads the car.
      const { content } = await agent.callTool({ name: "car_get_readings", arguments: {} });
      newest = textOf({ content });
    } else if (way === "tool") newest = textOf(await agent.callTool({ name: "car_get_readings", arguments: {} }));
    const read = newest;
    mechanic.read(read);
    // It thinks about what it had when the turn began.
    const action = mechanic.decide();
    await delay(turn * 1_000);
    if (secondOf(read)) ages.push(drive.second - secondOf(read) - turn);
    if (action) mechanic.acted(await agent.callTool({ name: action.tool, arguments: action.arguments }) as never, action);
  }
  const { finding } = drive;
  const result: Result = {
    way, turn, fault, run, right: finding?.cause === fault, cause: finding?.cause ?? "none in time",
    seconds: finding?.t ?? LIMIT_S, correctedAfter: driver.correctedAfter, age: median(ages),
  };
  await Promise.allSettled(cleanups.map(async (cleanup) => cleanup()));
  await running.close();
  return result;
}

const { values } = parseArgs({ options: {
  runs: { type: "string", default: "2" }, turns: { type: "string", default: "1,4,20" }, delay: { type: "string", default: "80" },
  ways: { type: "string", default: Object.keys(ways).join() }, out: { type: "string", default: "results/compare.json" }, worker: { type: "boolean", default: false }, run: { type: "string", default: "0" },
} });
const turns = values.turns.split(",").map(Number);
const runs = Number(values.runs);

if (values.worker) {
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  console.log = () => {};
  const jobs = (values.ways.split(",") as Way[]).flatMap((way) => simulatedFaults.map((fault) => ({ way, fault, run: Number(values.run) })));
  // Started one after another, so that they do not all work in the same moment.
  const results = await Promise.all(jobs.map(async ({ way, fault, run }, index) => {
    await delay(index * 60);
    return driveOnce(way, turns[0], fault, run, Number(values.delay));
  }));
  process.stdout.write(JSON.stringify({ results, lagMs: lag.percentile(99) / 1e6 }), () => process.exit(0));
} else {
  const script = fileURLToPath(import.meta.url);
  const parts = await Promise.all(turns.flatMap((turn) => Array.from({ length: runs }, (_, run) => ({ turn, run }))).map(async ({ turn, run }) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--import", "tsx", script, "--worker", "--turns", String(turn), "--run", String(run), "--delay", values.delay, "--ways", values.ways,
    ], { cwd: dirname(script), maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(stdout) as { results: Result[]; lagMs: number };
  }));
  const results = parts.flatMap((part) => part.results);
  for (const turn of turns) {
    console.log(`\nA turn takes ${turn} s, round trip ${values.delay} ms\n`);
    console.log(`| Way to follow the car | Right in ${LIMIT_S} s | Time to the diagnosis, median (worst) | Driver corrected after, median | Age of the readings when a turn began |\n| --- | --- | --- | --- | --- |`);
    for (const way of values.ways.split(",") as Way[]) {
      const mine = results.filter((result) => result.way === way && result.turn === turn);
      // A leak shows at idle, before the driver has to pull.
      const pulled = mine.filter(({ fault }) => fault !== "vacuum_leak");
      const corrections = pulled.flatMap(({ correctedAfter }) => correctedAfter ?? []);
      const seconds = mine.map(({ seconds }) => seconds);
      console.log(`| ${ways[way]} | ${mine.filter(({ right }) => right).length} of ${mine.length} | ${median(seconds).toFixed(0)} s (${Math.max(...seconds).toFixed(0)} s) | ${median(corrections).toFixed(1)} s (${corrections.length} of ${pulled.length}) | ${median(mine.map(({ age }) => age)).toFixed(2)} s |`);
    }
  }
  console.log(`\nTimers ran at most ${Math.max(...parts.map(({ lagMs }) => lagMs)).toFixed(0)} ms late (99th percentile, with a 10 ms resolution).`);
  const wrong = results.filter(({ right }) => !right);
  for (const { way, turn, fault, cause } of wrong) console.log(`Not right: ${fault}, ${ways[way]}, turns of ${turn} s: ${cause}`);
  const out = resolve(dirname(script), values.out);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify({ at: new Date().toISOString(), roundTripMs: Number(values.delay), runs, results }, null, 1)}\n`);
}

