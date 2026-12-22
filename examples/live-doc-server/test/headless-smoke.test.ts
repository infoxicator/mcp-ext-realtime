import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import * as Y from "yjs";
import { createDocServer, SERVER_NAME } from "../server.js";
import { DEFAULT_DOC_ID, SOURCE_ID } from "../src/doc-protocol.js";

test("the headless CLI sends a Yjs update over a WebSocket and gets it back on port 13110", async (t) => {
  const { registry, createServer } = createDocServer();
  const server = await startRealtimeMcpServer({
    name: SERVER_NAME, host: "127.0.0.1", port: 13110, legacy: "reject", registry, createMcpServer: createServer,
  });
  t.after(() => server.close());
  const typed = new Y.Doc();
  typed.getText("content").insert(0, "Headless smoke\n");
  const update = Buffer.from(Y.encodeStateAsUpdate(typed)).toString("base64");
  const cli = fileURLToPath(new URL("../../headless-cli/", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--import", "tsx", "src/index.ts",
    "--url", "http://127.0.0.1:13110/mcp", "--source", SOURCE_ID, "--duration", "1",
    "--send", JSON.stringify({ type: "doc:yjs_update", docId: DEFAULT_DOC_ID, update }),
  ], { cwd: cli, timeout: 10_000 });
  assert.match(stdout, /"type":"doc:yjs_update"/);
  assert.match(stdout, /Headless smoke/);
});
