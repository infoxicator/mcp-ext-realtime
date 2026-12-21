import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createChannelsClientExtension, listChannels, openWebSocketChannelSession, type HostChannelSession,
} from "@mcp-realtime/ext-channels/client";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createServer, registry, SERVER_NAME } from "../../live-doc-server/server";
import type { DocRoom } from "../../live-doc-server/src/doc-room";
import {
  CHANNEL_ID, DEFAULT_DOC_ID, RESOURCE_URI, docServerMessage, type DocPresence, type DocServerMessage,
} from "../../live-doc-server/src/doc-protocol";
import { LiveModelBridge, type ModelFeedEntry } from "../src/model-bridge";

function nextEvent<T extends DocServerMessage["type"]>(
  session: HostChannelSession, type: T, filter?: (event: Extract<DocServerMessage, { type: T }>) => boolean,
) {
  return new Promise<Extract<DocServerMessage, { type: T }>>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${type}`));
    }, 3_000);
    const unsubscribe = session.onData((data, meta) => {
      if (meta.sender !== "server") return;
      const parsed = docServerMessage.safeParse(data);
      if (!parsed.success || parsed.data.type !== type) return;
      const event = parsed.data as Extract<DocServerMessage, { type: T }>;
      if (filter && !filter(event)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(event);
    });
  });
}

test("human selection reaches stateless tools, live voice context, and Mock Astra edits across tabs", async (t) => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({}) } });
  const feed: ModelFeedEntry[] = [];
  const bridge = new LiveModelBridge({
    onEntry: (entry) => feed.push(entry),
    onStatusChange() {},
    getServers: () => [],
    callTool: async () => assert.fail("Unexpected model tool call"),
    openChannel: async () => assert.fail("Unexpected model channel open"),
  });
  const server = await startRealtimeMcpServer({
    name: SERVER_NAME, host: "127.0.0.1", port: 0, legacy: "reject", registry, createMcpServer: createServer,
  });
  const client = new Client(
    { name: "live-doc-test", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" }, extensions: [createChannelsClientExtension()] },
  );
  const sessions: HostChannelSession[] = [];
  t.after(async () => {
    bridge.detachSession();
    await Promise.all(sessions.map((session) => session.close()));
    await client.close();
    await server.close();
    if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument);
    else Reflect.deleteProperty(globalThis, "document");
  });

  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`)));
  const descriptor = (await listChannels(client)).find(({ id }) => id === CHANNEL_ID);
  assert.ok(descriptor);
  assert.deepEqual(descriptor.transports, ["websocket"]);
  assert.equal(descriptor.direction, "bidirectional");
  assert.deepEqual(descriptor.media, ["data"]);
  assert.equal(descriptor.appUri, RESOURCE_URI);
  const { tools } = await client.listTools();
  assert.equal((tools.find(({ name }) => name === "open_live_doc")?._meta?.ui as { resourceUri?: string })?.resourceUri, RESOURCE_URI);
  const opened = await client.callTool({ name: "open_live_doc", arguments: {} });
  assert.deepEqual(opened.structuredContent, { channelId: CHANNEL_ID, transport: "websocket", appUri: RESOURCE_URI });

  const first = await openWebSocketChannelSession(client, CHANNEL_ID);
  sessions.push(first);
  const synced = nextEvent(first, "doc:sync");
  bridge.attachSession(first, descriptor);
  assert.equal((await synced).summary.docId, DEFAULT_DOC_ID);
  const second = await openWebSocketChannelSession(client, CHANNEL_ID);
  sessions.push(second);

  const read = async (sessionId: string = first.sessionId) => {
    const result = await client.callTool({ name: "doc_get_state", arguments: { sessionId } });
    assert.ok(!result.isError);
    assert.ok(result.structuredContent);
    return result.structuredContent as ReturnType<DocRoom["getState"]>;
  };
  const initial = await read();
  const text = String(initial.text);
  const selectedText = "Control plane";
  const anchor = text.indexOf(selectedText);
  const head = anchor + selectedText.length;
  const selected = nextEvent(second, "doc:presence");
  first.send({ type: "doc:cursor", docId: DEFAULT_DOC_ID, anchor, head }, "human");
  const presence = (await selected).presence.find(({ sessionId }) => sessionId === first.sessionId);
  assert.ok(presence);
  assert.equal(presence.selectedText, selectedText);
  assert.equal(presence.line, 7);
  assert.equal(presence.column, 17);
  assert.deepEqual([presence.selectionStart, presence.selectionEnd], [anchor, head]);
  assert.match(presence.surroundingContext, /7 \| ## Control plane/);

  const toolState = await read();
  assert.deepEqual(toolState.selection, presence);
  assert.match(String(toolState.numberedText), /7 \| ## Control plane/);
  assert.equal(toolState.characterCount, text.length);
  assert.equal(toolState.lineCount, text.split("\n").length);
  assert.ok(bridge["tools"]().some(({ name }) => name === "read_live_doc_selection"));
  const voice = await bridge["executeTool"]({ name: "read_live_doc_selection", id: "voice", arguments: {} }, new AbortController().signal);
  assert.deepEqual(voice.selection, presence);
  assert.equal(voice.selectionSessionId, first.sessionId);
  const context = JSON.parse((await bridge["channelContext"]()).split("\n")[1]);
  assert.deepEqual(context.liveDoc.selection, presence);

  await bridge.sendUserPrompt("What am I highlighting?");
  assert.match(feed.at(-1)?.text ?? "", /line 7, column 17.*“Control plane”/);

  const mockDelta = nextEvent(second, "doc:yjs_update");
  const mockCursor = nextEvent(second, "doc:presence", (event) => event.presence.some(({ actor }) => actor === "agent"));
  await bridge.sendUserPrompt('Replace the selection with "Channel control"');
  assert.ok((await mockDelta).byteLength > 0);
  assert.equal((await mockCursor).presence.find(({ actor }) => actor === "agent")?.selectedText, "Channel control");

  const send = (payload: Record<string, unknown>) => bridge["executeTool"](
    { name: "channel_send", id: "send", arguments: { payload } }, new AbortController().signal);
  const beforeRejection = (await read()).text;
  const rejected = await send({
    type: "doc:replace_selection", selectionSessionId: first.sessionId, expectedText: "Control plane", text: "Lost edit",
  });
  assert.match(String(rejected.error), /no selection/);
  assert.equal(rejected.applied, undefined);
  assert.equal((await read()).text, beforeRejection);
  const applied = await send({ type: "doc:replace_match", match: "Channel control", text: "Channel control" });
  assert.equal(applied.applied, true);
  assert.match(String(applied.snippet), /7 \| ## Channel control/);

  const toolDelta = nextEvent(first, "doc:yjs_update");
  const toolCursor = nextEvent(second, "doc:presence", ({ presence }) =>
    presence.some(({ sessionId }) => sessionId === "agent"));
  const edited = await client.callTool({
    name: "doc_apply_edit", arguments: { operation: "replace_match", match: "Channel control", text: "Channel lifecycle" },
  });
  assert.ok(!edited.isError, JSON.stringify(edited.content));
  const result = edited.structuredContent as ReturnType<DocRoom["applyEdit"]> | undefined;
  assert.equal(result?.diff.inserted, "Channel lifecycle");
  assert.ok((await toolDelta).byteLength > 0);
  assert.equal((await toolCursor).presence.find(({ sessionId }) => sessionId === "agent")?.selectedText, "Channel lifecycle");
  assert.match(String((await read()).text), /## Channel lifecycle/);
  const switchSync = nextEvent(second, "doc:sync", ({ summary }) => summary.docId === "channel-router.ts");
  second.send({ type: "doc:switch_doc", docId: "channel-router.ts" });
  await switchSync;
  assert.equal((await read(second.sessionId)).docId, "channel-router.ts");
  assert.equal((await read()).docId, DEFAULT_DOC_ID);

  const returned = nextEvent(second, "doc:sync", ({ summary }) => summary.docId === DEFAULT_DOC_ID);
  second.send({ type: "doc:switch_doc", docId: DEFAULT_DOC_ID });
  await returned;
  const collaborator = nextEvent(first, "doc:presence", ({ presence }) =>
    presence.some((peer: DocPresence) => peer.sessionId === second.sessionId && peer.actor === "collaborator"));
  second.send({ type: "doc:cursor", docId: DEFAULT_DOC_ID, anchor: 0, head: 1 });
  await collaborator;
  const disconnected = nextEvent(first, "doc:presence", ({ presence }) =>
    !presence.some(({ sessionId }) => sessionId === second.sessionId));
  await second.close();
  await disconnected;
});
