import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { intercom, startUnseenServer, tank } from "../../realtime-host/test/unseen-server";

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
