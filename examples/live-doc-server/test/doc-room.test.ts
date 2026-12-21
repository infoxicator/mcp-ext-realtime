import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { DocRoom } from "../src/doc-room.js";
import { DEFAULT_DOC_ID, type DocServerMessage } from "../src/doc-protocol.js";

function replica(room: DocRoom, id: string) {
  const doc = new Y.Doc();
  const text = doc.getText("content");
  const events: DocServerMessage[] = [];
  let paused = false;
  room.connect(id, (event) => {
    events.push(event);
    if (!paused && (event.type === "doc:sync" || event.type === "doc:yjs_update")) {
      Y.applyUpdate(doc, Buffer.from(event.update, "base64"));
    }
  });
  return { doc, text, events, pause: () => { paused = true; }, resume: () => { paused = false; } };
}

test("independent human and agent Yjs edits converge, with selection and cursor tracking", () => {
  const room = new DocRoom();
  const human = replica(room, "human");
  const agent = replica(room, "peer");
  const original = human.text.toString();
  const anchor = original.indexOf("Control plane");
  const head = anchor + "Control plane".length;
  const relative = (index: number, assoc: number) => Buffer.from(Y.encodeRelativePosition(
    Y.createRelativePositionFromTypeIndex(human.text, index, assoc),
  )).toString("base64");

  room.receive("human", {
    type: "doc:cursor", docId: DEFAULT_DOC_ID, anchor, head,
    relativeAnchor: relative(anchor, 0), relativeHead: relative(head, -1),
  });
  const base = Y.encodeStateVector(human.doc);
  human.pause();
  agent.pause();

  human.doc.transact(() => human.text.insert(0, "Draft by human\n"));
  agent.doc.transact(() => {
    agent.text.delete(original.length - 1, 1);
    agent.text.insert(original.length - 1, "\nAgent footnote\n");
  });
  const humanUpdate = Buffer.from(Y.encodeStateAsUpdate(human.doc, base)).toString("base64");
  const agentUpdate = Buffer.from(Y.encodeStateAsUpdate(agent.doc, base)).toString("base64");

  room.receive("human", { type: "doc:yjs_update", docId: DEFAULT_DOC_ID, update: humanUpdate });
  room.receive("peer", { type: "doc:yjs_update", docId: DEFAULT_DOC_ID, update: agentUpdate, actor: "agent" });

  const state = room.getState();
  assert.equal(state.text, `Draft by human\n${original}Agent footnote\n`);
  assert.equal(state.selection?.selectedText, "Control plane");
  assert.equal(state.selection?.line, 8);
  assert.match(state.selection?.surroundingContext ?? "", /8 \| ## Control plane/);
  const agentPresence = state.presence.find(({ actor }) => actor === "agent");
  assert.ok(agentPresence);
  assert.equal(agentPresence.selectedText, "\nAgent footnote\n");
  assert.ok(human.events.some((event) => event.type === "doc:presence" &&
    event.presence.some((peer) => peer.connectionId === agentPresence.connectionId)));

  for (const [id, peer] of [["human", human], ["peer", agent]] as const) {
    peer.resume();
    const vector = Buffer.from(Y.encodeStateVector(peer.doc)).toString("base64");
    room.receive(id, { type: "doc:sync_request", docId: DEFAULT_DOC_ID, stateVector: vector });
    assert.equal(peer.text.toString(), state.text);
  }

  const updates = human.events.filter(({ type }) => type === "doc:yjs_update").length;
  room.receive("peer", { type: "doc:yjs_update", docId: DEFAULT_DOC_ID, update: agentUpdate, actor: "agent" });
  assert.equal(human.events.filter(({ type }) => type === "doc:yjs_update").length, updates);
  human.doc.destroy();
  agent.doc.destroy();
});

test("guarded edits reject stale selections and ambiguous matches without changing the document", () => {
  const room = new DocRoom();
  room.connect("human", () => {});
  room.receive("human", { type: "doc:switch_doc", docId: "notes.md", create: true });
  room.applyEdit({ operation: "insert", offset: 0, text: "One two one two" });
  room.receive("human", { type: "doc:cursor", docId: "notes.md", anchor: 7, head: 4 });
  assert.equal(room.getState().selection?.selectedText, "two");
  assert.equal(room.getState().selection?.column, 5);
  assert.throws(() => room.applyEdit({ operation: "replace_selection", expectedText: "old", text: "new" }), /changed/);
  assert.throws(() => room.applyEdit({ operation: "replace_match", match: "two", text: "new" }), /ambiguous/);
  assert.throws(() => room.applyEdit({ operation: "replace_range", start: 5, end: 4, text: "new" }), /range/);
  assert.equal(room.getState().text, "One two one two");
  assert.equal(room.applyEdit({ operation: "replace_selection", expectedText: "two", text: "three" }).diff.removed, "two");
  assert.equal(room.getState().text, "One three one two");
});

test("requests are answered with an acknowledgement or a matching error", () => {
  const room = new DocRoom();
  const events: DocServerMessage[] = [];
  room.connect("human", (event) => events.push(event));
  const answer = (requestId: string) => events.filter((event) =>
    (event.type === "doc:ack" || event.type === "doc:error") && event.requestId === requestId);

  room.receive("human", { type: "doc:insert", offset: 0, text: "Hi ", requestId: "ok" });
  room.receive("human", { type: "doc:replace_match", match: "not in the document", text: "", requestId: "rejected" });
  room.receive("human", { type: "doc:insert", offset: -1, text: "", requestId: "malformed" });
  assert.deepEqual(answer("ok").map(({ type }) => type), ["doc:ack"]);
  assert.deepEqual(answer("rejected").map(({ type }) => type), ["doc:error"]);
  assert.deepEqual(answer("malformed").map(({ type }) => type), ["doc:error"]);

  const count = events.length;
  room.receive("human", { type: "doc:insert", offset: 0, text: "Hi " });
  assert.ok(events.slice(count).every(({ type }) => type !== "doc:ack"));
});
