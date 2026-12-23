/**
 * The same incidents, delivered in every way at once, and scored against what really happened. No model takes part: see stand-in.ts.
 *
 *   pnpm cross-server:compare            one of each, about a minute
 *   pnpm cross-server:compare --full     more seeds for each, about four minutes; what README.md reports
 *   --kind <kind> --condition <condition> --seeds <n>    a part of it
 *   --save <name>                        writes results/<name>.json and .md. --full saves as "full" by itself
 *   --parallel <n>                       default 5. Fewer if the computer is busy
 *
 * An incident is run again when it failed, or when the computer was too busy for its times to mean anything. That is decided by how late the host's timers
 * were, never by the answers, and the report says how often it happened.
 */
import { fork, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { report } from "./report.js";
import type { RunResult } from "./run.js";
import type { Answer } from "./worker.js";
import { CONDITIONS, KINDS, type Condition, type Kind } from "./world.js";

const { values: args } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    full: { type: "boolean", default: false }, kind: { type: "string" }, condition: { type: "string" }, seeds: { type: "string" }, save: { type: "string" },
    parallel: { type: "string", default: "5" }, details: { type: "boolean", default: false },
  },
});
const known = <T extends string>(value: string | undefined, all: readonly T[], name: string): T | undefined => {
  if (value !== undefined && !all.includes(value as T)) throw new Error(`--${name} is one of: ${all.join(", ")}.`);
  return value as T | undefined;
};
const kind = known(args.kind, KINDS, "kind");
const condition = known(args.condition, CONDITIONS, "condition");

/** Kinds that a disturbed feed can turn into a wrong answer: both orders, a harmless one, and nothing at all. */
const DISTURBED: Kind[] = ["vibration-first", "light-first", "vibration-only", "nothing"];
const seeds = Number(args.seeds ?? 0);
const jobs: Array<[Kind, Condition, number]> = [];
for (const c of CONDITIONS) {
  if (condition && c !== condition) continue;
  const kinds = kind ? [kind] : c === "clean" ? [...KINDS] : args.full || condition ? DISTURBED : DISTURBED.slice(0, 2);
  for (const k of kinds) for (let seed = 1; seed <= (seeds || (!args.full ? 1 : c === "clean" ? 4 : 3)); seed++) jobs.push([k, c, seed]);
}

/** The host's timers may be this late, at the 99th percentile. A picture comes every 100 ms. */
const TOO_LATE_MS = 60;
const TRIES = 4;
const worker = fileURLToPath(new URL("worker.ts", import.meta.url));
const began = Date.now();
const results: RunResult[] = [];
const failed: Array<{ job: string; error: string }> = [];
const queue = jobs.map((job) => ({ job, tries: 1 }));
let repeated = 0;
console.error(`${jobs.length} incidents, ${args.parallel} at a time. Each lasts about 15 seconds.`);
await Promise.all(Array.from({ length: Math.min(Number(args.parallel), jobs.length) }, async () => {
  let child: ChildProcess | undefined;
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { job, tries } = next;
    child ??= fork(worker, [], { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const current = child;
    const { result, error } = await new Promise<Answer>((resolve) => {
      const late = setTimeout(() => done({ error: "It took more than 90 seconds." }), 90_000);
      const done = (answer: Answer) => { clearTimeout(late); current.off("message", done); current.off("exit", stopped); resolve(answer); };
      const stopped = () => done({ error: "It stopped without a result." });
      current.once("message", done);
      current.once("exit", stopped);
      current.send(job);
    });
    if (error && tries < TRIES) {
      repeated += 1;
      queue.push({ job, tries: tries + 1 });
      console.error(`${job.join("/")} again: ${error}`);
      current.kill("SIGKILL");
      child = undefined;
      continue;
    }
    if (error) {
      failed.push({ job: job.join("/"), error });
      console.error(`${job.join("/")} failed: ${error}`);
      current.kill("SIGKILL");
      child = undefined;
    } else if (result!.eventLoopP99Ms > TOO_LATE_MS && tries < TRIES) {
      repeated += 1;
      queue.push({ job, tries: tries + 1 });
      console.error(`${job.join("/")} again: timers were ${Math.round(result!.eventLoopP99Ms)} ms late`);
      continue;
    } else results.push(result!);
    console.error(`${results.length + failed.length}/${jobs.length}`);
  }
  child?.disconnect();
}));
const order = new Map(jobs.map((job, i) => [job.join("/"), i]));
results.sort((a, b) => order.get(a.scenario.id)! - order.get(b.scenario.id)!);

const text = report(results, failed, repeated);
console.log(text);
if (args.details) {
  for (const { scenario, asks, watches } of results) {
    console.log(`\n${scenario.id}  expected ${scenario.expected.order}, ${scenario.expected.sound}, ${scenario.expected.flag}`);
    for (const row of asks) console.log(`  ${row.arm.padEnd(38)} ${row.order.padEnd(16)} ${row.sound.padEnd(11)} ${row.flag.padEnd(11)} ${row.action.padEnd(12)} ${row.tookMs} ms, ${row.cost.images} images`);
    for (const row of watches) console.log(`  watch: ${row.arm.padEnd(38)} ${row.flag.padEnd(11)} ${row.action.padEnd(12)} woke ${row.wokeMs ?? "-"} report ${row.delayMs ?? "-"} wakes ${row.wakes} stale ${row.refusedStale}`);
  }
}
const save = args.save ?? (args.full ? "full" : undefined);
if (save) {
  const folder = fileURLToPath(new URL("../results/", import.meta.url));
  mkdirSync(folder, { recursive: true });
  const conditions = { date: new Date().toISOString().slice(0, 10), node: process.version, cores: cpus().length, loadAtEnd: Math.round(loadavg()[0]!), parallel: Number(args.parallel), tookS: Math.round((Date.now() - began) / 1000) };
  writeFileSync(`${folder}${save}.json`, `${JSON.stringify({ conditions, repeated, failed, results })}\n`);
  writeFileSync(`${folder}${save}.md`, `${text}\n`);
  console.error(`Saved results/${save}.json and results/${save}.md`);
}
process.exit(failed.length ? 1 : 0);
