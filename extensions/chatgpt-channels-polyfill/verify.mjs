#!/usr/bin/env node
/**
 * Lightweight verification suite for `extensions/chatgpt-channels-polyfill/`.
 *
 * Checks:
 *  1. manifest.json MV3 validity & referenced files/icons exist
 *  2. JS syntax (`node --check`) on every script in the extension
 *  3. Unit checks on `mcp-http.js` SSE/JSON parsing & URL normalization
 *  4. Real stateless HTTP `initialize` -> `notifications/initialized` -> `realtime/list` ->
 *     `realtime/open` -> `realtime/close` round-trip against `examples/security-cam-server` on temporary port 13111
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  REALTIME_EXTENSION_ID,
  closeMcpChannel,
  discoverMcpChannels,
  normalizeMcpServerUrl,
  openMcpChannel,
  parseSseJsonRpcMessages,
} from "./mcp-http.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const TEST_PORT = Number(process.env.VERIFY_PORT ?? 13111);

function logStep(label) {
  console.log(`\n[verify] ${label}`);
}

// ===========================================================================
// 1. Validate manifest.json & referenced files
// ===========================================================================
logStep("1. Validating manifest.json and referenced assets");

const manifestPath = path.join(__dirname, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

assert.equal(manifest.manifest_version, 3, "manifest_version must be 3");
assert.ok(manifest.name && manifest.version, "name and version are required");
assert.equal(manifest.background?.service_worker, "background.js");
assert.equal(manifest.background?.type, "module");
assert.equal(manifest.action?.default_popup, "popup.html");

assert.ok(
  manifest.host_permissions?.includes("https://chatgpt.com/*"),
  "host_permissions must include https://chatgpt.com/*",
);
assert.ok(
  manifest.host_permissions?.includes("http://localhost/*"),
  "host_permissions must include http://localhost/*",
);
assert.ok(
  manifest.host_permissions?.includes("http://127.0.0.1/*"),
  "host_permissions must include http://127.0.0.1/*",
);

const mainScript = manifest.content_scripts?.find((cs) => cs.world === "MAIN" && !cs.all_frames);
const frameScript = manifest.content_scripts?.find((cs) => cs.all_frames);
const isolatedScript = manifest.content_scripts?.find((cs) => cs.world === "ISOLATED");
assert.ok(mainScript, "Must register a MAIN-world content script");
assert.equal(mainScript.run_at, "document_start", "MAIN-world hook must run at document_start");
assert.deepEqual(mainScript.js, ["page-hook.js"]);
assert.deepEqual(frameScript?.js, ["app-frame-hook.js"], "Must register a script for ChatGPT's App frames");
assert.equal(frameScript.world, "MAIN");
assert.equal(frameScript.run_at, "document_start", "The frame hook must run before the App");
assert.equal(frameScript.match_origin_as_fallback, true, "Apps can be in frames without an address of their own");
assert.ok(isolatedScript, "Must register an ISOLATED-world content script");
assert.equal(isolatedScript.run_at, "document_idle", "ISOLATED-world bridge must run at document_idle");
assert.deepEqual(isolatedScript.js, ["content-bridge.js"]);

const requiredFiles = [
  "manifest.json",
  "background.js",
  "mcp-http.js",
  "page-hook.js",
  "app-frame-hook.js",
  "content-bridge.js",
  "popup.html",
  "popup.css",
  "popup.js",
  "README.md",
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
];

for (const rel of new Set(requiredFiles)) {
  const abs = path.join(__dirname, rel);
  assert.ok(existsSync(abs), `Missing referenced file: ${rel}`);
}
console.log(`  OK: manifest.json valid, ${new Set(requiredFiles).size} referenced files present.`);

// ===========================================================================
// 2. Syntax check all JS files via `node --check`
// ===========================================================================
logStep("2. Running `node --check` on all extension scripts");

const jsFiles = [
  "background.js",
  "mcp-http.js",
  "page-hook.js",
  "app-frame-hook.js",
  "content-bridge.js",
  "popup.js",
  "verify.mjs",
];
for (const file of jsFiles) {
  execFileSync(process.execPath, ["--check", path.join(__dirname, file)], { stdio: "pipe" });
  console.log(`  OK: ${file}`);
}

// ===========================================================================
// 3. Unit tests for SSE / URL helpers in mcp-http.js
// ===========================================================================
logStep("3. Testing mcp-http.js SSE parser & URL normalization");

const sseSample = [
  "event: message",
  'data: {"jsonrpc":"2.0","id":1,"result":{"sources":[{"id":"security-cam-feed","profiles":["webrtc"]}]}}',
  "",
  "event: ping",
  ": keepalive",
  "",
].join("\r\n");

const parsedSse = parseSseJsonRpcMessages(sseSample);
assert.equal(parsedSse.length, 1);
assert.equal(parsedSse[0].id, 1);
assert.equal(parsedSse[0].result.sources[0].id, "security-cam-feed");

assert.equal(normalizeMcpServerUrl("  http://localhost:3101/mcp  "), "http://localhost:3101/mcp");
assert.throws(() => normalizeMcpServerUrl("ftp://localhost:3101/mcp"));
assert.throws(() => normalizeMcpServerUrl(""));
console.log("  OK: SSE parser and URL normalization passed.");

// ===========================================================================
// 4. Real stateless HTTP initialize -> realtime/list test vs security-cam-server
// ===========================================================================
logStep(`4. Running live stateless HTTP initialize -> realtime/list against security-cam-server (port ${TEST_PORT})`);

const builtEntry = path.join(repoRoot, "examples", "security-cam-server", "dist", "main.js");
const tsEntry = path.join(repoRoot, "examples", "security-cam-server", "main.ts");

async function waitForHealth(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return await res.json();
    } catch {
      // Wait for server startup
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`security-cam-server did not become healthy on port ${port} within ${timeoutMs}ms`);
}

let serverProc = null;
let serverLogs = "";

if (existsSync(builtEntry)) {
  serverProc = spawn(process.execPath, [builtEntry], {
    cwd: path.join(repoRoot, "examples", "security-cam-server"),
    env: { ...process.env, PORT: String(TEST_PORT), SOURCE: "sim" },
    stdio: ["ignore", "pipe", "pipe"],
  });
} else if (existsSync(tsEntry)) {
  serverProc = spawn("pnpm", ["--filter", "@mcp-realtime/security-cam-server", "dev"], {
    cwd: repoRoot,
    env: { ...process.env, PORT: String(TEST_PORT), SOURCE: "sim" },
    stdio: ["ignore", "pipe", "pipe"],
  });
} else {
  throw new Error("Could not find examples/security-cam-server entrypoint to run live test.");
}

serverProc.stdout?.on("data", (chunk) => {
  serverLogs += chunk.toString();
});
serverProc.stderr?.on("data", (chunk) => {
  serverLogs += chunk.toString();
});

try {
  const health = await waitForHealth(TEST_PORT);
  assert.equal(health.ok, true);
  assert.equal(health.name, "security-cam-server");

  const discovery = await discoverMcpChannels(`http://127.0.0.1:${TEST_PORT}/mcp`);
  assert.equal(discovery.serverInfo?.name, "security-cam-server");
  assert.ok(
    discovery.channelsExtension,
    `Server must advertise ${REALTIME_EXTENSION_ID} capability`,
  );

  const camChannel = discovery.channels.find((c) => c.id === "security-cam-front-driveway");
  assert.ok(camChannel, 'realtime/list must include "security-cam-front-driveway"');
  assert.ok(camChannel.profiles.includes("webrtc"), "the camera must support webrtc");
  assert.ok(camChannel.media?.some(({ kind }) => kind === "video"), "the camera must include video media");

  console.log(
    `  OK: Discovered ${discovery.serverInfo.name} v${discovery.serverInfo.version} (${discovery.protocolVersion}) with channel "${camChannel.id}" [${camChannel.profiles.join(", ")}].`,
  );
  const { RTCPeerConnection, useVP8 } = createRequire(path.join(repoRoot, "examples", "security-cam-server", "package.json"))("werift");
  const peer = new RTCPeerConnection({ codecs: { video: [useVP8()] }, bundlePolicy: "max-bundle" });
  try {
    peer.addTransceiver("video", { direction: "recvonly" });
    const scene = new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error("No scene arrived on the data channel.")), 10000).unref();
      peer.createDataChannel("mcp-realtime").onMessage.subscribe((data) => resolve(JSON.parse(String(data))));
    });
    await peer.setLocalDescription(await peer.createOffer());
    const serverUrl = `http://127.0.0.1:${TEST_PORT}/mcp`;
    const opened = await openMcpChannel(serverUrl, { channelId: camChannel.id, offerSdp: peer.localDescription.sdp });
    await peer.setRemoteDescription({ type: "answer", sdp: opened.answer });
    const message = await scene;
    assert.equal(message.kind, "app");
    assert.equal(message.payload.type, "scene:state");
    await closeMcpChannel(serverUrl, opened.connectionId);
    console.log(`  OK: Opened ${opened.connectionId}, received a scene and closed it.`);
  } finally {
    await peer.close();
  }
} catch (err) {
  console.error("\n[verify] Live server logs:\n" + serverLogs);
  throw err;
} finally {
  if (serverProc && !serverProc.killed) {
    serverProc.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          serverProc.kill("SIGKILL");
        } catch {}
        resolve();
      }, 2000);
      serverProc.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

console.log("\n[verify] ALL CHECKS PASSED!");
