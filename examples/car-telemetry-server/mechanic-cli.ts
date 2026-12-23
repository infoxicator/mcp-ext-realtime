/**
 * A scripted mechanic for the running demo, for when there is no API key. It is fixed rules, not a model.
 *
 *   pnpm --filter @mcp-realtime/car-telemetry-server mechanic [--drive] [--url http://localhost:3113/mcp]
 *
 * --drive  Also drives the simulated car, so that you can watch the whole demo without touching it.
 */
import { parseArgs } from "node:util";
import { connectSource, createRealtimeClientExtension, followState, listSources } from "@mcp-realtime/ext-realtime/client";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import WebSocket from "ws";
import { CAR_STATE_URI, type CarMessage } from "./src/protocol.js";
import { ScriptedDriver } from "./src/scripted-driver.js";
import { ScriptedMechanic } from "./src/scripted-mechanic.js";

const { values } = parseArgs({ options: { url: { type: "string", default: "http://localhost:3113/mcp" }, drive: { type: "boolean", default: false } } });
const client = new Client({ name: "scripted-mechanic", version: "0.1.0" }, {
  versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()],
});
await client.connect(new StreamableHTTPClientTransport(new URL(values.url)));
const followed = await followState(client, { stateResource: CAR_STATE_URI });
if (values.drive) {
  const cockpit = await connectSource(client, (await listSources(client))[0], { WebSocket: WebSocket as never });
  const driver = new ScriptedDriver((command) => cockpit.sendApp(command));
  cockpit.onApp((message) => driver.receive(message as CarMessage));
}
console.log(`Scripted mechanic (fixed rules, no model). ${values.drive ? "A script drives too." : "Open the car in the host and drive."} Ctrl-C to stop.`);

let mechanic = new ScriptedMechanic();
let second = -1;
for (;;) {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const text = (followed.observation?.content ?? []).map((block) => block.type === "text" ? block.text : "").join("\n");
  const now = Number(text.match(/Second ([\d.]+) of this drive/)?.[1] ?? NaN);
  if (Number.isNaN(now) || now === second) continue;
  if (now < second) {
    console.log("\nAnother car.");
    mechanic = new ScriptedMechanic();
  }
  second = now;
  mechanic.read(text);
  const action = mechanic.decide();
  if (!action) continue;
  const result = await client.callTool({ name: action.tool, arguments: action.arguments });
  mechanic.acted(result as never, action);
  const [said] = (result.content as Array<{ text?: string }>) ?? [];
  console.log(`[${now} s] ${"text" in action.arguments ? action.arguments.text : `${action.arguments.cause}: ${action.arguments.evidence}`}\n        ${said?.text ?? ""}`);
}
