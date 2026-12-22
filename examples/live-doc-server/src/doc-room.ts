import { displayName, quote, RecentChanges, type Actor } from "@mcp-realtime/demo-state";
import * as Y from "yjs";
import {
  DEFAULT_DOC_ID, docClientMessage, type DocEdit, type DocPresence, type DocServerMessage, type DocSummary,
} from "./doc-protocol.js";
import { documents } from "./documents.js";

type RoomDoc = { id: string; ydoc: Y.Doc; text: Y.Text; revision: number };
type Session = {
  docId: string;
  caller: string;
  color: string;
  send: (event: DocServerMessage) => void;
};
type Cursor = Pick<DocPresence, "connectionId" | "docId" | "agent" | "name" | "color" | "updatedAt"> & {
  anchor: Y.RelativePosition;
  head: Y.RelativePosition;
};

const peerColors = ["#55dbd1", "#8baaff", "#f7ab67", "#ed91bc"];
const agentColor = "#c39bff";
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

function resolvePosition(doc: RoomDoc, position: Y.RelativePosition): number | undefined {
  const resolved = Y.createAbsolutePositionFromRelativePosition(position, doc.ydoc);
  return resolved?.type === doc.text ? resolved.index : undefined;
}

function lineAt(text: string, offset: number) {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  return { line, column: offset - before.lastIndexOf("\n") };
}

function numberedLines(lines: string[], start = 1): string {
  return lines.map((line, index) => `${index + start} | ${line}`).join("\n");
}

/** The text itself is untrusted, so each line keeps its number and a long line is cut. */
function cutLines(numbered: string, maxLines: number): string {
  const lines = numbered.split("\n");
  const shown = lines.slice(0, maxLines).map((line) => `  ${line.length > 200 ? `${line.slice(0, 199)}…` : line}`);
  return [...shown, ...(lines.length > maxLines ? [`  (${lines.length - maxLines} more lines)`] : [])].join("\n");
}

function contextAt(text: string, start: number, end: number): string {
  const lines = text.split("\n");
  const first = Math.max(0, lineAt(text, start).line - 3);
  const last = Math.min(lines.length, lineAt(text, end).line + 2);
  return numberedLines(lines.slice(first, last), first + 1);
}

function checkRange(length: number, start: number, end: number): void {
  if (start > end || end > length) throw new Error(`Invalid range [${start}, ${end}) for ${length} characters.`);
}

function wirePosition(doc: RoomDoc, encoded: string | undefined, offset: number, assoc: number) {
  if (encoded) {
    const position = Y.decodeRelativePosition(Buffer.from(encoded, "base64"));
    if (resolvePosition(doc, position) === undefined) throw new Error("Cursor position is unavailable. Sync the document first.");
    return position;
  }
  checkRange(doc.text.length, offset, offset);
  return Y.createRelativePositionFromTypeIndex(doc.text, offset, assoc);
}

export class DocRoom {
  private readonly docs = new Map<string, RoomDoc>();
  private readonly sessions = new Map<string, Session>();
  private readonly cursors = new Map<string, Cursor>();
  private activeDocId = DEFAULT_DOC_ID;
  private nextColor = 0;
  private readonly changes: RecentChanges;

  /** `onChange` runs after each change to what `describe()` says. */
  constructor(private readonly onChange: () => void = () => {}) {
    this.changes = new RecentChanges(onChange);
    for (const [id, text] of Object.entries(documents)) this.createDoc(id, text);
  }

  private createDoc(id: string, initialText = ""): RoomDoc {
    const ydoc = new Y.Doc();
    const text = ydoc.getText("content");
    if (initialText) text.insert(0, initialText);
    const doc: RoomDoc = { id, ydoc, text, revision: 0 };
    text.observe(() => { doc.revision += 1; });
    ydoc.on("update", (update: Uint8Array) => {
      this.broadcast({
        type: "doc:yjs_update", summary: this.summary(doc),
        update: base64(update), byteLength: update.byteLength,
      }, id);
    });
    this.docs.set(id, doc);
    return doc;
  }

  private getDoc(id: string): RoomDoc {
    const doc = this.docs.get(id);
    if (!doc) throw new Error(`There is no document "${id}". The documents are ${[...this.docs.keys()].join(", ")}.`);
    return doc;
  }

  private summary(doc: RoomDoc): DocSummary {
    return {
      docId: doc.id,
      revision: doc.revision,
      language: doc.id.endsWith(".md") ? "markdown" : doc.id.endsWith(".ts") ? "typescript" : "text",
      characterCount: doc.text.length,
      lineCount: doc.text.toString().split("\n").length,
    };
  }

  private catalog() {
    return [...this.docs.values()].map((doc) => this.summary(doc));
  }

  private setCursor(doc: RoomDoc, cursor: Omit<Cursor, "docId" | "updatedAt">): void {
    // Insertion order breaks ties between cursor updates in the same millisecond.
    this.cursors.delete(cursor.connectionId);
    this.cursors.set(cursor.connectionId, { ...cursor, docId: doc.id, updatedAt: Date.now() });
  }

  /** Tools have no connection, so each caller has one tool cursor. */
  private setAgentCursor(doc: RoomDoc, caller: string, start: number, end: number): void {
    const name = displayName(caller);
    this.setCursor(doc, {
      connectionId: `tool:${caller}`, agent: true, color: agentColor, name: name === "Someone" ? "Agent" : `${name}'s agent`,
      anchor: wirePosition(doc, undefined, start, 0), head: wirePosition(doc, undefined, end, start === end ? 0 : -1),
    });
  }

  private presence(doc: RoomDoc): DocPresence[] {
    const text = doc.text.toString();
    const result: DocPresence[] = [];
    for (const cursor of this.cursors.values()) {
      if (cursor.docId !== doc.id) continue;
      const anchor = resolvePosition(doc, cursor.anchor);
      const head = resolvePosition(doc, cursor.head);
      if (anchor === undefined || head === undefined) continue;
      const selectionStart = Math.min(anchor, head);
      const selectionEnd = Math.max(anchor, head);
      result.push({
        ...cursor, anchor, head, ...lineAt(text, head), selectionStart, selectionEnd,
        selectedText: text.slice(selectionStart, selectionEnd),
        surroundingContext: contextAt(text, selectionStart, selectionEnd),
        relativeAnchor: base64(Y.encodeRelativePosition(cursor.anchor)),
        relativeHead: base64(Y.encodeRelativePosition(cursor.head)),
      });
    }
    return result;
  }

  private broadcast(event: DocServerMessage, docId?: string): void {
    for (const session of this.sessions.values()) {
      if (docId === undefined || session.docId === docId) session.send(event);
    }
  }

  private publishPresence(doc: RoomDoc): void {
    this.onChange();
    this.broadcast({ type: "doc:presence", docId: doc.id, presence: this.presence(doc) }, doc.id);
  }

  private sync(session: Session, stateVector?: string): void {
    const doc = this.getDoc(session.docId);
    const update = Y.encodeStateAsUpdate(doc.ydoc, stateVector ? Buffer.from(stateVector, "base64") : undefined);
    session.send({
      type: "doc:sync", summary: this.summary(doc), documents: this.catalog(), presence: this.presence(doc),
      update: base64(update), byteLength: update.byteLength,
    });
  }

  connect(id: string, caller: string, send: Session["send"]): void {
    const session: Session = { docId: this.activeDocId, caller, color: peerColors[this.nextColor++ % peerColors.length], send };
    this.sessions.set(id, session);
    this.sync(session);
  }

  disconnect(id: string): void {
    this.sessions.delete(id);
    const cursor = this.cursors.get(id);
    if (!cursor) return;
    this.cursors.delete(id);
    this.publishPresence(this.getDoc(cursor.docId));
  }

  close(): void {
    this.changes.close();
  }

  create(id: string, actor: Actor): DocSummary {
    if (this.docs.has(id)) throw new Error(`"${id}" already exists.`);
    const doc = this.createDoc(id);
    this.changes.add(actor, `created ${id}`);
    this.broadcast({ type: "doc:catalog", documents: this.catalog() });
    this.onChange();
    return this.summary(doc);
  }

  receive(id: string, payload: unknown): void {
    const session = this.sessions.get(id);
    if (!session) return;
    try {
      const input = docClientMessage.parse(payload);
      switch (input.type) {
        case "doc:sync_request":
          if (input.docId && input.docId !== session.docId) throw new Error("Switch to the document before requesting sync.");
          this.sync(session, input.stateVector);
          break;
        case "doc:switch_doc": {
          const previous = this.getDoc(session.docId);
          if (input.create && !this.docs.has(input.docId)) this.create(input.docId, { caller: session.caller, via: "live view" });
          const doc = this.getDoc(input.docId);
          session.docId = this.activeDocId = doc.id;
          if (previous !== doc && this.cursors.delete(id)) this.publishPresence(previous);
          this.sync(session);
          break;
        }
        case "doc:cursor": {
          if (input.docId !== session.docId) throw new Error("Switch to the document before moving a cursor.");
          const doc = this.getDoc(input.docId);
          const anchor = wirePosition(doc, input.relativeAnchor, input.anchor, input.anchor <= input.head ? 0 : -1);
          const head = wirePosition(doc, input.relativeHead, input.head, input.head <= input.anchor ? 0 : -1);
          this.activeDocId = doc.id;
          const name = displayName(session.caller);
          this.setCursor(doc, {
            connectionId: id, agent: false, color: session.color, name: name === "Someone" ? "Collaborator" : name, anchor, head,
          });
          this.publishPresence(doc);
          break;
        }
        case "doc:yjs_update": {
          const doc = this.getDoc(input.docId);
          if (doc.id !== session.docId) throw new Error("Switch to the document before sending an update.");
          this.applyUpdate(doc, Buffer.from(input.update, "base64"), id, session.caller);
          break;
        }
      }
    } catch (error) {
      session.send({ type: "doc:error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  private applyUpdate(doc: RoomDoc, update: Uint8Array, connectionId: string, caller: string): void {
    let range: { start: number; end: number } | undefined;
    const observe = (event: Y.YTextEvent) => {
      let position = 0;
      for (const part of event.delta) {
        if (part.retain) position += part.retain;
        if (part.insert === undefined && !part.delete) continue;
        const start = range?.start ?? position;
        if (part.insert !== undefined) position += typeof part.insert === "string" ? part.insert.length : 1;
        range = { start, end: position };
      }
    };
    doc.text.observe(observe);
    try {
      Y.applyUpdate(doc.ydoc, update);
    } finally {
      doc.text.unobserve(observe);
    }
    if (!range) return;
    const text = doc.text.toString();
    const first = lineAt(text, range.start).line;
    const last = lineAt(text, range.end).line;
    const now = quote(text.split("\n").slice(first - 1, last).join("\n"));
    // Typing on one line is one change, with the line as it is now.
    this.changes.add({ caller, via: "live view" }, first === last
      ? `edited line ${first} of ${doc.id}, which now reads ${now}`
      : `edited lines ${first} to ${last} of ${doc.id}, which now read ${now}`, `${connectionId}:${doc.id}:${first}`);
    this.publishPresence(doc);
  }

  /** The state for a model. It has no full text, which can be long: `doc_get_state` returns that. */
  describe(): string {
    const people = [...this.docs.values()].flatMap((doc) => this.presence(doc)).filter(({ agent }) => !agent);
    return [
      "Live documents:",
      ...this.catalog().map(({ docId, revision, lineCount, characterCount }) =>
        `- ${docId}: revision ${revision}, ${lineCount} lines, ${characterCount} characters`),
      "",
      people.length ? "Where each person is, with the text around it:" : "Nobody has placed a cursor in a live view.",
      ...people.map((peer) => {
        const where = `- ${peer.name} in ${peer.docId} (connectionId ${peer.connectionId})`;
        const what = peer.selectedText
          ? `selected ${quote(peer.selectedText, 1_000)}, offsets ${peer.selectionStart} to ${peer.selectionEnd}`
          : `cursor on line ${peer.line}`;
        return `${where}: ${what}\n${cutLines(peer.surroundingContext, 12)}`;
      }),
      "",
      this.changes.describe(),
    ].join("\n");
  }

  getState(id?: string, connectionId?: string) {
    if (connectionId && !this.sessions.has(connectionId)) throw new Error(`There is no open live view "${connectionId}".`);
    const doc = this.getDoc(id ?? this.sessions.get(connectionId ?? "")?.docId ?? this.activeDocId);
    const text = doc.text.toString();
    const presence = this.presence(doc);
    const people = presence.filter((peer) => !peer.agent && (!connectionId || peer.connectionId === connectionId));
    return {
      ...this.summary(doc), text, numberedText: numberedLines(text.split("\n")), documents: this.catalog(), presence,
      selection: people.at(-1) ?? null,
    };
  }

  /** Where the edit goes. Throws the reason if what the model saw is no longer there. */
  private locate(doc: RoomDoc, edit: DocEdit): [start: number, end: number] {
    const text = doc.text.toString();
    switch (edit.operation) {
      case "replace_selection": {
        const selections = this.presence(doc).filter((peer) => !peer.agent && peer.selectedText
          && (!edit.connectionId || peer.connectionId === edit.connectionId));
        if (!selections.length) throw new Error(`Nobody${edit.connectionId ? " on that connection" : ""} has text selected in ${doc.id} now.`);
        const matches = selections.filter(({ selectedText }) => selectedText === edit.expectedText);
        if (!matches.length) {
          throw new Error(`The selection changed. Selected now: ${selections.map(({ name, selectedText }) => `${name} ${quote(selectedText)}`).join("; ")}.`);
        }
        const [{ selectionStart, selectionEnd }] = matches;
        if (matches.some((peer) => peer.selectionStart !== selectionStart)) {
          throw new Error("That text is selected in more than one place. Pass the connectionId of the selection you mean.");
        }
        return [selectionStart, selectionEnd];
      }
      case "replace_match": {
        const start = text.indexOf(edit.match);
        if (start < 0) throw new Error(`${doc.id} does not contain that text now.`);
        if (text.indexOf(edit.match, start + 1) >= 0) throw new Error("The match is ambiguous. Include more of the text around it.");
        return [start, start + edit.match.length];
      }
      case "insert":
        if (edit.revision !== doc.revision) {
          throw new Error(`${doc.id} is at revision ${doc.revision}, not ${edit.revision}, so the offset may point elsewhere. Read it again, or use replace_match.`);
        }
        checkRange(text.length, edit.offset, edit.offset);
        return [edit.offset, edit.offset];
      case "replace_range": {
        checkRange(text.length, edit.start, edit.end);
        const current = text.slice(edit.start, edit.end);
        if (current !== edit.expectedText) throw new Error(`The range changed. It now holds ${quote(current)}.`);
        return [edit.start, edit.end];
      }
    }
  }

  applyEdit(edit: DocEdit, actor: Actor) {
    const doc = this.getDoc(edit.docId);
    const [start, end] = this.locate(doc, edit);
    const removed = doc.text.toString().slice(start, end);
    const inserted = edit.text.replace(/\r\n?/g, "\n");
    if (removed === inserted) throw new Error("The document already reads like that.");
    doc.ydoc.transact(() => {
      if (end > start) doc.text.delete(start, end - start);
      if (inserted) doc.text.insert(start, inserted);
    });
    const text = doc.text.toString();
    const newEnd = start + inserted.length;
    const where = `line ${lineAt(text, start).line} of ${doc.id}`;
    this.changes.add(actor, !removed ? `inserted ${quote(inserted)} at ${where}`
      : !inserted ? `deleted ${quote(removed)} at ${where}`
        : `replaced ${quote(removed)} with ${quote(inserted)} at ${where}`);
    this.setAgentCursor(doc, actor.caller, start, newEnd);
    this.publishPresence(doc);
    return { ...this.summary(doc), diff: { start, end, removed, inserted }, snippet: contextAt(text, start, newEnd) };
  }
}
