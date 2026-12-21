import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import {
  createChannelsClientExtension, listChannels, openChannel, openWebSocketChannelSession, type HostChannelSession,
} from "@mcp-realtime/ext-channels/client";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { PTY_CHANNEL, ptyMessageSchema, type PtyMessage, type PtyState } from "../src/pty-protocol.js";

const url = new URL(`http://localhost:${process.env.PTY_TEST_PORT ?? 13103}/mcp`);

async function until(check: () => boolean | Promise<boolean>, description: string, detail = () => "") {
  const deadline = Date.now() + 4_000;
  do {
    if (await check()) return;
    await delay(20);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${description} ${JSON.stringify(detail())}`);
}

function processExists(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function collect(session: HostChannelSession) {
  let messages: PtyMessage[] = [];
  let transcript = { data: "", plain: "" };
  let wake: (() => void) | undefined;
  session.onData((payload, { sender }) => {
    if (sender !== "server") return;
    const message = ptyMessageSchema.parse(payload);
    messages.push(message);
    if (message.type === "pty:output") {
      transcript.data += message.data;
      transcript.plain += message.plain;
    }
    wake?.();
  });
  return {
    clear() {
      messages = [];
      transcript = { data: "", plain: "" };
    },
    // PTY reads can split anywhere, so match the joined stream instead of single chunks.
    async output(pattern: string | RegExp) {
      const find = () => typeof pattern === "string" ? transcript.data.includes(pattern) : pattern.test(transcript.data);
      await until(find, `terminal output ${pattern}`, () => transcript.data.slice(-600));
      const matched = transcript;
      transcript = { data: "", plain: "" };
      return matched;
    },
    next<T extends PtyMessage["type"]>(
      type: T, filter?: (message: Extract<PtyMessage, { type: T }>) => boolean,
    ): Promise<Extract<PtyMessage, { type: T }>> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          wake = undefined;
          reject(new Error(`Timed out waiting for ${type}: ${JSON.stringify(messages.slice(-8))}`));
        }, 4_000);
        wake = () => {
          const index = messages.findIndex((message) =>
            message.type === type && (!filter || filter(message as Extract<PtyMessage, { type: T }>)));
          if (index < 0) return;
          const message = messages.splice(index, 1)[0] as Extract<PtyMessage, { type: T }>;
          clearTimeout(timer);
          wake = undefined;
          resolve(message);
        };
        wake();
      });
    },
  };
}

function outputOf(child: ChildProcessWithoutNullStreams) {
  let result = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (chunk: string) => { result += chunk; });
  }
  return () => result;
}

test("Live Ops uses a real PTY over MCP and host-owned WS without an app", { timeout: 40_000 }, async (t) => {
  const server = spawn(process.execPath, ["--import", "tsx", "main.ts"], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, PORT: url.port, PUBLIC_URL: url.origin, MCP_BEARER_TOKEN: "", MCP_LEGACY_MODE: "" },
  });
  const serverOutput = outputOf(server);
  const closed = once(server, "close");
  t.after(async () => {
    server.kill("SIGTERM");
    await closed;
  });
  await until(() => {
    assert.equal(server.exitCode, null, serverOutput());
    return serverOutput().includes("Channel WS:");
  }, `server startup on port ${url.port}`);

  const connect = async (origin?: string) => {
    const client = new Client(
      { name: "live-pty-test", version: "1.0.0" },
      { versionNegotiation: { mode: "auto" }, extensions: [createChannelsClientExtension()] },
    );
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: origin ? { Origin: origin } : {} } }));
    t.after(() => client.close());
    return client;
  };
  const client = await connect("http://localhost:8080");
  const descriptors = await listChannels(client);
  assert.equal(descriptors[0].id, PTY_CHANNEL);
  assert.equal(descriptors[0].appUri, "ui://live-ops/mcp-app.html");
  for (const id of ["ops-telemetry", "ops-process", "ops-processes"]) {
    assert.ok(descriptors.some((descriptor) => descriptor.id === id), id);
  }
  await assert.rejects(() => connect("https://example.com"), /server denied access/);

  for (const [channelId, transport] of [["missing", "websocket"], [PTY_CHANNEL, "webrtc"]] as const) {
    await assert.rejects(openChannel(client, { channelId, transport, offerSdp: "x" }), { code: -32602 });
  }

  const session = await openWebSocketChannelSession(client, PTY_CHANNEL);
  const events = collect(session);
  const start = (preset?: PtyState["preset"]) => {
    events.clear();
    session.send({ type: "pty:start", cols: 86, rows: 26, preset });
    return events.next("pty:state", (state) => state.running);
  };
  const input = (data: string) => session.send({ type: "pty:input", data, actor: "human" });
  const waitOutput = (pattern: string | RegExp) => events.output(pattern);

  const shell = await start();
  assert.ok(shell.pid && shell.cwd);
  await access(shell.cwd + "/deploy-wizard.mjs");
  await waitOutput("live-ops:");
  input("test -t 0 && test -t 1 && printf '\\033[32mREAL_ANSI\\033[0m\\n'\r");
  const ansi = await waitOutput("\x1b[32mREAL_ANSI\x1b[0m");
  assert.match(ansi.plain, /REAL_ANSI/);
  assert.ok(!ansi.plain.includes("\x1b"));

  session.send({ type: "pty:resize", cols: 102, rows: 31 });
  await events.next("pty:state", (state) => state.cols === 102 && state.rows === 31);
  input("stty size\r");
  await waitOutput("31 102");

  input("node -e 'process.stdin.setRawMode(true); console.log(\"RAW_READY\"); process.stdin.on(\"data\", b => process.stdout.write(b))'\r");
  await waitOutput("RAW_READY\r\n");
  events.clear(); // Echoed command letters must not satisfy the keystroke waits below.
  const latencies = [];
  for (let i = 0; i < 30; i++) {
    const char = String.fromCharCode(65 + i % 26);
    const started = performance.now();
    input(char);
    await events.next("pty:output", ({ data }) => data === char);
    latencies.push(performance.now() - started);
  }
  latencies.sort((a, b) => a - b);
  const median = latencies[14];
  t.diagnostic(`30 raw WS → PTY → WS keystrokes: median ${median.toFixed(2)} ms, p95 ${latencies[28].toFixed(2)} ms`);
  assert.ok(median < 10, `Expected a sub-10 ms median, got ${median.toFixed(2)} ms`);
  session.send({ type: "pty:input", data: "/w==", encoding: "base64" });
  await events.next("pty:output", (message) => message.bytes === "/w==");

  session.send({ type: "pty:signal", signal: "SIGINT", actor: "human" });
  await waitOutput("live-ops:");
  assert.equal(processExists(shell.pid), true, "SIGINT reaches the foreground job in the shell");

  await start("deploy-wizard");
  const prompt = await events.next("pty:alert", (message) => message.kind === "prompt");
  assert.match(prompt.message, /Deploy to staging\? \[y\/N\]/);
  const screen = await client.callTool({ name: "pty_get_screen", arguments: { sessionId: session.sessionId } });
  assert.ok(!screen.isError);
  const content = screen.structuredContent as { screen: string };
  assert.match(content.screen, /Deploy to staging/);
  assert.ok(!content.screen.includes("\x1b"));
  const typed = await client.callTool({ name: "pty_send_input", arguments: { data: "y\r" } });
  assert.ok(!typed.isError);
  await waitOutput("Deployed to staging.");
  const deployed = await events.next("pty:state", (state) => state.exitCode === 0);
  assert.equal(deployed.lastActor, "agent");

  const runaway = await start("runaway-worker");
  await events.next("pty:alert", (message) => message.kind === "runaway");
  const signaled = await client.callTool({ name: "pty_send_signal", arguments: { signal: "SIGINT", sessionId: session.sessionId } });
  assert.ok(!signaled.isError);
  await waitOutput("Worker interrupted (SIGINT).");
  const stopped = await events.next("pty:state", (state) => state.exitCode === 130);
  assert.equal(stopped.lastActor, "agent");
  assert.ok(runaway.pid && !processExists(runaway.pid));

  events.clear();
  session.send({ type: "pty:restart" });
  const restarted = await events.next("pty:state", (state) => state.running);
  assert.equal(restarted.preset, runaway.preset);
  assert.notEqual(restarted.pid, runaway.pid);

  await start("live-metrics");
  await waitOutput("Live system metrics");
  session.send({ type: "pty:resize", cols: 80, rows: 25 });
  await waitOutput("80×25");
  await waitOutput("Live system metrics"); // Another frame has been drawn over the resized one.
  const monitor = await client.callTool({ name: "pty_get_screen", arguments: { sessionId: session.sessionId } });
  const frame = (monitor.structuredContent as { screen: string }).screen;
  assert.equal(frame.match(/Live system metrics/g)?.length, 1, "Redraws replace the previous frame");
  assert.match(frame, /TTY +80×25/);
  session.send({ type: "pty:signal", signal: "SIGTERM" });
  await events.next("pty:state", (state) => state.exitCode === 143);

  // The actual CLI uses the same MCP + WS channel and can run a prompt with no App resource.
  const cli = spawn(process.execPath, [
    "--import", "tsx", "src/index.ts", "--url", url.href, "--channel", PTY_CHANNEL,
    "--terminal", "--duration", "1", "--send",
    JSON.stringify({ type: "pty:start", preset: "deploy-wizard", cols: 80, rows: 24 }),
  ], { cwd: new URL("../../headless-cli/", import.meta.url) });
  const cliOutput = outputOf(cli);
  const cliClosed = once(cli, "close");
  t.after(() => { cli.kill("SIGTERM"); });
  await until(() => cliOutput().includes("Deploy to staging?"), "headless CLI prompt");
  cli.stdin.write("n\r");
  await until(() => cliOutput().includes("Deployment cancelled."), "headless CLI input");
  assert.equal((await cliClosed)[0], 0, cliOutput());

  const beforeClose = await start();
  input("sleep 120 & printf 'BACKGROUND_PID=%s\\n' $!\r");
  const childPid = Number((await waitOutput(/BACKGROUND_PID=\d+\r\n/)).data.match(/BACKGROUND_PID=(\d+)/)![1]);
  assert.ok(processExists(childPid));
  await session.close();
  await until(() => !processExists(beforeClose.pid!) && !processExists(childPid), "channel process cleanup");
  await until(() => access(beforeClose.cwd!).then(() => false, () => true), "workspace removal");

  const finalSession = await openWebSocketChannelSession(client, PTY_CHANNEL);
  const finalEvents = collect(finalSession);
  finalSession.send({ type: "pty:start", preset: "runaway-worker", cols: 80, rows: 24 });
  const final = await finalEvents.next("pty:state", (state) => state.running);
  server.kill("SIGTERM");
  assert.equal((await closed)[0], 0, serverOutput());
  assert.ok(final.pid && !processExists(final.pid));
  await assert.rejects(access(final.cwd!));
});
