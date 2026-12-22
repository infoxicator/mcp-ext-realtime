/**
 * A server the host knows nothing about, for the tests and for trying the host by hand:
 *   PORT=4101 tsx test/unseen-server.ts
 */
import { fileURLToPath } from "node:url";
import { withRealtimeReference, type RealtimeReference, type RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import {
  RealtimeRegistry, startRealtimeMcpServer, type RealtimeServerConnection,
} from "@mcp-realtime/ext-realtime/server";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { MediaStreamTrack, RtpBuilder } from "werift";
import { z } from "zod";

export const tank: RealtimeSource = {
  id: "zorblax-tank-9", title: "Zorblax tank", profiles: ["websocket"], data: ["observations", "app"], stateResource: "zorblax://tank/9",
};
/** Offers its state only as a resource. */
export const gauge: RealtimeSource = {
  id: "zorblax-gauge", title: "Zorblax gauge", profiles: ["websocket"], data: ["app"], stateResource: "zorblax://gauge",
};
export const intercom: RealtimeSource = {
  id: "quorvex-intercom", title: "Quorvex intercom", profiles: ["webrtc"], data: ["observations"], stateResource: "quorvex://intercom",
  media: [{ kind: "audio", direction: "server-to-host" }, { kind: "audio", direction: "host-to-server" }],
};

function refer(text: string, reference: RealtimeReference) {
  const result: CallToolResult = { content: [{ type: "text", text }] };
  return withRealtimeReference(result, reference);
}

export async function startUnseenServer({ port = 0, name = "zorblax-lab" } = {}) {
  const registry = new RealtimeRegistry();
  const connections = new Set<RealtimeServerConnection>();
  const intercoms = new Map<RealtimeServerConnection, { heard: number; timer: NodeJS.Timeout }>();
  let brine = 40;
  const describeTank = () => [{ type: "text" as const, text: `Tank 9 of the Zorblax lab\nBrine is ${brine}%.` }];
  registry.registerSource(gauge, { describeState: describeTank });
  registry.registerSource(tank, {
    describeState: describeTank,
    onConnect(connection) { connections.add(connection); },
    onApp(connection, payload) { connection.sendApp({ echoed: payload }); },
    onClose(connection) { connections.delete(connection); },
  });
  registry.registerSource(intercom, {
    describeState: ({ caller }) => [{
      type: "text",
      text: [...intercoms].some(([connection, { heard }]) => connection.caller === caller && heard > 0) ? "The intercom hears the user." : "The intercom hears nobody.",
    }],
    onPeer(connection, peer) {
      const track = new MediaStreamTrack({ kind: "audio" });
      const packets = new RtpBuilder({ between: 20, clockRate: 48_000 });
      // An Opus frame of silence.
      const state = { heard: 0, timer: setInterval(() => track.writeRtp(packets.create(Buffer.from([0xf8, 0xff, 0xfe]))), 20) };
      intercoms.set(connection, state);
      peer.addTransceiver(track, { direction: "sendrecv" });
      peer.onTrack.subscribe((incoming) => incoming.onReceiveRtp.subscribe(() => {
        state.heard += 1;
        if (state.heard === 1) registry.stateChanged(intercom.id);
      }));
    },
    onClose(connection) {
      clearInterval(intercoms.get(connection)?.timer);
      intercoms.delete(connection);
    },
  });

  const setBrine = (percent: number) => {
    brine = percent;
    for (const { id } of [tank, gauge]) registry.stateChanged(id);
  };

  const createMcpServer = () => {
    const server = new McpServer({ name, version: "1" }, { extensions: [registry.createServerExtension()] });
    server.registerTool("visit_tank", {
      description: "Look at the tank.", inputSchema: z.object({ unit: z.string().optional() }), annotations: { readOnlyHint: true },
    }, async ({ unit }) => refer(`The tank holds ${brine}% brine.`, { sourceId: tank.id, ...(unit && { params: { unit } }) }));
    server.registerTool("set_brine", {
      description: "Set the brine level.", inputSchema: z.object({ percent: z.number().min(0).max(100) }),
    }, async ({ percent }) => {
      setBrine(percent);
      return { content: [{ type: "text", text: `Brine set to ${percent}%.` }] };
    });
    server.registerTool("call_intercom", { description: "Call the intercom.", inputSchema: z.object({}) },
      async () => refer("Ringing.", { sourceId: intercom.id }));
    server.registerTool("shut_lab", { description: "Close the lab.", inputSchema: z.object({}) }, async () => {
      for (const connection of [...connections, ...intercoms.keys()]) void connection.end("revoked");
      return { content: [{ type: "text", text: "Closed." }] };
    });
    return server;
  };
  const running = await startRealtimeMcpServer({ name, port, host: "127.0.0.1", registry, createMcpServer });
  const address = running.httpServer.address() as { port: number };
  return { ...running, connections, intercoms, setBrine, url: `http://127.0.0.1:${address.port}/mcp` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await startUnseenServer({ port: Number(process.env.PORT ?? 4101) });
