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
  room.connect(id, id, (event) => {
    events.push(event);
    if (!paused && (event.type === "doc:sync" || event.type === "doc:yjs_update")) {
      Y.applyUpdate(doc, Buffer.from(event.update, "base64"));
    }
  });
  return { doc, text, events, pause: () => { paused = true; }, resume: () => { paused = false; } };
}

test("independent Yjs edits converge, and a selection follows its text", () => {
  const room = new DocRoom();
  const ada = replica(room, "ada");
  const ben = replica(room, "ben");
  const original = ada.text.toString();
  const anchor = original.indexOf("Control plane");
  const head = anchor + "Control plane".length;
  const relative = (index: number, assoc: number) => Buffer.from(Y.encodeRelativePosition(
    Y.createRelativePositionFromTypeIndex(ada.text, index, assoc),
  )).toString("base64");

  room.receive("ada", {
    type: "doc:cursor", docId: DEFAULT_DOC_ID, anchor, head,
    relativeAnchor: relative(anchor, 0), relativeHead: relative(head, -1),
  });
  const base = Y.encodeStateVector(ada.doc);
  ada.pause();
  ben.pause();
  ada.text.insert(0, "Draft by a person\n");
  ben.doc.transact(() => {
    ben.text.delete(original.length - 1, 1);
    ben.text.insert(original.length - 1, "\nFootnote\n");
  });
  const update = (peer: typeof ada) => Buffer.from(Y.encodeStateAsUpdate(peer.doc, base)).toString("base64");
  const bensUpdate = update(ben);
  room.receive("ada", { type: "doc:yjs_update", docId: DEFAULT_DOC_ID, update: update(ada) });
  room.receive("ben", { type: "doc:yjs_update", docId: DEFAULT_DOC_ID, update: bensUpdate });

  const state = room.getState();
  assert.equal(state.text, `Draft by a person\n${original.slice(0, -1)}\nFootnote\n`);
  assert.equal(state.revision, 2);
  assert.equal(state.selection?.selectedText, "Control plane");
  assert.equal(state.selection?.line, 8);
  assert.match(state.selection?.surroundingContext ?? "", /8 \| ## Control plane/);

  for (const [id, peer] of [["ada", ada], ["ben", ben]] as const) {
    peer.resume();
    const stateVector = Buffer.from(Y.encodeStateVector(peer.doc)).toString("base64");
    room.receive(id, { type: "doc:sync_request", docId: DEFAULT_DOC_ID, stateVector });
    assert.equal(peer.text.toString(), state.text);
  }

  const described = room.describe();
  room.receive("ben", { type: "doc:yjs_update", docId: DEFAULT_DOC_ID, update: bensUpdate });
  assert.equal(room.describe(), described, "An update sent twice changes nothing");
  room.close();
  ada.doc.destroy();
  ben.doc.destroy();
});
