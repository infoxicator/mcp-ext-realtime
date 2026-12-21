import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { findChromium } from "../src/browser-engine.js";
import { APP_URI, serverMessageSchema, type BrowserState, type CommandInput, type Receipt } from "../src/protocol.js";

const root = new URL("../", import.meta.url);
const port = 13108;
const origin = `http://127.0.0.1:${port}`;
const url = `${origin}/mcp`;

async function until<T>(
  check: () => T | undefined | Promise<T | undefined>, description: string, diagnostics = () => "", timeout = 11_000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await check();
    if (value !== undefined) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${description}\n${diagnostics()}`);
}

function launch(script: string, args: string[] = [], extraEnv: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", script, ...args], {
    cwd: fileURLToPath(root), env: { ...process.env, ...extraEnv }, stdio: "pipe",
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return { child, exited, logs: () => output };
}

function processes() {
  const rows = execFileSync("ps", ["-ax", "-o", "pid=,ppid=,pgid=,command="], { encoding: "utf8" }).split("\n");
  return rows.flatMap((row) => {
    const match = row.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), command: match[4] }] : [];
  });
}

function runningBrowser(server: ChildProcessWithoutNullStreams) {
  const rows = processes();
  const chrome = rows.find(({ parent, command }) => parent === server.pid && command.includes("--user-data-dir=") && command.includes("mcp-browser-kvm-"));
  const ffmpeg = rows.find(({ parent, command }) => parent === server.pid && command.includes("image2pipe") && command.includes("libvpx"));
  return chrome && ffmpeg ? { chrome, ffmpeg } : undefined;
}

async function assertStopped(active: NonNullable<ReturnType<typeof runningBrowser>>, timeout?: number) {
  const profile = active.chrome.command.match(/mcp-browser-kvm-[\w-]+/)?.[0];
  assert.ok(profile);
  await until(() => processes().every(({ pid, group, command }) => pid !== active.ffmpeg.pid &&
    group !== active.chrome.group && !command.includes(profile)) || undefined, "Chrome and FFmpeg teardown", undefined, timeout);
}

async function call(method: string, params: Record<string, unknown>) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "MCP-Method": method,
      "MCP-Name": String(params.name ?? params.uri),
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "browser-kvm-smoke", version: "0.1.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const raw = await response.text();
  assert.ok(response.ok, raw);
  const result = JSON.parse(raw.startsWith("{") ? raw : raw.split("\n").find((line) => line.startsWith("data: "))!.slice(6));
  assert.equal(result.error, undefined, raw);
  return result.result;
}

function headless() {
  const client = launch("../headless-cli/src/index.ts", ["--url", url, "--source", "browser-kvm"]);
  const messages = () => client.logs().split("\n").flatMap((line): (BrowserState | Receipt)[] => {
    const payload = line.match(/← \(DataChannel\) (\{.*\})$/)?.[1];
    if (!payload) return [];
    const result = serverMessageSchema.safeParse(JSON.parse(payload));
    return result.success ? [result.data] : [];
  });
  const state = (predicate: (state: BrowserState) => boolean) => until(() =>
    messages().reverse().find((message): message is BrowserState => message.type === "browser:state" && predicate(message)), "browser state", client.logs);
  const packets = () => until(() => [...client.logs().matchAll(/VP8 RTP packets=(\d+), bytes=(\d+)/g)]
    .map(([, count, bytes]) => ({ count: Number(count), bytes: Number(bytes) }))
    .find(({ count, bytes }) => count > 10 && bytes > 1000), "VP8 RTP payloads", client.logs);
  let nextId = 0;
  async function send(command: CommandInput, ok = true) {
    const id = `smoke-${++nextId}`;
    client.child.stdin.write(JSON.stringify({ ...command, id }) + "\n");
    const receipt = await until(() => messages().find((message): message is Receipt =>
      message.type === "browser:action_receipt" && message.id === id), command.type, client.logs);
    assert.equal(receipt.ok, ok, JSON.stringify(receipt));
    return receipt;
  }
  return { ...client, state, packets, send };
}

test("headless Chrome streams VP8, accepts browser input and tears down on close, client crash and shutdown", { timeout: 80_000 }, async (t) => {
  assert.ok(await findChromium(), "Chrome or Chromium is required for this smoke test.");
  const server = launch("main.ts", [], { PORT: String(port), BROWSER_KVM_HOST: "127.0.0.1" });
  t.after(async () => { server.child.kill("SIGTERM"); await server.exited; });
  await until(() => server.logs().includes("MCP Stateless HTTP") || undefined, "stateless MCP server startup", server.logs);
  const opened = await call("tools/call", { name: "open_browser_kvm", arguments: {} });
  assert.equal(opened.structuredContent.sourceId, "browser-kvm");
  const resource = await call("resources/read", { uri: APP_URI });
  assert.deepEqual(resource.contents[0]._meta.ui.csp.connectDomains, []);
  assert.ok(resource.contents[0].text.includes("Remote browser viewport"));

  const client = headless();
  t.after(async () => { client.child.kill("SIGINT"); await client.exited; });
  const { connectionId } = await client.state(({ engine, title }) => engine === "chromium" && title.includes("Fieldwork Studio"));
  const active = await until(() => runningBrowser(server.child), "Chrome and FFmpeg subprocesses", server.logs);
  const rtp = await client.packets();
  const destination = `${origin}/playground?smoke=1`;
  await client.send({ type: "browser:navigate", url: destination, actor: "agent" });
  await client.state(({ url: page }) => page === destination);
  await client.send({ type: "browser:set_control", controller: "agent", actor: "agent" });
  await client.send({ type: "browser:move", x: 0.3, y: 0.35, actor: "agent" });
  await client.send({ type: "browser:click", x: 0.16, y: 0.47, actor: "human" });
  await client.state(({ controller, humanClick, agentCursor }) => controller === "human" && !!humanClick && !!agentCursor);
  await client.send({ type: "browser:key", key: "Enter", actor: "agent" }, false);
  await client.send({ type: "browser:type", text: "Jamie Smoke", submit: true, actor: "human" });

  const args = { connectionId };
  const inspected = await until(async () => {
    const result = await call("tools/call", { name: "browser_get_state", arguments: args });
    const data = result.structuredContent;
    assert.ok(data, JSON.stringify(result));
    return data.landmarks.some(({ name }: { name: string }) => name.includes("reserved for Jamie Smoke")) ? data : undefined;
  }, "submitted booking in accessibility landmarks", () => client.logs() + server.logs());
  assert.equal(inspected.url, destination);
  assert.deepEqual(inspected.viewport, { width: 960, height: 600 });
  assert.equal(inspected.controller, "human");
  assert.ok(inspected.humanClick);
  assert.ok(inspected.agentCursor);
  await client.send({ type: "browser:set_control", controller: "agent", actor: "agent" });
  const navigate = await call("tools/call", { name: "browser_navigate", arguments: { ...args, url: `${origin}/playground` } });
  assert.equal(navigate.structuredContent.ok, true);
  await client.send({ type: "browser:back", actor: "agent" });
  await client.state(({ url: page, canGoForward }) => page === destination && canGoForward);
  await client.send({ type: "browser:forward", actor: "agent" });

  client.child.kill("SIGINT");
  assert.equal(await client.exited, 0, client.logs());
  await assertStopped(active);
  t.diagnostic(`First browser received ${rtp.count} VP8 RTP packets (${rtp.bytes} bytes) before input checks.`);

  const second = headless();
  t.after(async () => { second.child.kill("SIGINT"); await second.exited; });
  const { connectionId: secondSession } = await second.state(({ engine }) => engine === "chromium");
  const secondActive = await until(() => runningBrowser(server.child), "second browser and encoder", server.logs);
  await second.packets();

  // A voice model names controls and has no pointer, so nothing is focused when it starts.
  const nothingFocused = await second.send({ type: "browser:type", text: "Lost", actor: "agent" }, false);
  assert.match(nothingFocused.error ?? "", /nothing was typed.*"Name"/);
  const wrongName = await second.send({ type: "browser:type", target: "Email", text: "Lost", actor: "agent" }, false);
  assert.match(wrongName.error ?? "", /Available: textbox "Name"/);
  const typed = await second.send({ type: "browser:type", target: "the Name field", text: "Ada", actor: "agent" });
  assert.deepEqual(typed.control, { role: "textbox", name: "Name" });
  const { agentCursor } = await second.state(({ agentCursor }) => !!agentCursor);
  assert.ok(agentCursor!.y > 255 && agentCursor!.y < 325, JSON.stringify(agentCursor));
  await second.send({ type: "browser:click", target: "Reserve room", actor: "agent" });
  const booked = await until(async () => {
    const { structuredContent } = await call("tools/call", { name: "browser_get_state", arguments: { connectionId: secondSession } });
    return structuredContent.landmarks.some(({ name }: { name: string }) => name.includes("reserved for Ada")) ? structuredContent : undefined;
  }, "agent booking by control name", second.logs);
  const button = booked.landmarks.find(({ name }: { name: string }) => name === "Reserve room");
  assert.ok(Math.abs(button.x - booked.agentClick.x) < 3 && Math.abs(button.y - booked.agentClick.y) < 3);

  const requests: string[] = [];
  const site = createServer((request, response) => {
    requests.push(request.url!);
    response.setHeader("Content-Type", "text/html");
    response.end(request.url === "/" ? `<style>* { margin: 0 } a, button, select { display: block; width: 400px; height: 60px }</style>
      <a href="/link" target="_blank">Link</a>
      <button onclick="window.open('/script')">Script</button>
      <button onclick="const tab = window.open(); tab.location = '/blank-first'">Blank first</button>
      <select onchange="location = '/picked-' + this.value"><option>Fern<option>Birch</select>` : "Opened");
  }).listen(0, "127.0.0.1");
  t.after(() => { site.closeAllConnections(); site.close(); });
  await until(() => site.address() ?? undefined, "test site");
  const home = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const visit = async () => {
    await second.send({ type: "browser:navigate", url: `${home}/` });
    await second.state(({ url: page }) => page === `${home}/`);
    await delay(300);
  };
  const latest = (path: string) => until(async () => {
    const result = await call("tools/call", { name: "browser_get_state", arguments: { connectionId: secondSession } });
    return result.structuredContent.url === home + path || undefined;
  }, `feed to show ${path}`, second.logs);
  for (const [path, y] of [["/script", 90], ["/link", 30], ["/blank-first", 150]] as const) {
    await visit();
    await second.send({ type: "browser:click", x: 50, y });
    await latest(path);
    assert.equal(requests.filter((request) => request === path).length, 1, requests.join(" "));
  }
  await visit();
  await second.send({ type: "browser:click", x: 50, y: 210 });
  await delay(300);
  await second.send({ type: "browser:click", x: 50, y: 277 });
  await latest("/picked-Birch");

  // A crashed client sends no close, so teardown relies on the peer's ICE state.
  second.child.kill("SIGKILL");
  await second.exited;
  await assertStopped(secondActive, 20_000);

  const third = headless();
  t.after(async () => { third.child.kill("SIGINT"); await third.exited; });
  await third.state(({ engine }) => engine === "chromium");
  const thirdActive = await until(() => runningBrowser(server.child), "third browser and encoder", server.logs);
  server.child.kill("SIGTERM");
  assert.equal(await server.exited, 0, server.logs());
  await assertStopped(thirdActive);
});
