import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { gauge, intercom, startUnseenServer, tank } from "../../realtime-host/test/unseen-server";

function run(t: TestContext, ...args: string[]) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts", ...args], { cwd: new URL("..", import.meta.url) });
  t.after(() => child.kill());
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = once(child, "exit").then(([code]) => code as number);
  return {
    exited,
    output: () => output,
    write: (line: string) => child.stdin.write(`${line}\n`),
    async shows(pattern: RegExp) {
      const deadline = Date.now() + 10_000;
      while (!pattern.test(output)) {
        if (Date.now() > deadline) assert.fail(`Expected ${pattern} in:\n${output}`);
        await delay(20);
      }
    },
  };
}

test("the CLI follows a tool's reference, prints live state and acts through a tool", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const cli = run(t, "--url", server.url, "--call", "visit_tank", "--args", '{"unit":"metric"}', "--yes");
  await cli.shows(/The tank holds 40% brine\.[^]*Live state \(subscribed resource\):\nTank 9 of the Zorblax lab\nBrine is 40%/);
  assert.match(cli.output(), new RegExp(`${tank.id} \\(Zorblax tank\\)`));
  cli.write('call set_brine {"percent": 12}');
  await cli.shows(/Live state \(subscribed resource\):\n.*\nBrine is 12%/);
  await cli.shows(/Brine set to 12%\./);
  cli.write("call shut_lab");
  await cli.shows(/The server ended rt_\w+: revoked\./);
  assert.equal(await cli.exited, 0);
});

test("the CLI does not connect without the user's agreement", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const cli = run(t, "--url", server.url, "--call", "visit_tank");
  assert.equal(await cli.exited, 0);
  assert.match(cli.output(), /The tank holds 40% brine\.[^]*Not connected to "Zorblax tank"/);
  assert.equal(server.connections.size, 0);
});

test("the CLI reports media and never sends any", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const cli = run(t, "--url", server.url, "--source", intercom.id);
  await cli.shows(/This client sends none[^]*Opus RTP packets=[1-9]/);
  assert.match(cli.output(), /The intercom hears nobody/);
  cli.write("quit");
  assert.equal(await cli.exited, 0);
});

test("the CLI takes live state from observations, or from a resource without a connection", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const cli = run(t, "--url", server.url, "--source", tank.id, "--state", "observations");
  await cli.shows(/Live state \(observations\):\n.*\nBrine is 40%/);
  cli.write("quit");
  const only = run(t, "--url", server.url, "--source", tank.id, "--state-only", "--state", "observations");
  await only.shows(/comes from subscribed resource, because the source does not offer observations here[^]*Brine is 40%/);
  await cli.exited;
  assert.equal(server.connections.size, 0);
  server.setBrine(41);
  await only.shows(/Brine is 41%/);
  only.write("quit");
  assert.equal(await only.exited, 0);
});

test("the CLI compares both ways from a script", async (t) => {
  const server = await startUnseenServer();
  t.after(() => server.close());
  const cli = run(t, "--url", server.url, "--source", tank.id, "--compare", "--delay", "80");
  for (const line of ["wait 0.6", 'call set_brine {"percent":50}', "wait 0.8", 'call set_brine {"percent":60}', "wait 0.8", "quit"]) cli.write(line);
  assert.equal(await cli.exited, 0);
  const output = cli.output();
  assert.match(output, /Simulated round trip: 80 ms/);
  for (const percent of [50, 60]) assert.match(output, new RegExp(`resource \\d+ ms later +Brine is ${percent}%`));
  assert.match(output, /Updates +2 +2\nRequests +2 +0\n/);
  assert.match(output, /At the end +same state +same state/);

  const one = run(t, "--url", server.url, "--source", gauge.id, "--compare");
  assert.equal(await one.exited, 1);
  assert.match(one.output(), /offers only a subscribed resource, so there is nothing to compare/);
});
