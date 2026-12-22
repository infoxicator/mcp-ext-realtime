import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { REALTIME_API } from "./realtime-adapter.js";
import { runAlert, summariseAlert } from "./tasks/alert.js";
import { runListening, summariseListening } from "./tasks/listening.js";
import { runLiveState, summariseLiveState } from "./tasks/live-state.js";
import { runSharedControl, summariseSharedControl } from "./tasks/shared-control.js";
import { runWatching, summariseWatching } from "./tasks/watching.js";
import { spread } from "./lib/util.js";
import { writeReport } from "./report.js";

const tasks = {
  watching: { runs: 3, run: runWatching, summarise: summariseWatching },
  "shared-control": { runs: 5, run: runSharedControl, summarise: summariseSharedControl },
  "live-state": { runs: 5, run: runLiveState, summarise: summariseLiveState },
  listening: { runs: 5, run: runListening, summarise: summariseListening },
  alert: { runs: 5, run: runAlert, summarise: summariseAlert },
} as const;

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const flag = args.indexOf("--runs");
const override = flag >= 0 ? Number(args.splice(flag, 2)[1]) : undefined;
if (override !== undefined && !(Number.isInteger(override) && override > 0)) throw new Error("--runs needs a whole number above 0");
const chosen = args.length ? args : Object.keys(tasks);
const unknown = chosen.filter((name) => !(name in tasks));
if (unknown.length) throw new Error(`Unknown task: ${unknown.join(", ")}. Choose from ${Object.keys(tasks).join(", ")}.`);

const results = fileURLToPath(new URL("../results/", import.meta.url));
mkdirSync(results, { recursive: true });
const git = (...command: string[]) => execFileSync("git", command, { encoding: "utf8", cwd: results }).trim();

/** How busy the whole machine was between two readings, this test included. */
function watchLoad() {
  const read = () => os.cpus().reduce((sum, { times }) => ({
    idle: sum.idle + times.idle, all: sum.all + times.user + times.nice + times.sys + times.idle + times.irq,
  }), { idle: 0, all: 0 });
  const before = read();
  const loadBefore = os.loadavg()[0]!;
  return () => {
    const after = read();
    const busy = 100 * (1 - (after.idle - before.idle) / (after.all - before.all));
    return { cpuBusyPercent: Math.round(busy), loadAverageBefore: loadBefore, loadAverageAfter: os.loadavg()[0]!, cores: os.cpus().length };
  };
}

// One task and one repeat at a time, so that timing tests never compete with each other.
for (const name of chosen as Array<keyof typeof tasks>) {
  const task = tasks[name];
  const count = override ?? task.runs;
  const runs = [];
  for (let seed = 1; seed <= count; seed += 1) {
    const started = Date.now();
    const load = watchLoad();
    const run = await task.run(seed);
    runs.push({ load: load(), ...run });
    console.log(`${name}: run ${seed} of ${count} finished in ${Math.round((Date.now() - started) / 1000)} s`);
  }
  const rounded = (value: unknown) => JSON.stringify(value, (_key, item) => (typeof item === "number" ? Math.round(item * 100) / 100 : item));
  writeFileSync(`${results}${name}.json`, `${rounded({
    task: name, date: new Date().toISOString().slice(0, 10), commit: git("rev-parse", "--short", "HEAD"),
    sourceChanged: git("status", "--porcelain", "--", "../src") !== "", realtimeApi: REALTIME_API,
    machine: { platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model, node: process.version },
    conditions: runs.map(({ load, eventLoop }) => ({ load, eventLoop })), summary: task.summarise(runs as never),
  })}\n`);
  // Every measurement, for anyone who wants to summarise them differently. The delays computed for a model that
  // takes turns are ten readers' worth for each arm, so only their spread is kept.
  const raw = JSON.parse(rounded(runs), (key, item) => (key === "model" ? item.map(({ delays, ...turn }: { delays: number[] }) => ({ ...turn, delayMs: spread(delays) })) : item));
  writeFileSync(`${results}${name}.runs.json.gz`, gzipSync(JSON.stringify(raw), { level: 9 }));
}
writeReport(results);
console.log(`Results are in ${results}`);
process.exit(0);
