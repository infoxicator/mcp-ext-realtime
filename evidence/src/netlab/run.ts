/**
 * Runs the poor-network tests in pairs of containers. `pnpm evidence:network [task] [--runs n] [--pairs n] [--arm name] [--condition text] [--save-as name]`
 * Each pair has its own private network, so pairs share only the processor.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import type { Condition } from "./shape.js";
import { summariseNetwork, writeNetworkReport } from "./report.js";

const IMAGE = "mcp-evidence-netlab";
const root = fileURLToPath(new URL("../../", import.meta.url));
const docker = (command: string[]) => promisify(execFile)("docker", command);

// The tasks need libwebrtc, which only the image has, so ask the image what there is to run.
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const option = (name: string) => { const at = args.indexOf(`--${name}`); return at < 0 ? undefined : args.splice(at, 2)[1]; };
const runs = Number(option("runs") ?? 3);
const pairs = Number(option("pairs") ?? 5);
const [onlyArm, onlyCondition, saveAs] = [option("arm"), option("condition"), option("save-as")];

execFileSync("docker", ["build", "-q", "-t", IMAGE, `${root}netlab`], { stdio: "ignore" });
mkdirSync(`${root}.cache/netlab`, { recursive: true });
const mounts = ["-v", `${root}src:/lab/src:ro`, "-v", `${root}.cache:/lab/.cache`,
  "-v", `${root}../examples/tokyo-traffic-server/archives/shibuya-crossing.webm:/lab/footage.webm:ro`,
  "-v", `${root}../packages/ext-realtime/dist:/lab/node_modules/@mcp-realtime/ext-realtime/dist:ro`,
  "-v", `${root}../packages/ext-realtime/package.json:/lab/node_modules/@mcp-realtime/ext-realtime/package.json:ro`];
const plan = JSON.parse((await docker(["run", "--rm", ...mounts, IMAGE, "npx", "tsx", "src/netlab/plan.ts"])).stdout.trim().split("\n").at(-1)!) as
  Record<string, { arms: string[]; extraArms: string[]; seconds: number; conditions: Condition[] }>;

const chosen = args.length ? args : Object.keys(plan);
for (const name of chosen) if (!plan[name]) throw new Error(`Unknown task: ${name}. Choose from ${Object.keys(plan).join(", ")}.`);

const cpu = () => os.cpus().reduce((sum, { times }) => ({ idle: sum.idle + times.idle, all: sum.all + times.user + times.nice + times.sys + times.idle + times.irq }), { idle: 0, all: 0 });
const mine = `mcp-evidence-${process.pid}`;
const started = new Set<string>();
const cleanUp = () => {
  for (const name of [...started].reverse()) {
    try { execFileSync("docker", name.endsWith("-net") ? ["network", "rm", name] : ["rm", "-f", name], { stdio: "ignore" }); } catch { /* Already gone. */ }
    started.delete(name);
  }
};
process.on("exit", cleanUp);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));

type Job = { task: string; arm: string; condition: Condition; seed: number };
type Row = Record<string, any>;

async function pair(index: number, jobs: Job[], onRow: (row: Row) => void): Promise<void> {
  const [net, server, host] = ["net", "server", "host"].map((part) => `${mine}-${index}-${part}`) as [string, string, string];
  await docker(["network", "create", "--internal", net]);
  started.add(net);
  // Connections must not start from what an earlier one learned about the path.
  const common = ["--network", net, "--cap-add", "NET_ADMIN", "--sysctl", "net.ipv4.tcp_no_metrics_save=1", ...mounts];
  started.add(server);
  await docker(["run", "-d", "--name", server, "--network-alias", "server", ...common, IMAGE, "npx", "tsx", "src/netlab/server.ts"]);
  for (let attempt = 0; !(await docker(["logs", server])).stdout.includes("ready"); attempt += 1) {
    if (attempt > 100) throw new Error("The server container did not start");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  started.add(host);
  const child = spawn("docker", ["run", "--name", host, ...common, "-e", `JOBS=${JSON.stringify({ jobs })}`, IMAGE, "npx", "tsx", "src/netlab/host.ts"], { stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  for await (const chunk of child.stdout) {
    text += chunk;
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n")) {
      const line = text.slice(0, end);
      text = text.slice(end + 1);
      if (line.startsWith("ROW ")) onRow(JSON.parse(line.slice(4))); else if (line) console.log(line);
    }
  }
  const { stderr } = await promisify(execFile)("docker", ["logs", server]);
  if (stderr) console.log(`server ${index}: ${stderr.slice(0, 2000)}`);
}

const results = `${root}results/`;
const git = (...command: string[]) => execFileSync("git", command, { encoding: "utf8", cwd: root }).trim();
for (const task of chosen) {
  const { arms: usual, extraArms, conditions } = plan[task]!;
  const arms = onlyArm ? [...usual, ...extraArms].filter((arm) => arm === onlyArm) : usual;
  if (!arms.length) throw new Error(`${task} has no option called ${onlyArm}`);
  const rows: Row[] = [];
  const before = cpu();
  const loadBefore: number[] = [];
  const from = Date.now();
  // One repeat at a time, so that each condition is spread over the whole session and the load before each repeat is known.
  for (let seed = 1; seed <= runs; seed += 1) {
    loadBefore.push(os.loadavg()[0]!);
    // Neighbours in the list are the options of one condition. They go to different pairs, but at the same time and so under the same load.
    const jobs: Job[] = conditions.filter(({ name }) => !onlyCondition || name.includes(onlyCondition)).flatMap((condition) => arms.map((arm) => ({ task, arm, condition, seed })));
    const shares = Array.from({ length: Math.min(pairs, jobs.length) }, (_, index) => jobs.filter((_job, at) => at % pairs === index));
    await Promise.all(shares.map((share, index) => pair(index, share, (row) => {
      rows.push(row);
      if (row.error) console.log(`${row.task} / ${row.condition} / ${row.arm}: ${row.error}`);
    })));
    cleanUp();
    console.log(`${task}: repeat ${seed} of ${runs} done, load before it ${loadBefore.at(-1)!.toFixed(1)}`);
  }
  const after = cpu();
  rows.sort((a, b) => conditions.findIndex(({ name }) => name === a.condition) - conditions.findIndex(({ name }) => name === b.condition) || arms.indexOf(a.arm) - arms.indexOf(b.arm) || a.seed - b.seed);
  const name = saveAs ?? `network-${task}`;
  const round = (_key: string, value: unknown) => (typeof value === "number" ? Math.round(value * 10) / 10 : value);
  writeFileSync(`${results}${name}.json`, `${JSON.stringify({
    task, date: new Date().toISOString().slice(0, 10), commit: git("rev-parse", "--short", "HEAD"), sourceChanged: git("status", "--porcelain", "--", "src", "netlab") !== "",
    machine: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, containers: "Docker Desktop, Linux" }, runs, pairs,
    load: { macCpuBusyPercent: 100 * (1 - (after.idle - before.idle) / (after.all - before.all)), loadAverageBeforeEachRepeat: loadBefore, loadAverageAfter: os.loadavg()[0]!, minutes: (Date.now() - from) / 60_000 },
    conditions, summary: summariseNetwork(rows),
  }, round)}\n`);
  writeFileSync(`${results}${name}.runs.json.gz`, gzipSync(JSON.stringify(rows, round), { level: 9 }));
  console.log(`${task}: ${rows.length} runs in ${Math.round((Date.now() - from) / 1000)} s`);
}
writeNetworkReport(results);
process.exit(0);
