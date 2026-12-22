/**
 * One terminal, four ways to offer it, two programs written differently, one host for each way.
 *
 *   pnpm evidence:terminal            About two minutes. Writes results/terminal.json and results/terminal.md
 */
import { writeFileSync } from "node:fs";
import { Link } from "../lib/net.js";
import { now, random, sleep, spread, watchEventLoop } from "../lib/util.js";
import { designs, type Design, type HostTerminal } from "./designs.js";
import { network, shell, type Case } from "./programs.js";

const RTTS = [0, 80, 200];
/** The part that sends a lot. 20 Mbit/s down. */
const SLOW_LINK = { rtt: 80, bytesPerMs: 2_500 };
const KEYS = 60;
const LINES = 200_000;

async function until(check: () => boolean, what: string, timeout = 20_000) {
  const end = now() + timeout;
  while (!check()) {
    if (now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(2);
  }
}

/** What reached the host, as a script reads it. */
function record(terminal: HostTerminal) {
  let text = "";
  const at: Array<{ end: number; ms: number }> = [];
  let total = 0;
  terminal.onOutput((bytes) => {
    text += Buffer.from(bytes).toString("latin1");
    total += bytes.byteLength;
    at.push({ end: total, ms: now() });
  });
  return {
    text: () => text,
    clear() { text = ""; total = 0; at.length = 0; },
    /** When the first `count` bytes since `clear` were here. */
    arrived: (count: number) => at.find(({ end }) => end >= count)?.ms,
  };
}

async function start(design: Design, program: Case, rtt: number, bytesPerMs?: number) {
  const server = await design.serve(program.run);
  const link = await Link.create(server.port, rtt, bytesPerMs);
  const sshLink = server.sshPort ? await Link.create(server.sshPort, rtt, bytesPerMs) : undefined;
  const links = sshLink ? [link, sshLink] : [link];
  const opening = now();
  const terminal = await design.attach(link, sshLink);
  const seen = record(terminal);
  await until(() => seen.text().includes(program.prompt), "the prompt");
  const readyMs = now() - opening;
  const totals = () => links.map((each) => each.bytes()).reduce((sum, each) => ({
    up: sum.up + each.up, down: sum.down + each.down, requests: sum.requests + each.requests, connections: sum.connections + each.connections,
  }));
  return {
    terminal, seen, readyMs, totals, links,
    async close() {
      await terminal.close();
      await Promise.all(links.map((each) => each.close()));
      await server.close();
    },
  };
}

/** A person typing: size, keys one by one, a fast paste, the exit code. */
async function typing(design: Design, program: Case, rtt: number) {
  const run = await start(design, program, rtt);
  const { terminal, seen } = run;
  terminal.resize({ cols: 111, rows: 37 });
  await sleep(3 * rtt + 200); // Long enough for a call on a new connection, because calls may overtake each other.
  seen.clear();
  terminal.type(`${program.commands.size}\r`);
  await until(() => seen.text().endsWith(program.prompt), "the size");
  const resized = seen.text().includes("37 111");

  terminal.type(`${program.commands.echo}\r`);
  await until(() => seen.text().includes("READY\r\n"), "echo");
  await sleep(50);
  // Keys as fast as a script can send them. This also opens the connections that the later keys use.
  seen.clear();
  const paste = Array.from({ length: 1_000 }, (_, i) => String.fromCharCode(97 + (i * 7 + (i >> 5)) % 26)).join("");
  for (const key of paste) terminal.type(key);
  await until(() => seen.text().length >= paste.length, "the paste");
  const inOrder = seen.text() === paste;

  await sleep(200);
  seen.clear();
  const before = run.totals();
  const next = random(7);
  const typed: number[] = [];
  for (let i = 0; i < KEYS; i += 1) {
    typed.push(now());
    terminal.type(String.fromCharCode(97 + i % 26));
    await sleep(30 + next() * 90);
  }
  await until(() => seen.text().length >= KEYS, "the last key");
  await sleep(rtt);
  const after = run.totals();
  const echo = typed.map((ms, i) => seen.arrived(i + 1)! - ms);

  terminal.type("\x03");
  await until(() => seen.text().endsWith(program.prompt), "the prompt after Ctrl-C");
  terminal.type(`${program.commands.exit}\r`);
  await until(() => terminal.exitCode() !== undefined, "the exit code").catch(() => {});
  const exitCode = terminal.exitCode();
  await run.close();
  return {
    rtt, readyMs: Math.round(run.readyMs), resized, inOrder, exitCode, echo: spread(echo)!,
    perKey: {
      bytesUp: Math.round((after.up - before.up) / KEYS), bytesDown: Math.round((after.down - before.down) / KEYS),
      requests: Math.round((after.requests - before.requests) / KEYS * 100) / 100,
    },
  };
}

/** Much output on a limited link, and Ctrl-C while more is coming. */
async function output(design: Design, program: Case) {
  const run = await start(design, program, SLOW_LINK.rtt, SLOW_LINK.bytesPerMs);
  const { terminal, seen } = run;
  seen.clear();
  const began = now();
  const before = run.totals();
  terminal.type(`${program.commands.lines(LINES)}\r`);
  await until(() => seen.text().endsWith(program.prompt), "all lines", 60_000);
  const linesMs = now() - began;
  // The terminal of macOS sometimes prints a second \r before a \n when it has to wait, also without any network.
  const numbers = seen.text().split(/\r*\n/).filter((line) => /^\d+$/.test(line));
  const complete = numbers.length === LINES && numbers.every((line, i) => Number(line) === i + 1);
  if (!complete) {
    const wrong = numbers.findIndex((line, i) => Number(line) !== i + 1);
    console.error(`${design.name}, ${program.name}: line ${wrong + 1} of ${numbers.length} is ${numbers[wrong]}.`, JSON.stringify(seen.text().slice(0, 60)));
  }
  const received = run.totals().down - before.down;
  const size = seen.text().length;

  const stops: number[] = [];
  for (const runFor of [1_000, 1_300, 1_700]) {
    seen.clear();
    terminal.type(`${program.commands.endless}\r`);
    await sleep(runFor);
    const pressed = now();
    terminal.type("\x03");
    await until(() => seen.text().endsWith(program.prompt), "Ctrl-C", 60_000);
    stops.push(now() - pressed);
    await sleep(200);
  }
  await run.close();
  return {
    ...SLOW_LINK, complete, linesMs: Math.round(linesMs), bytesPerOutputByte: Math.round(received / size * 100) / 100,
    ctrlCMs: spread(stops)!,
  };
}

/** The connection is gone for two seconds while the program prints and the person types. */
async function outage(design: Design, program: Case) {
  const run = await start(design, program, SLOW_LINK.rtt);
  const { terminal, seen } = run;
  seen.clear();
  const ticks = 80;
  terminal.type(`${program.commands.ticks(ticks)}\r`);
  await until(() => seen.text().includes("tick 10\r\n"), "ticks");
  for (const link of run.links) link.cut();
  await sleep(2_000);
  const seenBefore = seen.text().length;
  for (const link of run.links) link.restore();
  const restored = now();
  await until(() => seen.text().length > seenBefore, "output after the outage", 60_000);
  const backMs = now() - restored;
  await until(() => seen.text().endsWith(program.prompt), "the end of the ticks", 60_000);
  const screen = seen.text().split("\x1bc").at(-1)!;
  const count = (n: number) => screen.split(`tick ${n}\r\n`).length - 1;
  const counts = Array.from({ length: ticks }, (_, i) => count(i + 1));
  const redraws = terminal.redraws();

  // Keys typed while it is down.
  terminal.type(`${program.commands.echo}\r`);
  await until(() => seen.text().includes("READY\r\n"), "echo");
  seen.clear();
  for (const link of run.links) link.cut();
  await sleep(100);
  for (const key of "0123456789") { terminal.type(key); await sleep(50); }
  for (const link of run.links) link.restore();
  await sleep(1_500);
  terminal.type("!");
  await until(() => seen.text().endsWith("!"), "a key after the outage", 60_000);
  const kept = [..."0123456789"].filter((key) => seen.text().split("READY\r\n").at(-1)!.includes(key)).length;
  await run.close();
  return {
    missing: counts.filter((n) => n === 0).length, repeated: counts.filter((n) => n > 1).length, redraws,
    backMs: Math.round(backMs), keysThatArrived: kept,
  };
}

const lag = watchEventLoop();
const jobs = designs.flatMap((design) => [shell, network].map((program) => ({ design, program })));
const only = process.argv[2];
const results = [];
for (const { design, program } of jobs.filter(({ design }) => !only || design.name.startsWith(only))) {
  results.push({ design: design.name, agreed: design.agreed, program: program.name, typing: [] as Awaited<ReturnType<typeof typing>>[], outage: undefined as unknown as { missing: number; repeated: number; redraws: number; backMs: number[]; keysThatArrived: number }, design_: design, program_: program });
}
await Promise.all(results.map(async (result, i) => {
  await sleep(i * 37);
  const [off, ...typed] = await Promise.all([
    // Four, because a client may wait a random time before it connects again.
    Promise.all([0, 1, 2, 3].map(async (n) => { await sleep(n * 90); return outage(result.design_, result.program_); })), ...RTTS.map((rtt) => typing(result.design_, result.program_, rtt)),
  ]);
  result.outage = {
    missing: Math.max(...off.map((each) => each.missing)), repeated: Math.max(...off.map((each) => each.repeated)), redraws: off[0]!.redraws,
    backMs: off.map((each) => each.backMs), keysThatArrived: Math.min(...off.map((each) => each.keysThatArrived)),
  };
  result.typing = typed;
}));
const lagWhileTyping = lag();
// One at a time, so that a flood in one test does not slow another.
const finished = [];
for (const { design_, program_, ...result } of results) {
  finished.push({ ...result, output: await output(design_, program_) });
}

const report = { ranAt: new Date().toISOString().slice(0, 10), keys: KEYS, lines: LINES, lagWhileTyping, results: finished };
const row = (cells: unknown[]) => `| ${cells.join(" | ")} |`;
const table = [
  row(["Design", "Program", ...RTTS.map((rtt) => `Echo at ${rtt} ms (p50 / p95)`), "Bytes per key, up / down", "Requests per key", "1,000 fast keys in order", "Resize", "Exit code",
    "200,000 lines", "Ctrl-C stops a flood (p50)", "After 2 s offline: lines missing / repeated", "Output again after", "Keys typed offline that arrived"]),
  row(Array(14).fill("---")),
  ...finished.map(({ design, program, typing, output, outage }) => row([
    design, program, ...typing.map(({ echo }) => `${echo.p50} / ${echo.p95}`), `${typing[1]!.perKey.bytesUp} / ${typing[1]!.perKey.bytesDown}`,
    typing[1]!.perKey.requests, typing.every((each) => each.inOrder) ? "yes" : "NO", typing.every((each) => each.resized) ? "yes" : "NO",
    typing.every((each) => each.exitCode === 7) ? "yes" : "NO", `${output.complete ? "all" : "NOT ALL"} in ${(output.linesMs / 1000).toFixed(1)} s`,
    `${Math.round(output.ctrlCMs.p50)} ms`, `${outage.missing} / ${outage.repeated}`, `${(Math.min(...outage.backMs) / 1000).toFixed(1)}–${(Math.max(...outage.backMs) / 1000).toFixed(1)} s`, `${outage.keysThatArrived} of 10`,
  ])),
].join("\n");
console.log(table);
if (!only) {
  writeFileSync(new URL("../../results/terminal.json", import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(new URL("../../results/terminal.md", import.meta.url), `${table}\n`);
}
process.exit(0);
