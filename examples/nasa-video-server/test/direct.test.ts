import assert from "node:assert/strict";
import { test } from "node:test";
import { openHost, serve, until } from "@mcp-realtime/testing";
import { directViewIn } from "@mcp-realtime/video-feed/direct-client";

// Read when the server module loads. The view's address uses it, so the test replaces the origin.
process.env.DIRECT_VIEW_URL = "https://iss.example";
const { configureApp, createServer, registry } = await import("../server.js");
const clip = new URL("../../tokyo-traffic-server/archives/tokyo-expressway.webm", import.meta.url);

test("a host without realtime gets pictures and state over HTTPS", async (t) => {
  const { createServer: createHttpServer } = await import("node:http");
  const { readFile } = await import("node:fs/promises");
  const bytes = await readFile(clip);
  const files = createHttpServer((_request, response) => response.end(bytes));
  await new Promise<void>((resolve) => files.listen(0, "127.0.0.1", resolve));
  t.after(() => { files.closeAllConnections(); files.close(); });
  process.env.NASA_STREAM_URL = `http://127.0.0.1:${(files.address() as { port: number }).port}/clip.webm`;

  const server = await serve(t, { registry, createMcpServer: createServer, configureApp });
  const host = await openHost(t, `${server.url}/mcp`, "ada", false);
  const result = await host.call("connect_nasa_video", { cameraId: "custom-live" });
  const view = directViewIn(result);
  assert.equal(view?.tool, "connect_nasa_video");
  assert.ok(!JSON.stringify([result.content, result.structuredContent]).includes("/direct/"), "the model must not see the address");
  const url = view!.url.replace("https://iss.example", server.url);

  const { contents: [app] } = await host.client.readResource({ uri: "ui://nasa-video/mcp-app.html" });
  assert.deepEqual((app._meta as { ui: { csp: unknown } }).ui.csp, { connectDomains: ["https://iss.example"] });

  const states: Array<{ footage: string; notes: Array<{ text: string }> }> = [];
  const pictures: Buffer[] = [];
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(url, { signal: controller.signal });
  assert.equal(response.status, 200);
  void (async () => {
    let pending = Buffer.alloc(0);
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5 && pending.length >= 5 + pending.readUInt32BE(1)) {
        const end = 5 + pending.readUInt32BE(1);
        const payload = pending.subarray(5, end);
        if (pending[0] === 1) states.push(JSON.parse(payload.toString()));
        else pictures.push(Buffer.from(payload));
        pending = pending.subarray(end);
      }
    }
  })().catch(() => {});

  await until(() => pictures.length >= 5, "pictures");
  for (const picture of pictures) {
    assert.equal(picture.readUInt16BE(0), 0xffd8);
    assert.equal(picture.readUInt16BE(picture.length - 2), 0xffd9);
  }
  assert.equal(states[0].footage, "loading");
  assert.ok(states.some(({ footage }) => footage === "recording"));

  const note = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "feed:note", kind: "bookmark", text: "Sunrise" }),
  });
  assert.equal(note.status, 204);
  await until(() => states.at(-1)?.notes.some(({ text }) => text === "Sunrise"), "the note");

  controller.abort();
  await until(async () => (await fetch(url, { method: "POST" })).status === 404, "the feed to stop with its viewer");
  assert.equal((await fetch(`${server.url}/direct/unknown`)).status, 404);
});
