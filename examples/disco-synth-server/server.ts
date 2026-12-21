import { readFile } from "node:fs/promises";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { z } from "zod";
import { DiscoEngine } from "./src/engine.js";
import {
  applyPatchInput, SOURCE_ID, clientMessage, clientMessageSchema, commandToPatch, describeInvalidCommand,
  RESOURCE_URI, SAMPLE_PROMPT, serverMessageSchema, STUDIO_TITLE,
} from "./src/protocol.js";

export const SERVER_NAME = "disco-synth-server";
const htmlPath = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

export function createStudio() {
  const engine = new DiscoEngine();
  const registry = new RealtimeRegistry();
  registry.registerWebSocketSource({
    id: SOURCE_ID,
    title: STUDIO_TITLE,
    description: "Shared four-bar disco sequencer. The server sends timed musical state for local Web Audio synthesis.",
    direction: "bidirectional",
    transports: ["websocket"],
    media: ["data"],
    appUri: RESOURCE_URI,
    clientMessageSchema,
    serverMessageSchema,
    modelHints: {
      summary: "Use synth:patch for one atomic edit per prompt. Change chords or presets next-bar, mixer and tempo next-beat, and play/pause immediately. Send prompt with the user's utterance for the ticker. Call disco_get_state for current groove or disco_apply_patch without opening a source.",
      samplePrompt: SAMPLE_PROMPT,
    },
  }, {
    onConnect: ({ connectionId, send }) => engine.connect(connectionId, send),
    onClose: ({ connectionId }) => engine.disconnect(connectionId),
    onMessage: ({ connectionId, send }, payload) => {
      const parsed = clientMessage.safeParse(payload);
      if (!parsed.success) {
        send({ type: "synth:error", message: `Invalid studio command. ${describeInvalidCommand(parsed.error)}` });
        return;
      }
      if (parsed.data.type === "synth:sync") {
        engine.sync(connectionId, parsed.data.clientTime);
        return;
      }
      try {
        engine.submit(commandToPatch(parsed.data));
      } catch (error) {
        send({ type: "synth:error", message: error instanceof Error ? error.message : String(error) });
      }
    },
  });

  function stateResult() {
    const state = engine.getState();
    const summary = `${state.transport.playing ? "Playing" : "Paused"} at ${state.transport.bpm} BPM. ${state.activeChord}, bar ${state.bar}, beat ${state.beat}.`;
    return {
      content: [{ type: "text" as const, text: summary }],
      structuredContent: { ...state, sourceId: SOURCE_ID, transportType: "websocket", params: {} },
    };
  }

  function createServer(): McpServer {
    const server = new McpServer(
      { name: SERVER_NAME, version: "0.1.0" },
      { extensions: [registry.createServerExtension()] },
    );
    registerAppTool(server, "open_disco_studio", {
      title: "Open Disco Studio",
      description: "Find the studio's host-owned WebSocket connection and read the current groove.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    }, async () => stateResult());

    server.registerTool("disco_get_state", {
      title: "Read the current groove",
      description: "Read complete transport, chord progression, clock, stems, melody, effects, visuals and pending changes.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    }, async () => stateResult());

    server.registerTool("disco_apply_patch", {
      title: "Change the live groove",
      description: "Apply an atomic patch shared by every listener. Defaults to next-bar for chords or presets, immediate for play/pause, and next-beat for other edits. While paused, edits apply immediately. Include prompt for the event ticker.",
      inputSchema: applyPatchInput,
      annotations: { destructiveHint: false },
    }, async (input) => {
      try {
        const result = engine.submit({ ...input, actor: input.actor ?? "agent" });
        const text = result.status === "queued" ? `Queued for step ${result.change.targetTick}: ${result.change.summary}` : `Applied: ${result.change.summary}`;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
      }
    });

    registerAppResource(server, STUDIO_TITLE, RESOURCE_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlPath, "utf8") }],
    }));
    return server;
  }

  return { engine, registry, createServer };
}
