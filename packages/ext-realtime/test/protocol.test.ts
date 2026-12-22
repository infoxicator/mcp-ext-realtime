import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getRealtimeReference, RealtimeOpenParamsSchema, RealtimeSourceSchema, ServerMessageSchema, withRealtimeReference,
} from "../src/protocol.js";

test("a tool result carries a source reference beside its other metadata", () => {
  const result = withRealtimeReference(
    { content: [{ type: "text", text: "Ready." }], _meta: { other: 1 } },
    { sourceId: "browser-1", params: { tab: 2 } },
  );
  assert.deepEqual(result._meta, {
    other: 1, "io.modelcontextprotocol/realtime": { sourceId: "browser-1", params: { tab: 2 } },
  });
  assert.deepEqual(getRealtimeReference(result), { sourceId: "browser-1", params: { tab: 2 } });
  assert.equal(getRealtimeReference({}), undefined);
  assert.equal(getRealtimeReference({ _meta: { "io.modelcontextprotocol/realtime": { sourceId: 1 } } }), undefined);
});

test("a source with media must offer webrtc", () => {
  const source = { id: "a", title: "A", media: [{ kind: "video", direction: "server-to-host" }] };
  assert.equal(RealtimeSourceSchema.safeParse({ ...source, profiles: ["websocket"] }).success, false);
  assert.equal(RealtimeSourceSchema.safeParse({ ...source, profiles: ["webrtc"] }).success, true);
});

test("a state resource is a URI, and optional", () => {
  const source = { id: "browser", title: "Browser", profiles: ["websocket"] };
  assert.equal(RealtimeSourceSchema.parse({ ...source, stateResource: "browser://browser-1/state" }).stateResource, "browser://browser-1/state");
  assert.equal(RealtimeSourceSchema.safeParse(source).success, true);
  assert.equal(RealtimeSourceSchema.safeParse({ ...source, stateResource: "not a uri" }).success, false);
});

test("webrtc needs an offer", () => {
  assert.equal(RealtimeOpenParamsSchema.safeParse({ sourceId: "a", profile: "webrtc" }).success, false);
  assert.equal(RealtimeOpenParamsSchema.safeParse({ sourceId: "a", profile: "websocket" }).success, true);
});

test("observations are text and images only", () => {
  const observation = (block: unknown) => ServerMessageSchema.safeParse({ kind: "observation", seq: 1, content: [block] }).success;
  assert.equal(observation({ type: "text", text: "Hi" }), true);
  assert.equal(observation({ type: "image", data: "AA==", mimeType: "image/png" }), true);
  assert.equal(observation({ type: "audio", data: "AA==", mimeType: "audio/wav" }), false);
  assert.equal(observation({ type: "resource_link", uri: "file:///a", name: "a" }), false);
});
