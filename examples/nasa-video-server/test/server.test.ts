import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { assertVideo, serve, textOf } from "@mcp-realtime/testing";
import { createServer, registry } from "../server.js";
import { describeConditions } from "../src/conditions.js";
import type { IssPosition } from "../src/protocol.js";

/** Serves a small clip, so that the test does not depend on NASA's network. */
async function serveClip(t: TestContext) {
  const clip = new URL("../../tokyo-traffic-server/archives/tokyo-expressway.webm", import.meta.url);
  const { size } = await stat(clip);
  const server = createHttpServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "video/webm", "Content-Length": size });
    createReadStream(clip).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/clip.webm`;
}

test("a feed opens from the tool result, and notes carry the station's position", async (t) => {
  const server = await serve(t, { registry, createMcpServer: createServer });
  const host = await server.host();
  delete process.env.NASA_STREAM_URL;
  t.after(() => { delete process.env.NASA_STREAM_URL; });
  for (const tool of ["connect_nasa_video", "get_nasa_snapshot"]) {
    const refused = await host.call(tool, { cameraId: "custom-live" });
    assert.equal(refused.isError, true);
    assert.match(textOf(refused), /No custom feed is configured/);
  }

  process.env.NASA_STREAM_URL = await serveClip(t);
  assert.match(textOf(await host.call("get_nasa_snapshot", { cameraId: "custom-live" })), /recorded, not live/);
  const feed = await host.follow(await host.call("connect_nasa_video", { cameraId: "custom-live" }));
  await assertVideo(feed);
  const first = await feed.observation(/recorded, not live: “Configured video feed”/);
  assert.ok(!first.includes("127.0.0.1"));

  assert.match(textOf(await host.call("add_nasa_note", { cameraId: "custom-live", kind: "flag", text: "Bright arc" })), /^Saved a flag/);
  await feed.observation(/flag on Custom Live Feed by the model: “Bright arc”/);
  assert.ok(textOf(await host.call("get_iss_telemetry")).startsWith("ISS"));
});

test("an observation does not repeat a position that has hardly changed", () => {
  const iss: IssPosition = {
    latitude: 20, longitude: -34, altitudeKm: 420, velocityKmh: 27_600, visibility: "daylight",
    countryCode: null, timezoneId: null, timestamp: 0,
  };
  const brief = (change: Partial<IssPosition>) => describeConditions({ iss: { ...iss, ...change }, crew: [], crewSource: null }, "brief");
  assert.equal(brief({}), "the ISS is near 15°N 30°W, over the ocean or an unnamed region, in daylight.");
  assert.equal(brief({ latitude: 20.4, longitude: -33.6, velocityKmh: 27_601, timestamp: 2_000 }), brief({}));
  assert.notEqual(brief({ visibility: "eclipsed" }), brief({}));
});
