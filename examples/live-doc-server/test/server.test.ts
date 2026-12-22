import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sameState, serve, textOf, until } from "@mcp-realtime/demo-state/testing";
import * as Y from "yjs";
import { createDocServer } from "../server.js";
import type { DocClientMessage, DocServerMessage } from "../src/doc-protocol.js";

const start = (t: TestContext) => {
  const { registry, createServer } = createDocServer();
  return serve(t, { registry, createMcpServer: createServer });
};
type Live = { app: unknown[]; send: (message: DocClientMessage) => void };

/** Types as the editor does, on its own copy of the document. */
async function editor({ app, send }: Live, docId: string) {
  const events = app as DocServerMessage[];
  send({ type: "doc:switch_doc", docId, create: true });
  const sync = await until(() => events.find((event) => event.type === "doc:sync" && event.summary.docId === docId), "the document");
  const doc = new Y.Doc();
  const text = doc.getText("content");
  Y.applyUpdate(doc, Buffer.from((sync as { update: string }).update, "base64"));
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "server") send({ type: "doc:yjs_update", docId, update: Buffer.from(update).toString("base64") });
  });
  return { text, select: (anchor: number, head: number) => send({ type: "doc:cursor", docId, anchor, head }) };
}

test("a person's typing and selection reach the model the same both ways, and it edits with a tool", async (t) => {
  const { host } = await start(t);
  const [ada, ben] = [await host("ada"), await host("ben")];
  const opened = await ada.call("open_live_doc");
  const live = await ada.follow(opened);
  assert.ok(textOf(opened).startsWith(await sameState(live, /Nobody has placed a cursor[^]*Recent changes: none/)));

  const bens = await ben.connect("live-crdt-doc");
  const typing = await editor(bens, "notes.md");
  for (const char of "Ship on Monday") typing.text.insert(typing.text.length, char);
  const typed = await sameState(live, /notes\.md: revision 14/);
  assert.match(typed, /ben edited line 1 of notes\.md, which now reads "Ship on Monday" \(live view\)/);
  assert.equal(typed.match(/ben edited/g)?.length, 1, "Typing on one line is one change");

  typing.select(8, 14);
  await sameState(live, /- ben in notes\.md \(connectionId .*\): selected "Monday", offsets 8 to 14\n {2}1 \| Ship on Monday/);

  const edit = { operation: "replace_selection", docId: "notes.md", expectedText: "Monday", text: "Friday" };
  const applied = await ada.call("doc_apply_edit", edit);
  assert.match(textOf(applied), /^Applied.*revision 15.*\n1 \| Ship on Friday/);
  const after = await sameState(live, /ada replaced "Monday" with "Friday" at line 1 of notes\.md \(tool\)/);
  await until(() => (bens.app as DocServerMessage[]).some((event) => event.type === "doc:presence"
    && event.presence.some(({ agent, name, selectedText }) => agent && name === "ada's agent" && selectedText === "Friday")), "the agent's cursor");

  const stale = await ada.call("doc_apply_edit", edit);
  assert.ok(stale.isError);
  assert.match(textOf(stale), /nothing changed\. (Nobody has text selected|The selection changed)/);
  assert.equal(live.resource.latest, after);
});

test("a model cannot edit through the connection", async (t) => {
  const { host } = await start(t);
  const live = await (await host()).connect("live-crdt-doc");
  const before = await live.observations.until(/revision 0/);
  live.send({ type: "doc:insert", offset: 0, text: "Hi" });
  await until(() => (live.app as DocServerMessage[]).some(({ type }) => type === "doc:error"), "the error");
  assert.equal(live.observations.latest, before);
});

test("outdated and invalid edits say why and change nothing", async (t) => {
  const { host } = await start(t);
  const ada = await host("ada");
  const docId = "notes.md";
  await ada.call("doc_create", { docId });
  assert.ok(!(await ada.call("doc_apply_edit", { operation: "insert", docId, offset: 0, revision: 0, text: "One two one two" })).isError);
  for (const [edit, reason] of [
    [{ operation: "insert", offset: 0, revision: 0, text: "Hi" }, /at revision 1, not 0/],
    [{ operation: "insert", offset: 99, revision: 1, text: "Hi" }, /Invalid range/],
    [{ operation: "replace_match", match: "two", text: "new" }, /ambiguous/],
    [{ operation: "replace_match", match: "three", text: "new" }, /does not contain/],
    [{ operation: "replace_range", start: 0, end: 3, expectedText: "Two", text: "new" }, /now holds "One"/],
    [{ operation: "replace_range", start: 0, end: 3, expectedText: "One", text: "One" }, /already reads like that/],
    [{ operation: "replace_selection", expectedText: "two", text: "new" }, /Nobody has text selected/],
    [{ operation: "insert", docId: "gone.md", offset: 0, revision: 0, text: "Hi" }, /no document "gone\.md"/],
  ] as const) {
    const result = await ada.call("doc_apply_edit", { docId, ...edit });
    assert.ok(result.isError, JSON.stringify(edit));
    assert.match(textOf(result), reason);
  }
  assert.ok((await ada.call("doc_create", { docId })).isError);
  const { text, revision } = (await ada.call("doc_get_state", { docId })).structuredContent as { text: string; revision: number };
  assert.deepEqual([text, revision], ["One two one two", 1]);
});

test("the whole flow works with no realtime connection", async (t) => {
  const { plainHost } = await start(t);
  const [ada, ben] = [await plainHost("ada"), await plainHost("ben")];
  const state = await ada.subscribeLinked(await ada.call("open_live_doc"));
  await ben.call("doc_create", { docId: "plan.md" });
  await state.until(/plan\.md: revision 0[^]*ben created plan\.md/);
  await ben.call("doc_apply_edit", { operation: "insert", docId: "plan.md", offset: 0, revision: 0, text: "Launch" });
  await state.until(/ben inserted "Launch" at line 1 of plan\.md/);
  assert.ok(!(await ada.call("doc_apply_edit", { operation: "replace_match", docId: "plan.md", match: "Launch", text: "Launch on Friday" })).isError);
  await state.until(/ada replaced "Launch" with "Launch on Friday"/);
  assert.match(textOf(await ben.call("doc_get_state", { docId: "plan.md" })), /1 \| Launch on Friday/);
});
