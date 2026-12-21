import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createServer, registry, SERVER_NAME } from "../server.js";
import { SOURCE_ID } from "../src/doc-protocol.js";

test("the headless CLI negotiates a WebSocket and receives a Yjs delta and Agent cursor on port 13110", async (t) => {
  const server = await startRealtimeMcpServer({
    name: SERVER_NAME, host: "127.0.0.1", port: 13110, legacy: "reject", registry, createMcpServer: createServer,
  });
  t.after(() => server.close());
  const cli = fileURLToPath(new URL("../../headless-cli/", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--import", "tsx", "src/index.ts",
    "--url", "http://127.0.0.1:13110/mcp", "--source", SOURCE_ID, "--duration", "1",
    "--send", JSON.stringify({ type: "doc:insert", offset: 0, text: "Headless smoke\n" }),
  ], { cwd: cli, timeout: 10_000 });
  assert.match(stdout, /Connected! connectionId=/);
  assert.match(stdout, /←.*"type":"doc:yjs_update"/);
  assert.match(stdout, /←.*"type":"doc:presence".*"actor":"agent".*"selectedText":"Headless smoke\\n"/);
});
