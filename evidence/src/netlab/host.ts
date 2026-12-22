/** Runs in the host container: does the jobs it was given, one after another, and prints one line for each. */
import dgram from "node:dgram";
import os from "node:os";
import { spread, watchEventLoop } from "../lib/util.js";
import { clock, sleep, until } from "./clock.js";
import type { Job } from "./job.js";
import { applyNetwork, clearNetwork, disableOffloads, type Condition } from "./shape.js";
import { TASKS } from "./tasks.js";

const base = "http://server:8000";
const { jobs } = JSON.parse(process.env.JOBS!) as { jobs: Array<{ task: string; arm: string; condition: Condition; seed: number }> };
disableOffloads();
clearNetwork();
process.on("unhandledRejection", () => {}); // Calls abandoned on purpose.

const busy = () => os.cpus().reduce((sum, { times }) => ({ idle: sum.idle + times.idle, all: sum.all + times.user + times.nice + times.sys + times.idle + times.irq }), { idle: 0, all: 0 });

/** Checks that both protocols get the conditions that were asked for. */
async function probe(job: Job): Promise<Record<string, unknown>> {
  await until(job.startAt);
  const socket = dgram.createSocket("udp4");
  const times: number[] = [];
  let arrived = 0;
  let inOrder = 0;
  let last = -1;
  socket.on("message", (message) => {
    arrived += 1;
    times.push(clock() - message.readDoubleBE(4));
    const sequence = message.readUInt32BE(0);
    if (sequence > last) { inOrder += 1; last = sequence; }
  });
  const sent = 1500;
  for (let k = 0; k < sent; k += 1) {
    await until(job.startAt + k * 4);
    const message = Buffer.alloc(100);
    message.writeUInt32BE(k);
    message.writeDoubleBE(clock(), 4);
    socket.send(message, 8001, "server");
  }
  await sleep(700);
  socket.close();
  const abort = new AbortController();
  const reader = (await fetch(`${base}/bulk`, { signal: abort.signal })).body!.getReader();
  const from = clock();
  let bytes = 0;
  while (clock() < from + 5000) bytes += (await reader.read()).value!.length;
  const tcpKbit = bytes * 8 / (clock() - from);
  abort.abort();
  await until(job.endAt);
  return { udpRttMs: spread(times), udpLostPercent: 100 * (1 - arrived / sent), udpOutOfOrder: arrived - inOrder, tcpKbit };
}

for (const item of jobs) {
  const cpuBefore = busy();
  // Connections from an earlier job must not help this one.
  const shapeAt = clock() + 250;
  const startAt = shapeAt + 2500;
  const seconds = item.task === "probe" ? 13 : TASKS[item.task]!.seconds;
  const job: Job = { ...item, shapeAt, startAt, endAt: startAt + seconds * 1000 };
  let row: Record<string, unknown>;
  try {
    await fetch(`${base}/job`, { method: "POST", body: JSON.stringify(job) });
    await until(shapeAt);
    const network = applyNetwork(job.condition, startAt);
    const lag = watchEventLoop();
    const measured = await (item.task === "probe" ? probe(job) : TASKS[item.task]!.host(job, `${base}/mcp`)).catch((error) => ({ error: String(error?.stack ?? error) }));
    await until(job.endAt);
    const eventLoop = lag();
    const link = network();
    const server = await (await fetch(`${base}/job`)).json() as Record<string, any>;
    const cpuAfter = busy();
    row = {
      ...measured, server, link, eventLoop, vmCpuBusyPercent: 100 * (1 - (cpuAfter.idle - cpuBefore.idle) / (cpuAfter.all - cpuBefore.all)),
      upKbit: link.bytes * 8 / (job.endAt - shapeAt), downKbit: server.link ? server.link.bytes * 8 / (job.endAt - shapeAt) : null,
    };
  } catch (error) {
    clearNetwork();
    row = { error: String((error as Error)?.stack ?? error) };
  }
  console.log(`ROW ${JSON.stringify({ task: item.task, arm: item.arm, condition: item.condition.name, seed: item.seed, ...row })}`);
  await sleep(100);
}
process.exit(0);
