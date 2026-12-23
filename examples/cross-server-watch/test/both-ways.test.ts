/** The servers as `cross-server:chat` starts them. The host's Compare needs the same state from the resource and from the connection. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { connectSource, createRealtimeClientExtension, listSources } from "@mcp-realtime/ext-realtime/client";
import { arrivalDifference, offeredWays, StateComparison } from "@mcp-realtime/state-compare";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { RTCPeerConnection } from "werift";
import WebSocket from "ws";
import { Lab, type Ports } from "../src/lab.js";
import { makeScenario } from "../src/world.js";

let lab: Lab;
let ports: Ports;

before(async () => {
  lab = await Lab.start();
  const { camera, telemetry, maintenance } = makeScenario("vibration-first", "clean", 1);
  ports = await lab.prepare({ camera: { ...camera, observations: true }, telemetry: { ...telemetry, observations: true }, maintenance });
  lab.begin(Date.now());
});
after(() => lab.close());

for (const [name, id] of [["camera", "press-camera"], ["camera", "press-microphone"], ["telemetry", "press-vibration"]] as const) {
  test(`${id} gives the same state both ways`, { timeout: 20_000 }, async () => {
    const url = `http://127.0.0.1:${ports[name]}/mcp`;
    const client = new Client({ name: "test-host", version: "1" }, { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] });
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    const source = (await listSources(client)).find((found) => found.id === id)!;
    assert.deepEqual(offeredWays(source), ["resource", "observations"]);
    const connection = await connectSource(client, source, {
      WebSocket: WebSocket as never, createPeer: (config) => new RTCPeerConnection(config as never) as never,
    });
    const comparison = await StateComparison.start({ url, source, connection });
    try {
      await sleep(4000);
      const { rows, sides } = comparison.ledger.read();
      assert.ok(rows.length >= 5 && rows.length <= 9, `${rows.length} updates in 4 seconds`);
      // The newest one can still be on its way.
      for (const row of rows.slice(1, -1)) assert.notEqual(arrivalDifference(row), undefined, `Only one way had: ${JSON.stringify(row.content).slice(0, 200)}`);
      assert.equal(sides.observations.totals.requests, 0);
      assert.ok(sides.resource.totals.requests >= 5);
    } finally {
      await comparison.close();
      await connection.close();
      await client.close();
    }
  });
}
