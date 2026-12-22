/**
 * A person and an agent share one shell. Does each command run as its author meant it?
 *
 *   pnpm evidence:terminal-control    About a minute. Writes results/terminal-control.json
 *
 * Both are scripts, so this shows what each rule allows, not how often real people and models collide.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPty } from "../lib/pty.js";
import { now, random, sleep, spread } from "../lib/util.js";

const PROMPT = "sh> ";
const TASKS = 6;
const SEEDS = [1, 2, 3, 4, 5, 6];

interface Terminal { sincePersonTyped: number; cursorLine: string; personHasControl: boolean }
/** When the server lets the agent type. */
const rules = {
  "No rule": { needs: "nothing", allows: () => true },
  "Refuse for 1 s after a person's key": { needs: "nothing: the server decides alone", allows: (t: Terminal) => t.sincePersonTyped > 1_000 },
  "Refuse for 5 s after a person's key": { needs: "nothing: the server decides alone", allows: (t: Terminal) => t.sincePersonTyped > 5_000 },
  "Refuse unless the cursor is at an empty prompt": {
    needs: "nothing: the server decides alone, but it must know the prompt", allows: (t: Terminal) => t.cursorLine === PROMPT,
  },
  "A key takes control, until the person hands it back": {
    needs: "a message to hand control back, and the state that shows who has it", allows: (t: Terminal) => !t.personHasControl,
  },
  "The same, but the person never hands it back": { needs: "the same", allows: (t: Terminal) => !t.personHasControl, forgets: true },
};

async function share(rule: { allows: (terminal: Terminal) => boolean; forgets?: boolean }, seed: number) {
  const folder = mkdtempSync(join(tmpdir(), "terminal-control-"));
  const log = join(folder, "log");
  writeFileSync(log, "");
  let line = "";
  // The shell writes down each command that it really runs.
  const pty = openPty(["/bin/bash", "--noprofile", "--norc", "-i"], {
    cwd: folder, env: { PS1: PROMPT, HISTFILE: "/dev/null", BASH_SILENCE_DEPRECATION_WARNING: "1" },
    onOutput(bytes) { line = (line + Buffer.from(bytes).toString("latin1")).split(/\r?\n/).at(-1)!.replace(/\x1b\[[?\d;]*[a-z]/gi, ""); },
    onExit() {},
  });
  while (line !== PROMPT) await sleep(10);
  pty.write(`trap 'echo "$BASH_COMMAND" >> ${log}' DEBUG\r`);
  await sleep(200);

  const next = random(seed);
  const terminal = { typedAt: -Infinity, personHasControl: false };
  const ran = (command: string) => readFileSync(log, "utf8").split("\n").includes(command);
  let over = false;

  const person = (async () => {
    const type = async (text: string, thinkAt = -1) => {
      for (const [i, key] of [...text].entries()) {
        if (i === thinkAt) await sleep(1_500 + next() * 2_500);
        terminal.typedAt = now();
        terminal.personHasControl = true;
        pty.write(key);
        await sleep(50 + next() * 100);
      }
    };
    const results: boolean[] = [];
    for (let task = 0; task < TASKS; task += 1) {
      const kind = ["long command", "two commands", "answer"][task % 3];
      if (kind === "long command") {
        // They stop in the middle to think.
        const command = `echo person${task} --from staging --to production`;
        await type(command, 14 + Math.floor(next() * 10));
        await type("\r");
        await sleep(150);
        results.push(ran(command));
      } else if (kind === "two commands") {
        // The second needs what the first did.
        await type(`target=person${task}\r`);
        await sleep(1_000 + next() * 1_500);
        await type(`echo "$target" > got${task}\r`);
        await sleep(150);
        let got = "";
        try { got = readFileSync(join(folder, `got${task}`), "utf8").trim(); } catch { /* It did not run. */ }
        results.push(got === `person${task}`);
      } else {
        // A program asks, and nothing on the screen shows what they type.
        await type(`read -s secret; echo "$secret" > got${task}\r`);
        await sleep(1_200 + next() * 1_200);
        await type(`word${task}\r`, 3);
        await sleep(150);
        let got = "";
        try { got = readFileSync(join(folder, `got${task}`), "utf8").trim(); } catch { /* It did not run. */ }
        results.push(got === `word${task}`);
        if (got !== `word${task}`) pty.write("\x03");
      }
      if (!rule.forgets) terminal.personHasControl = false;
      await sleep(800 + next() * 1_200);
    }
    over = true;
    return results;
  })();

  const agent = (async () => {
    const results: boolean[] = [];
    const waits: number[] = [];
    let blocked = false;
    for (let n = 0; !over; n += 1) {
      await sleep(500 + next() * 1_500);
      const wanted = now();
      // Refused, it reads the screen and tries again.
      while (!over && !rule.allows({ sincePersonTyped: now() - terminal.typedAt, cursorLine: line, personHasControl: terminal.personHasControl })) await sleep(250);
      if (over) { blocked = now() - wanted > 5_000; break; }
      waits.push(now() - wanted);
      const command = `target=agent${n}`;
      pty.write(`${command}\r`);
      await sleep(150);
      results.push(ran(command));
    }
    return { results, waits, blocked };
  })();

  const [persons, agents] = await Promise.all([person, agent]);
  await pty.stop();
  rmSync(folder, { recursive: true });
  return { persons, ...agents };
}

const report = await Promise.all(Object.entries(rules).map(async ([rule, options], i) => {
  await sleep(i * 50);
  const runs = await Promise.all(SEEDS.map((seed) => share(options, seed)));
  const persons = runs.flatMap((run) => run.persons);
  const byKind = (kind: number) => persons.filter((_, n) => n % TASKS % 3 === kind).filter((ok) => !ok).length;
  const agents = runs.flatMap((run) => run.results);
  return {
    rule, needs: options.needs,
    person: { tasks: persons.length, wrong: persons.filter((ok) => !ok).length, wrongLongCommands: byKind(0), wrongPairs: byKind(1), wrongAnswers: byKind(2) },
    agent: { commands: agents.length, wrong: agents.filter((ok) => !ok).length, waitMs: spread(runs.flatMap((run) => run.waits)), blockedAtTheEnd: runs.filter((run) => run.blocked).length },
  };
}));
console.table(report.map(({ rule, person, agent }) => ({
  rule, "person wrong": `${person.wrong}/${person.tasks} (${person.wrongLongCommands} long, ${person.wrongPairs} pairs, ${person.wrongAnswers} answers)`,
  "agent wrong": `${agent.wrong}/${agent.commands}`, "agent wait p50/p95": `${agent.waitMs?.p50}/${agent.waitMs?.p95}`, blocked: agent.blockedAtTheEnd,
})));
writeFileSync(new URL("../../results/terminal-control.json", import.meta.url), `${JSON.stringify({ ranAt: new Date().toISOString().slice(0, 10), seeds: SEEDS, report }, null, 2)}\n`);
process.exit(0);
