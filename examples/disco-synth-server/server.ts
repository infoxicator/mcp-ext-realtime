import { readFile } from "node:fs/promises";
import { act, done, opened, type Actor } from "@mcp-realtime/demo-state";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { DiscoEngine } from "./src/engine.js";
import {
  applyPatchInput, clientMessage, commandToPatch, describeInvalidCommand, RESOURCE_URI, SOURCE_ID, STATE_URI, STUDIO_TITLE,
} from "./src/protocol.js";

export const SERVER_NAME = "disco-synth-server";
const htmlPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);
const source = {
  id: SOURCE_ID,
  title: STUDIO_TITLE,
  description: "A shared four-bar groove: chords, stems, effects, what is queued and who changed what. The App plays it with Web Audio.",
  stateResource: STATE_URI,
};

export function createStudio() {
  const registry = new RealtimeRegistry();
  const engine = new DiscoEngine(() => registry.stateChanged(SOURCE_ID));

  registry.registerSource({ ...source, profiles: ["websocket"], data: ["observations", "app"] }, {
    describeState: () => [{ type: "text", text: engine.describe() }],
    onConnect: (connection) => engine.connect(connection.connectionId, (message) => connection.sendApp(message)),
    onClose: ({ connectionId }) => engine.disconnect(connectionId),
    onApp: (connection, payload) => {
      const parsed = clientMessage.safeParse(payload);
      if (!parsed.success) {
        connection.sendApp({ type: "synth:error", message: `Invalid studio command. ${describeInvalidCommand(parsed.error)}` });
        return;
      }
      if (parsed.data.type === "synth:sync") {
        engine.sync(connection.connectionId, parsed.data.clientTime);
        return;
      }
      try {
        engine.submit(commandToPatch(parsed.data), { caller: connection.caller, via: "live view" });
      } catch (error) {
        connection.sendApp({ type: "synth:error", message: error instanceof Error ? error.message : String(error) });
      }
    },
  });

  const actorOf = (authInfo: AuthInfo | undefined): Actor => ({ caller: registry.callerId(authInfo), via: "tool" });

  function createServer(): McpServer {
    const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" }, { extensions: [registry.createServerExtension()] });

    registerAppTool(server, "open_disco_studio", {
      title: "Open Disco Studio",
      description: "Open the shared studio and read the current groove.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    }, async () => opened(source, engine.describe()));

    server.registerTool("disco_get_state", {
      title: "Read the current groove",
      description: "Read the groove, with the bar and beat playing now and exact values.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    }, async () => {
      const state = engine.getState();
      return done(`Now at ${engine.where(state.clock.tick)}, chord ${state.activeChord}.\n${engine.describe()}`, state);
    });

    server.registerTool("disco_apply_patch", {
      title: "Change the live groove",
      description: "Change the groove for every listener. Either the whole patch is accepted or none of it. While playing, chords and presets "
        + "start at the next bar, play and pause at once, and other changes at the next beat. While paused, all take effect at once.",
      inputSchema: applyPatchInput,
      annotations: { destructiveHint: false },
    }, async (input, { http }) => act(() => {
      const { status, change } = engine.submit(input, actorOf(http?.authInfo));
      const { revision } = engine.getState();
      const text = status === "queued" ? `Queued, not heard yet. From ${engine.where(change.targetTick)}` : "Applied";
      return done(`${text}: ${change.summary}. The groove is at revision ${revision}.`, { status, change, revision });
    }));

    registerAppResource(server, STUDIO_TITLE, RESOURCE_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlPath, "utf8") }],
    }));
    return server;
  }

  return { engine, registry, createServer };
}
